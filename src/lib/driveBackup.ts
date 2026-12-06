import {
  SCHEMA_VERSION,
  type CadenceBackupPayload,
  type DriveBackupFileMeta,
  type DriveBackupMeta,
} from '../types/cadence';

export const DRIVE_BACKUP_MAX_KEEP = 14;
export const DRIVE_AUTO_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const DRIVE_BACKUP_FILE_PREFIX = 'cadence-backup-';

export type DriveRestoreStrategy = 'keep_newer' | 'replace';

export const DEFAULT_DRIVE_BACKUP_META: DriveBackupMeta = {
  autoBackupEnabled: true,
  includeWhiteboardImagesInBackup: false,
  recentBackups: [],
};

const SENSITIVE_KEY_PATTERN =
  /token|secret|apikey|api_key|password|authorization|credential|privatekey|private_key/i;

function deepStripSensitiveKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => deepStripSensitiveKeys(v));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) continue;
      out[k] = deepStripSensitiveKeys(v);
    }
    return out;
  }
  return value;
}

/**
 * Prepares a CadenceBackupPayload for Google Drive or local JSON download:
 * - Guarantees schemaVersion is present.
 * - Strips any accidental token/secret keys recursively.
 * - Omits whiteboard photo imageDataUrl & lecture audioDataUrl unless explicitly included.
 */
export function sanitizeBackupForDrive(
  payload: CadenceBackupPayload,
  opts: { includeWhiteboardImages?: boolean } = {}
): CadenceBackupPayload {
  const includeImages = opts.includeWhiteboardImages === true;
  const cleaned = deepStripSensitiveKeys(payload) as CadenceBackupPayload;

  const whiteboardNotes = Array.isArray(cleaned.whiteboardNotes)
    ? cleaned.whiteboardNotes.map((n) =>
        includeImages
          ? n
          : {
              ...n,
              imageDataUrl: undefined,
            }
      )
    : undefined;

  const lectureRecaps = Array.isArray(cleaned.lectureRecaps)
    ? cleaned.lectureRecaps.map((r) => ({
        ...r,
        audioDataUrl: undefined,
      }))
    : undefined;

  return {
    ...cleaned,
    schemaVersion: cleaned.schemaVersion ?? SCHEMA_VERSION,
    ...(whiteboardNotes ? { whiteboardNotes } : {}),
    ...(lectureRecaps ? { lectureRecaps } : {}),
  };
}

export function buildDriveBackupFileName(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `${DRIVE_BACKUP_FILE_PREFIX}${stamp}Z.json`;
}

/**
 * Returns true if auto-backup is enabled and no backup has run in the last 24 hours.
 */
export function shouldRunAutoDriveBackup(
  lastBackupAtUtc: string | undefined,
  now: Date = new Date(),
  autoBackupEnabled: boolean = true
): boolean {
  if (!autoBackupEnabled) return false;
  if (!lastBackupAtUtc) return true;
  const lastMs = Date.parse(lastBackupAtUtc);
  if (Number.isNaN(lastMs)) return true;
  return now.getTime() - lastMs >= DRIVE_AUTO_BACKUP_INTERVAL_MS;
}

/**
 * Keeps the newest `maxKeep` (default 14) backup files and returns older ones to delete.
 */
export function selectDriveBackupsToPrune(
  files: DriveBackupFileMeta[],
  maxKeep: number = DRIVE_BACKUP_MAX_KEEP
): DriveBackupFileMeta[] {
  const sorted = [...files].sort((a, b) => {
    const am = Date.parse(a.createdTime) || 0;
    const bm = Date.parse(b.createdTime) || 0;
    return bm - am;
  });
  return sorted.slice(Math.max(1, maxKeep));
}

export interface RestoreCollectionDiff {
  collection: string;
  label: string;
  currentCount: number;
  incomingCount: number;
  willAdd: number;
  willUpdateNewer: number;
  willKeepCurrent: number;
}

export interface DriveRestorePreview {
  valid: boolean;
  error?: string;
  schemaVersion: number;
  exportedAtUtc: string;
  collections: RestoreCollectionDiff[];
  totalIncomingItems: number;
}

function getRecordId(item: Record<string, unknown>): string {
  if (typeof item.id === 'string' && item.id) return item.id;
  if (typeof item.dateLocal === 'string' && item.dateLocal) return item.dateLocal;
  return JSON.stringify(item);
}

function getRecordTimestampMs(item: Record<string, unknown>): number {
  for (const k of ['updatedAtUtc', 'loggedAtUtc', 'timestampUtc', 'endedAtUtc', 'createdAtUtc']) {
    const val = item[k];
    if (typeof val === 'string') {
      const ms = Date.parse(val);
      if (!Number.isNaN(ms)) return ms;
    }
  }
  return 0;
}

const MERGEABLE_COLLECTIONS: Array<{
  key: keyof CadenceBackupPayload;
  label: string;
}> = [
  { key: 'courses', label: 'Courses' },
  { key: 'tasks', label: 'Tasks' },
  { key: 'academicEvents', label: 'Academic Events' },
  { key: 'attendanceLogs', label: 'Attendance Logs' },
  { key: 'workoutLogs', label: 'Workout Logs' },
  { key: 'payments', label: 'Payments' },
  { key: 'recurringDues', label: 'Recurring Dues' },
  { key: 'dailyMetrics', label: 'Daily Health Metrics' },
  { key: 'habits', label: 'Daily Habits' },
  { key: 'studyBlocks', label: 'Study Blocks' },
  { key: 'focusSessions', label: 'Focus Sessions' },
  { key: 'examPrepPlans', label: 'Exam Prep Plans' },
  { key: 'courseGrades', label: 'Course Grades' },
  { key: 'personalReminders', label: 'Personal Reminders' },
  { key: 'splitPeople', label: 'Bill Split People' },
  { key: 'splitExpenses', label: 'Bill Split Expenses' },
  { key: 'splitSettlements', label: 'Bill Settlements' },
  { key: 'whiteboardNotes', label: 'Whiteboard Notes' },
  { key: 'lectureRecaps', label: 'Lecture Recaps' },
  { key: 'paymentReviewQueue', label: 'Payment Review Queue' },
];

export function buildDriveRestorePreview(
  current: CadenceBackupPayload,
  incomingRaw: unknown
): DriveRestorePreview {
  if (!incomingRaw || typeof incomingRaw !== 'object' || Array.isArray(incomingRaw)) {
    return {
      valid: false,
      error: 'Backup file is not a valid JSON object.',
      schemaVersion: 0,
      exportedAtUtc: '',
      collections: [],
      totalIncomingItems: 0,
    };
  }
  const incoming = incomingRaw as Partial<CadenceBackupPayload>;
  if (typeof incoming.schemaVersion !== 'number' || incoming.schemaVersion < 1) {
    return {
      valid: false,
      error: 'Backup file is missing a valid schemaVersion.',
      schemaVersion: 0,
      exportedAtUtc: '',
      collections: [],
      totalIncomingItems: 0,
    };
  }
  if (!Array.isArray(incoming.courses) || !Array.isArray(incoming.tasks)) {
    return {
      valid: false,
      error: 'Backup file is missing required courses or tasks collections.',
      schemaVersion: incoming.schemaVersion,
      exportedAtUtc: String(incoming.exportedAtUtc ?? ''),
      collections: [],
      totalIncomingItems: 0,
    };
  }

  const collections: RestoreCollectionDiff[] = [];
  let totalIncomingItems = 0;

  for (const { key, label } of MERGEABLE_COLLECTIONS) {
    const curArr = Array.isArray(current[key]) ? (current[key] as Array<Record<string, unknown>>) : [];
    const incArr = Array.isArray(incoming[key]) ? (incoming[key] as Array<Record<string, unknown>>) : [];
    totalIncomingItems += incArr.length;

    const curMap = new Map(curArr.map((item) => [getRecordId(item), item]));
    let willAdd = 0;
    let willUpdateNewer = 0;
    let willKeepCurrent = 0;

    for (const item of incArr) {
      const id = getRecordId(item);
      const existing = curMap.get(id);
      if (!existing) {
        willAdd += 1;
      } else {
        const incMs = getRecordTimestampMs(item);
        const curMs = getRecordTimestampMs(existing);
        if (incMs > curMs) {
          willUpdateNewer += 1;
        } else {
          willKeepCurrent += 1;
        }
      }
    }

    if (curArr.length > 0 || incArr.length > 0) {
      collections.push({
        collection: String(key),
        label,
        currentCount: curArr.length,
        incomingCount: incArr.length,
        willAdd,
        willUpdateNewer,
        willKeepCurrent,
      });
    }
  }

  return {
    valid: true,
    schemaVersion: incoming.schemaVersion,
    exportedAtUtc: String(incoming.exportedAtUtc ?? ''),
    collections,
    totalIncomingItems,
  };
}

function mergeArrayByIdKeepNewer<T>(currentArr: T[] | undefined, incomingArr: T[] | undefined): T[] {
  const cur = Array.isArray(currentArr) ? currentArr : [];
  const inc = Array.isArray(incomingArr) ? incomingArr : [];
  const map = new Map<string, T>();
  for (const item of cur) {
    map.set(getRecordId(item as Record<string, unknown>), item);
  }
  for (const item of inc) {
    const id = getRecordId(item as Record<string, unknown>);
    const existing = map.get(id);
    if (!existing) {
      map.set(id, item);
    } else {
      const incMs = getRecordTimestampMs(item as Record<string, unknown>);
      const curMs = getRecordTimestampMs(existing as Record<string, unknown>);
      if (incMs > curMs) {
        map.set(id, item);
      }
    }
  }
  return Array.from(map.values());
}

/**
 * Preview-first restore engine:
 * - 'replace': returns sanitized incoming backup payload.
 * - 'keep_newer': merges every collection by id (or dateLocal for dailyMetrics), keeping the newer timestamped record.
 */
export function mergeBackupPayloads(
  current: CadenceBackupPayload,
  incoming: CadenceBackupPayload,
  strategy: 'keep_newer' | 'replace'
): CadenceBackupPayload {
  const cleanIncoming = sanitizeBackupForDrive(incoming, { includeWhiteboardImages: true });
  if (strategy === 'replace') {
    return cleanIncoming;
  }

  const curExportMs = Date.parse(current.exportedAtUtc) || 0;
  const incExportMs = Date.parse(cleanIncoming.exportedAtUtc) || 0;
  const preferIncomingSingleton = incExportMs > curExportMs;

  return {
    schemaVersion: Math.max(current.schemaVersion, cleanIncoming.schemaVersion) as CadenceBackupPayload['schemaVersion'],
    exportedAtUtc: new Date().toISOString(),
    profile: preferIncomingSingleton ? cleanIncoming.profile : current.profile,
    academicTerm: preferIncomingSingleton ? cleanIncoming.academicTerm : current.academicTerm,
    messSchedule: preferIncomingSingleton ? cleanIncoming.messSchedule : current.messSchedule,
    gymDays: preferIncomingSingleton && cleanIncoming.gymDays.length > 0 ? cleanIncoming.gymDays : current.gymDays,
    academicEvents: mergeArrayByIdKeepNewer(current.academicEvents, cleanIncoming.academicEvents),
    dayOrderOverrides: mergeArrayByIdKeepNewer(current.dayOrderOverrides, cleanIncoming.dayOrderOverrides),
    courses: mergeArrayByIdKeepNewer(current.courses, cleanIncoming.courses),
    attendanceLogs: mergeArrayByIdKeepNewer(current.attendanceLogs, cleanIncoming.attendanceLogs),
    tasks: mergeArrayByIdKeepNewer(current.tasks, cleanIncoming.tasks),
    workoutLogs: mergeArrayByIdKeepNewer(current.workoutLogs, cleanIncoming.workoutLogs),
    payments: mergeArrayByIdKeepNewer(current.payments, cleanIncoming.payments),
    recurringDues: mergeArrayByIdKeepNewer(current.recurringDues, cleanIncoming.recurringDues),
    dailyMetrics: mergeArrayByIdKeepNewer(current.dailyMetrics, cleanIncoming.dailyMetrics),
    habits: mergeArrayByIdKeepNewer(current.habits, cleanIncoming.habits),
    emailReviewQueue: mergeArrayByIdKeepNewer(current.emailReviewQueue, cleanIncoming.emailReviewQueue),
    processedEmailIds: Array.from(
      new Set([...(current.processedEmailIds ?? []), ...(cleanIncoming.processedEmailIds ?? [])])
    ),
    processedPaymentEmailIds: Array.from(
      new Set([...(current.processedPaymentEmailIds ?? []), ...(cleanIncoming.processedPaymentEmailIds ?? [])])
    ),
    commandHistory: mergeArrayByIdKeepNewer(current.commandHistory, cleanIncoming.commandHistory).slice(0, 100),
    studyBlocks: mergeArrayByIdKeepNewer(current.studyBlocks, cleanIncoming.studyBlocks),
    focusSessions: mergeArrayByIdKeepNewer(current.focusSessions, cleanIncoming.focusSessions),
    examPrepPlans: mergeArrayByIdKeepNewer(current.examPrepPlans, cleanIncoming.examPrepPlans),
    courseGrades: mergeArrayByIdKeepNewer(current.courseGrades, cleanIncoming.courseGrades),
    personalReminders: mergeArrayByIdKeepNewer(current.personalReminders, cleanIncoming.personalReminders),
    uiPrefs: preferIncomingSingleton
      ? (cleanIncoming.uiPrefs ?? current.uiPrefs)
      : (current.uiPrefs ?? cleanIncoming.uiPrefs),
    driveBackupMeta: current.driveBackupMeta ?? cleanIncoming.driveBackupMeta,
    splitPeople: mergeArrayByIdKeepNewer(current.splitPeople, cleanIncoming.splitPeople),
    splitExpenses: mergeArrayByIdKeepNewer(current.splitExpenses, cleanIncoming.splitExpenses),
    splitSettlements: mergeArrayByIdKeepNewer(current.splitSettlements, cleanIncoming.splitSettlements),
    whiteboardNotes: mergeArrayByIdKeepNewer(current.whiteboardNotes, cleanIncoming.whiteboardNotes),
    lectureRecaps: mergeArrayByIdKeepNewer(current.lectureRecaps, cleanIncoming.lectureRecaps),
  };
}
