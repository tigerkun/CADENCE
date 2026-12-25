import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import type { DocumentData, Query } from 'firebase/firestore';
import {
  isFeatureEnabled,
  isGoogleCalendarWritesEnabled,
  isTrustRoutineReminderWritesEnabled,
} from '../lib/featureFlags';
import { createStarterGymDays } from '../data/exercises';
import {
  createDefaultAcademicTerm,
  createDefaultProfile,
  createSampleCampusData,
  createSampleMessSchedule,
} from '../data/sampleCampus';
import { ActionUndoStack } from '../actions/undoStack';
import type { ActionInputMap } from '../actions/registry';
import type {
  ActionDispatchResult,
  ActionName,
  CadenceStateSnapshot,
  UndoEntrySummary,
  UndoResult,
} from '../actions/types';
import { getLocalDateParts } from '../lib/dates';
import { createDebouncedStorageWriter } from '../lib/debouncedStorage';
import { createDefaultHabits } from '../lib/habits';
import { migrateLegacyAcademicTermToEvents, type LegacyAcademicTermInput } from '../lib/migrations';
import {
  ensureDefaultCollegeWhitelist,
  dedupeEmailQueue,
  type EmailReviewEdits,
  type GmailErrorReason,
} from '../lib/emailDigest';
import { resolveClassroomSelectionState } from '../lib/classroomPolicy';
import { applyUiPrefsToDocument, createDefaultUiPrefs, validateUiPrefs } from '../lib/uiPrefs';
import type { DriveRestoreStrategy } from '../lib/driveBackup';
import {
  DEFAULT_CALENDAR_LAYER_PREFS,
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
  type ActiveFocusTimer,
  type ActiveRestTimer,
  type ActiveWorkoutSession,
  type AttendanceLog,
  type AttendanceStatus,
  type CadenceBackupPayload,
  type CalendarLayerPrefs,
  type ClassroomAnnouncement,
  type ClassroomPostDoc,
  type CollegeEmailDigestItem,
  type CommandHistoryEntry,
  type Course,
  type CourseGradeRecord,
  type CourseOfficeHour,
  type DailyHabit,
  type DailyMetric,
  type DayOrderOverride,
  type DriveBackupMeta,
  type EmailReviewItem,
  type ExamPrepPlan,
  type ExtractedTaskCandidate,
  type FocusSession,
  type GoogleCalendarEvent,
  type GymDay,
  type HubTab,
  type LectureRecap,
  type MailMessageDoc,
  type MealType,
  type MessSchedule,
  type PaymentItem,
  type PaymentReviewItem,
  type PersonalReminder,
  type PersonalReminderRecurrence,
  type RecurringDue,
  type SplitExpense,
  type SplitPerson,
  type SplitSettlement,
  type StudyBlock,
  type Supplement,
  type SourceAuthState,
  type SyncStateDoc,
  type SyncStatusMap,
  type TaskItem,
  type UiPrefs,
  type UserProfile,
  type WhiteboardNote,
  type WorkoutLog,
  type WorkoutLogExercise,
} from '../types/cadence';
import { getLoadedAccessToken, loadFirebaseRuntime } from './firebaseLoader';
import { stripUndefinedDeep } from './syncFirestore';
import type { ClassroomCourseSummary } from './googleWorkspace';
import { nextBackoffMs } from '../lib/syncEngine';

const LOCAL_STORAGE_KEY = 'cadence_local_state_v1';
const CLIENT_ID_KEY = 'cadence_local_client_id';

function getOrCreateLocalClientId(): string {
  try {
    let id = localStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      id = `local_${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return 'local_student';
  }
}

export interface CalendarConfirmRequest {
  title: string;
  description: string;
  actionLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
}

export interface PendingShortcutExtract {
  id: string;
  receivedAtUtc: string;
  transcript?: string;
  tasks: ExtractedTaskCandidate[];
}

interface PersistedLocalSnapshot {
  schemaVersion: number;
  profile: UserProfile;
  academicTerm: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  courses: Course[];
  attendanceLogs: AttendanceLog[];
  tasks: TaskItem[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  workoutLogs: WorkoutLog[];
  payments: PaymentItem[];
  paymentReviewQueue: PaymentReviewItem[];
  recurringDues: RecurringDue[];
  dailyMetrics: DailyMetric[];
  habits: DailyHabit[];
  calendarEvents: GoogleCalendarEvent[];
  emailDigest: CollegeEmailDigestItem[];
  emailReviewQueue?: EmailReviewItem[];
  processedEmailIds?: string[];
  processedPaymentEmailIds?: string[];
  classroomCourses: ClassroomCourseSummary[];
  classroomAnnouncements?: ClassroomAnnouncement[];
  commandHistory?: CommandHistoryEntry[];
  studyBlocks?: StudyBlock[];
  focusSessions?: FocusSession[];
  examPrepPlans?: ExamPrepPlan[];
  courseGrades?: CourseGradeRecord[];
  personalReminders?: PersonalReminder[];
  uiPrefs?: UiPrefs;
  driveBackupMeta?: DriveBackupMeta;
  splitPeople?: SplitPerson[];
  splitExpenses?: SplitExpense[];
  splitSettlements?: SplitSettlement[];
  whiteboardNotes?: WhiteboardNote[];
  lectureRecaps?: LectureRecap[];
  supplements?: Supplement[];
}

function createDefaultDriveBackupMeta(): DriveBackupMeta {
  return {
    autoBackupEnabled: true,
    includeWhiteboardImagesInBackup: false,
    recentBackups: [],
  };
}

export function createInitialSnapshot(ownerId: string): PersistedLocalSnapshot {
  const sample = createSampleCampusData(ownerId);
  return {
    schemaVersion: SCHEMA_VERSION,
    profile: createDefaultProfile(ownerId),
    academicTerm: createDefaultAcademicTerm(ownerId),
    academicEvents: sample.academicEvents,
    dayOrderOverrides: sample.dayOrderOverrides,
    courses: sample.courses,
    attendanceLogs: sample.attendanceLogs,
    tasks: sample.tasks,
    messSchedule: sample.messSchedule,
    gymDays: createStarterGymDays(ownerId),
    supplements: [],
    workoutLogs: sample.workoutLogs,
    payments: sample.payments,
    paymentReviewQueue: [],
    recurringDues: sample.recurringDues,
    dailyMetrics: sample.dailyMetrics,
    habits: createDefaultHabits(ownerId),
    calendarEvents: [],
    emailDigest: [],
    emailReviewQueue: [],
    processedEmailIds: [],
    processedPaymentEmailIds: [],
    classroomCourses: [],
    classroomAnnouncements: [],
    commandHistory: [],
    studyBlocks: [],
    focusSessions: [],
    examPrepPlans: [],
    courseGrades: [],
    personalReminders: [],
    uiPrefs: createDefaultUiPrefs(ownerId),
    driveBackupMeta: createDefaultDriveBackupMeta(),
    splitPeople: [],
    splitExpenses: [],
    splitSettlements: [],
    whiteboardNotes: [],
    lectureRecaps: [],
  };
}

function loadLocalSnapshot(ownerId: string): PersistedLocalSnapshot {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return createInitialSnapshot(ownerId);
    const parsed = JSON.parse(raw) as Partial<PersistedLocalSnapshot> & {
      exams?: Array<{
        id: string;
        courseId?: string;
        label: string;
        startUtc: string;
        room?: string;
        mapsQuery?: string;
        calendarEventId?: string;
        isSample?: boolean;
      }>;
    };
    if (parsed.schemaVersion !== SCHEMA_VERSION) return createInitialSnapshot(ownerId);
    const fallback = createInitialSnapshot(ownerId);

    // Migrate legacy cached `exams` -> unified `academicEvents` (A2) if present
    let academicEvents: AcademicEvent[] = Array.isArray(parsed.academicEvents)
      ? parsed.academicEvents
      : fallback.academicEvents;
    if (!Array.isArray(parsed.academicEvents) && Array.isArray(parsed.exams)) {
      const tz = parsed.profile?.timeZone || 'Asia/Kolkata';
      academicEvents = parsed.exams.map((ex) => {
        const parts = getLocalDateParts(new Date(ex.startUtc), tz);
        return {
          ownerId,
          id: ex.id,
          type: 'exam',
          title: ex.label,
          startDate: parts.dateLocal,
          endDate: parts.dateLocal,
          allDay: false,
          courseId: ex.courseId,
          startTimeLocal: parts.timeLocal,
          room: ex.room,
          mapsQuery: ex.mapsQuery,
          source: 'manual',
          confidence: 'high',
          confirmed: true,
          calendarEventId: ex.calendarEventId,
          isSample: ex.isSample ?? false,
          schemaVersion: SCHEMA_VERSION,
        };
      });
    }

    // Migrate legacy cached task timestamp keys (firstSeenAtUtc/openedAtUtc/lastSyncedAtUtc)
    const tasks: TaskItem[] = Array.isArray(parsed.tasks)
      ? parsed.tasks.map((rawTask) => {
          const legacy = rawTask as TaskItem & {
            firstSeenAtUtc?: string | null;
            openedAtUtc?: string | null;
            lastSyncedAtUtc?: string | null;
          };
          const { firstSeenAtUtc, openedAtUtc, lastSyncedAtUtc, ...rest } = legacy;
          return {
            ...rest,
            firstSeenAt: rest.firstSeenAt ?? firstSeenAtUtc ?? null,
            openedAt: rest.openedAt ?? openedAtUtc ?? null,
            lastSyncedAt: rest.lastSyncedAt ?? lastSyncedAtUtc ?? null,
            archived: rest.archived ?? false,
            isSample: rest.isSample ?? false,
          };
        })
      : fallback.tasks;

    // D4: Migrate any legacy academicTerm.holidays[] / examWeeks[] into unified academicEvents
    const termMigration = migrateLegacyAcademicTermToEvents(
      (parsed.academicTerm ?? fallback.academicTerm) as LegacyAcademicTermInput,
      academicEvents,
      ownerId,
      fallback.academicTerm
    );

    return {
      ...fallback,
      ...parsed,
      academicTerm: termMigration.academicTerm,
      profile: {
        ...fallback.profile,
        ...(parsed.profile ?? {}),
        calendarLayers: {
          ...DEFAULT_CALENDAR_LAYER_PREFS,
          ...(parsed.profile?.calendarLayers ?? {}),
        },
      },
      academicEvents: termMigration.academicEvents,
      dayOrderOverrides: Array.isArray(parsed.dayOrderOverrides) ? parsed.dayOrderOverrides : [],
      workoutLogs: Array.isArray(parsed.workoutLogs) ? parsed.workoutLogs : [],
      habits: Array.isArray(parsed.habits) ? parsed.habits : fallback.habits,
      emailReviewQueue: Array.isArray(parsed.emailReviewQueue) ? parsed.emailReviewQueue : [],
      processedEmailIds: Array.isArray(parsed.processedEmailIds) ? parsed.processedEmailIds.slice(-300) : [],
      processedPaymentEmailIds: Array.isArray(parsed.processedPaymentEmailIds)
        ? parsed.processedPaymentEmailIds.slice(-300)
        : [],
      commandHistory: Array.isArray(parsed.commandHistory) ? parsed.commandHistory.slice(0, 50) : [],
      studyBlocks: Array.isArray(parsed.studyBlocks) ? parsed.studyBlocks : [],
      focusSessions: Array.isArray(parsed.focusSessions) ? parsed.focusSessions : [],
      examPrepPlans: Array.isArray(parsed.examPrepPlans) ? parsed.examPrepPlans : [],
      courseGrades: Array.isArray(parsed.courseGrades) ? parsed.courseGrades : [],
      personalReminders: Array.isArray(parsed.personalReminders) ? parsed.personalReminders : [],
      uiPrefs: validateUiPrefs(parsed.uiPrefs, ownerId),
      driveBackupMeta: parsed.driveBackupMeta
        ? { ...createDefaultDriveBackupMeta(), ...parsed.driveBackupMeta }
        : createDefaultDriveBackupMeta(),
      splitPeople: Array.isArray(parsed.splitPeople) ? parsed.splitPeople : [],
      splitExpenses: Array.isArray(parsed.splitExpenses) ? parsed.splitExpenses : [],
      splitSettlements: Array.isArray(parsed.splitSettlements) ? parsed.splitSettlements : [],
      whiteboardNotes: Array.isArray(parsed.whiteboardNotes) ? parsed.whiteboardNotes : [],
      lectureRecaps: Array.isArray(parsed.lectureRecaps) ? parsed.lectureRecaps : [],
      supplements: Array.isArray(parsed.supplements) ? parsed.supplements : [],
      tasks,
    };
  } catch {
    return createInitialSnapshot(ownerId);
  }
}

interface CadenceContextValue {
  user: User | null;
  hasGoogleToken: boolean;
  tokenExpiredNotice: boolean;
  isSigningIn: boolean;
  isOnline: boolean;
  profile: UserProfile;
  academicTerm: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  courses: Course[];
  attendanceLogs: AttendanceLog[];
  tasks: TaskItem[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  supplements: Supplement[];
  workoutLogs: WorkoutLog[];
  payments: PaymentItem[];
  paymentReviewQueue: PaymentReviewItem[];
  recurringDues: RecurringDue[];
  dailyMetrics: DailyMetric[];
  habits: DailyHabit[];
  calendarEvents: GoogleCalendarEvent[];
  emailDigest: CollegeEmailDigestItem[];
  emailReviewQueue: EmailReviewItem[];
  processedEmailIds: string[];
  processedPaymentEmailIds: string[];
  gmailAccessError: {
    reason: GmailErrorReason;
    authState?: SourceAuthState;
    message: string;
    apiName?: string;
    missingScope?: string;
  } | null;
  gmailSyncStats: {
    resultSizeEstimate: number;
    fetchedMessageCount: number;
    skippedNewsletters: number;
    skippedNonWhitelisted: number;
    lastSyncedAtUtc?: string;
    fromCache?: boolean;
  } | null;
  classroomSyncError: {
    reason: GmailErrorReason;
    authState: SourceAuthState;
    message: string;
    apiName?: string;
    missingScope?: string;
  } | null;
  isPullingEmails: boolean;
  isScanningBankAlerts: boolean;
  classroomCourses: ClassroomCourseSummary[];
  classroomAnnouncements: ClassroomAnnouncement[];
  // Phase B bounded Firestore sync (mail / classroomPosts / syncState)
  mailDocs: MailMessageDoc[];
  classroomPostDocs: ClassroomPostDoc[];
  syncStateDoc: SyncStateDoc | null;
  fullSyncRunning: boolean;
  boundedSyncProgress: { source: 'gmail' | 'classroom'; phase: string; processed: number; written: number } | null;
  cancelBoundedSync: () => void;
  runBoundedSync: (opts?: { trigger?: 'auto' | 'manual' }) => Promise<void>;
  refreshBoundedSyncData: () => Promise<void>;
  pendingShortcutExtracts: PendingShortcutExtract[];
  // S6a collections
  studyBlocks: StudyBlock[];
  focusSessions: FocusSession[];
  examPrepPlans: ExamPrepPlan[];
  courseGrades: CourseGradeRecord[];
  personalReminders: PersonalReminder[];
  // S6b collections
  uiPrefs: UiPrefs;
  driveBackupMeta: DriveBackupMeta;
  splitPeople: SplitPerson[];
  splitExpenses: SplitExpense[];
  splitSettlements: SplitSettlement[];
  whiteboardNotes: WhiteboardNote[];
  lectureRecaps: LectureRecap[];
  syncStatus: SyncStatusMap;
  toastMessage: string | null;
  toastUndoEntryId: string | null;
  showToast: (msg: string, opts?: { undoEntryId?: string }) => void;
  dismissToast: () => void;
  dismissShortcutExtract: (id: string) => Promise<void>;
  calendarConfirm: CalendarConfirmRequest | null;
  requestCalendarConfirm: (req: CalendarConfirmRequest) => void;
  closeCalendarConfirm: () => void;
  // UI/Session slices driven by Action Layer (S3b)
  activeTab: HubTab;
  subtabHint: string | undefined;
  activeRestTimer: ActiveRestTimer | null;
  activeFocusTimer: ActiveFocusTimer | null;
  activeWorkout: ActiveWorkoutSession | null;
  commandHistory: CommandHistoryEntry[];
  setActiveTabDirect: (tab: HubTab, subtab?: string) => void;
  clearRestTimer: () => void;
  clearFocusTimer: () => void;
  recordCommandHistory: (entry: CommandHistoryEntry) => void;
  markCommandHistoryUndone: (entryId: string) => void;
  // Auth & Workspace
  signInWithGoogle: () => Promise<void>;
  /** Full-page redirect sign-in — used automatically in standalone mode or as popup fallback. */
  signInWithGoogleRedirect: () => Promise<void>;
  /** True after a popup sign-in failed in a way a redirect can fix (blocked/closed). */
  googleRedirectFallback: boolean;
  /** True when running as an installed PWA (standalone display mode). */
  isStandalonePwa: boolean;
  /** Last Google sign-in failure/cancel message from a redirect return; null when clean. */
  googleAuthError: string | null;
  signOutUser: () => Promise<void>;
  syncGoogleWorkspace: () => Promise<void>;
  syncNow: () => Promise<void>;
  refreshClassroomSync: () => Promise<void>;
  updateHiddenClassroomCourses: (hiddenIds: string[]) => Promise<void>;
  saveClassroomSelection: (selectedIds: string[], excludedIds: string[], confirmed?: boolean) => Promise<void>;
  removeExcludedClassroomData: (excludedIds: string[]) => Promise<number>;
  getServerAuthHeaders: () => Promise<Record<string, string>>;
  // Mutations
  updateProfile: (patch: Partial<UserProfile>) => Promise<void>;
  updateAcademicTerm: (patch: Partial<AcademicTerm>) => Promise<void>;
  saveAcademicEvent: (event: AcademicEvent) => Promise<void>;
  deleteAcademicEvent: (eventId: string) => Promise<void>;
  saveDayOrderOverride: (override: DayOrderOverride) => Promise<void>;
  deleteDayOrderOverride: (dateLocal: string) => Promise<void>;
  saveCourse: (course: Course) => Promise<void>;
  deleteCourse: (courseId: string) => Promise<void>;
  setAttendanceStatus: (courseId: string, blockId: string, dateLocal: string, status: AttendanceStatus | null) => Promise<void>;
  consumeStreakFreeze: (dateLocal: string) => Promise<void>;
  saveTask: (task: TaskItem) => Promise<void>;
  deleteTask: (taskId: string) => Promise<void>;
  markTaskOpened: (taskId: string) => Promise<void>;
  saveMessSchedule: (mess: MessSchedule) => Promise<void>;
  saveGymDay: (day: GymDay) => Promise<void>;
  saveSupplements: (supplements: Supplement[]) => Promise<void>;
  saveWorkoutLog: (log: WorkoutLog) => Promise<void>;
  deleteWorkoutLog: (logId: string) => Promise<void>;
  savePayment: (payment: PaymentItem) => Promise<void>;
  deletePayment: (paymentId: string) => Promise<void>;
  addPaymentReviewItem: (item: PaymentReviewItem) => void;
  approvePaymentReviewItem: (id: string) => Promise<void>;
  dismissPaymentReviewItem: (id: string) => void;
  acceptTransaction: (
    id: string,
    edits?: {
      amount?: number;
      merchant?: string;
      category?: string;
      paymentMethod?: PaymentItem['paymentMethod'];
    }
  ) => Promise<void>;
  dismissTransaction: (id: string) => Promise<void>;
  scanBankAlertEmails: (opts?: { forceRefresh?: boolean }) => Promise<{
    scanned: number;
    queued: number;
    regexParsed: number;
    aiParsed: number;
    error?: string;
  }>;
  parsePastedBankAlertText: (
    text: string,
    from?: string
  ) => Promise<{ ok: boolean; queued: number; parsedBy?: 'regex' | 'ai'; error?: string }>;
  saveRecurringDue: (due: RecurringDue) => Promise<void>;
  markRecurringDuePaid: (dueId: string) => Promise<void>;
  deleteRecurringDue: (dueId: string) => Promise<void>;
  saveDailyMetric: (metric: Partial<DailyMetric> & { dateLocal: string; source: DailyMetric['source'] }) => Promise<void>;
  saveHabit: (habit: DailyHabit) => Promise<void>;
  toggleHabitCompletion: (habitId: string, dateLocal: string) => Promise<void>;
  setAllHabitsForDate: (dateLocal: string, completed: boolean) => Promise<void>;
  deleteHabit: (habitId: string) => Promise<void>;
  markEmailOpened: (emailId: string) => void;
  pullGmailDigest: (opts?: { forceRefresh?: boolean }) => Promise<{
    fetchedHeaders: number;
    skippedNewsletters: number;
    queuedItems: number;
    cached?: boolean;
    error?: string;
  }>;
  extractPastedEmailText: (input: {
    from?: string;
    subject?: string;
    bodyText: string;
  }) => Promise<{ ok: boolean; queued: number; error?: string }>;
  acceptEmailItem: (id: string, edits?: EmailReviewEdits) => Promise<void>;
  dismissEmailItem: (id: string) => Promise<void>;
  resetProcessedEmails: () => void;
  linkCalendarEventToCourse: (eventId: string, courseId: string) => void;
  navigateTo: (tab: HubTab, subtab?: string) => Promise<void>;
  setLayer: (layer: keyof CalendarLayerPrefs, enabled: boolean) => Promise<void>;
  startRestTimer: (seconds: number, label?: string) => Promise<void>;
  startFocusTimer: (minutes: number, label?: string) => Promise<void>;
  skipMeal: (dateLocal: string, mealType?: MealType) => Promise<void>;
  logWater: (input: { liters?: number; ml?: number; dateLocal?: string }) => Promise<void>;
  logProtein: (grams: number, dateLocal?: string) => Promise<void>;
  startWorkout: (input?: { dayOfWeek?: number; focusTitle?: string; exercises?: WorkoutLogExercise[] }) => Promise<void>;
  updateActiveWorkout: (updater: (prev: ActiveWorkoutSession | null) => ActiveWorkoutSession | null) => void;
  logWorkoutSet: (input: {
    exerciseId?: string;
    exerciseName?: string;
    reps: string | number;
    weightKg: number;
    unit?: 'kg' | 'lb';
    sets?: number;
  }) => Promise<void>;
  finishWorkout: (input?: {
    durationMinutes?: number;
    notes?: string;
    dateLocal?: string;
    exercises?: WorkoutLogExercise[];
    focusTitle?: string;
    dayOfWeek?: number;
  }) => Promise<void>;
  // Cadence Secondary Calendar (B3, W3)
  scheduleCadenceAlert: (params: {
    targetKind: 'task' | 'exam' | 'due' | 'mess_all';
    targetId?: string;
    summary: string;
    description?: string;
    location?: string;
    startUtc: string;
    durationMinutes?: number;
    popupMinutesBefore?: number;
    recurrenceRule?: string[];
  }) => void;
  removeCadenceAlert: (params: {
    targetKind: 'task' | 'exam' | 'due';
    targetId: string;
    calendarEventId: string;
    summary: string;
  }) => void;
  // S6a (X1–X6) mutations
  saveStudyBlock: (block: StudyBlock) => Promise<void>;
  deleteStudyBlock: (blockId: string) => Promise<void>;
  logFocusSession: (session: FocusSession) => Promise<void>;
  deleteFocusSession: (sessionId: string) => Promise<void>;
  saveExamPrepPlan: (plan: ExamPrepPlan) => Promise<void>;
  saveCourseGradeRecord: (record: CourseGradeRecord) => Promise<void>;
  savePersonalReminder: (reminder: PersonalReminder) => Promise<void>;
  completePersonalReminder: (reminderId: string, dateLocal?: string) => Promise<void>;
  snoozePersonalReminder: (reminderId: string, days?: number, untilDateLocal?: string) => Promise<void>;
  deletePersonalReminder: (reminderId: string) => Promise<void>;
  updateCourseContact: (input: {
    courseId: string;
    professor?: string;
    professorEmail?: string;
    professorPhone?: string;
    emailSubjectTemplate?: string;
    officeHours?: CourseOfficeHour[];
  }) => Promise<void>;
  // S6b (X10, Customization Pack, X9, X8, X7) mutations
  updateDriveBackupMeta: (meta: Partial<DriveBackupMeta>) => Promise<void>;
  runDriveBackupNow: (opts?: { silent?: boolean }) => Promise<{ ok: boolean; fileName?: string; error?: string }>;
  updateUiPrefs: (patch: Partial<UiPrefs>) => Promise<void>;
  resetUiPrefs: () => Promise<void>;
  saveSplitPerson: (person: SplitPerson) => Promise<void>;
  saveSplitExpense: (expense: SplitExpense) => Promise<void>;
  deleteSplitExpense: (expenseId: string) => Promise<void>;
  recordSplitSettlement: (settlement: SplitSettlement) => Promise<void>;
  saveWhiteboardNote: (note: WhiteboardNote) => Promise<void>;
  deleteWhiteboardNote: (noteId: string) => Promise<void>;
  saveLectureRecap: (recap: LectureRecap, keepAudio?: boolean) => Promise<void>;
  deleteLectureRecap: (recapId: string) => Promise<void>;
  // Data lifecycle (L10, S5, S7, X10)
  loadSampleWeek: () => Promise<void>;
  clearSampleData: () => Promise<void>;
  exportJsonBackup: (opts?: { includeWhiteboardImages?: boolean }) => CadenceBackupPayload;
  importJsonBackup: (
    payload: unknown,
    strategy?: DriveRestoreStrategy
  ) => Promise<{ ok: boolean; error?: string }>;
  deleteAllUserData: (alsoDeleteCadenceCalendar: boolean) => Promise<void>;
  // S3a / S3b: Typed Action Layer & 20-item Undo Stack
  dispatchAction: <K extends ActionName>(name: K, input: ActionInputMap[K]) => Promise<ActionDispatchResult>;
  undoLastAction: () => Promise<UndoResult>;
  undoActionById: (undoEntryId: string) => Promise<UndoResult>;
  undoStack: UndoEntrySummary[];
  canUndo: boolean;
  getStateSnapshot: () => CadenceStateSnapshot;
}

const CadenceContext = createContext<CadenceContextValue | null>(null);

/**
 * Bug B: merge server-fetched docs into local state so a local edit always wins
 * over a stale server copy. Compare by `updatedAtUtc`; server replaces local only
 * when strictly newer (ties and missing timestamps keep local). Docs present only
 * locally (created locally, not yet pushed to server) are preserved.
 */
const updatedAtMs = (d: { updatedAtUtc?: string | null }): number =>
  d.updatedAtUtc ? Date.parse(d.updatedAtUtc) : -1;

function mergeServerDocs<T>(
  local: ReadonlyArray<T>,
  server: ReadonlyArray<T>,
  getKey: (d: T) => string = (d) => (d as { id?: string }).id ?? ''
): T[] {
  const byId = new Map(local.map((d) => [getKey(d), d]));
  const out: T[] = [];
  const serverIds = new Set<string>();
  for (const s of server) {
    const k = getKey(s);
    serverIds.add(k);
    const l = byId.get(k);
    if (!l) { out.push(s); continue; }
    const st = updatedAtMs(s as { updatedAtUtc?: string | null });
    const lt = updatedAtMs(l as { updatedAtUtc?: string | null });
    out.push(st > lt ? s : l);
  }
  for (const l of local) {
    if (!serverIds.has(getKey(l))) out.push(l);
  }
  return out;
}

function mergeServerDoc<T>(local: T | null, server: T): T {
  if (!local) return server;
  return updatedAtMs(server as { updatedAtUtc?: string | null }) >
    updatedAtMs(local as { updatedAtUtc?: string | null })
    ? server
    : local;
}

export { mergeServerDocs, mergeServerDoc };

/**
 * Wraps a collection state setter so Firestore watcher payloads are merged into
 * local state (local edits win over stale server copies) instead of overwriting
 * it. Handles React's SetStateAction (array or function updater) because
 * watchQuery's setter type is Dispatch<SetStateAction<T[]>>.
 */
function mergeSetter<T>(
  setX: React.Dispatch<React.SetStateAction<T[]>>,
  getKey: (d: T) => string = (d) => (d as { id?: string }).id ?? ''
): (v: React.SetStateAction<T[]>) => void {
  return (v) => setX((local) => mergeServerDocs(local, typeof v === 'function' ? v(local) : v, getKey) as T[]);
}

export const CadenceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const localClientId = useMemo(() => getOrCreateLocalClientId(), []);
  const initial = useMemo(() => loadLocalSnapshot(localClientId), [localClientId]);

  const [user, setUser] = useState<User | null>(null);
  const [hasGoogleToken, setHasGoogleToken] = useState(false);
  const [googleRedirectFallback, setGoogleRedirectFallback] = useState(false);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [googleAuthError, setGoogleAuthError] = useState<string | null>(null);
  const [tokenExpiredNotice, setTokenExpiredNotice] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const tokenCheckIntervalRef = useRef<number | null>(null);

  const [profile, setProfile] = useState<UserProfile>(initial.profile);
  const [academicTerm, setAcademicTerm] = useState<AcademicTerm>(initial.academicTerm);
  const [academicEvents, setAcademicEvents] = useState<AcademicEvent[]>(initial.academicEvents);
  const [dayOrderOverrides, setDayOrderOverrides] = useState<DayOrderOverride[]>(initial.dayOrderOverrides);
  const [courses, setCourses] = useState<Course[]>(initial.courses);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>(initial.attendanceLogs);
  const [tasks, setTasks] = useState<TaskItem[]>(initial.tasks);
  const [messSchedule, setMessSchedule] = useState<MessSchedule>(initial.messSchedule);
  const [gymDays, setGymDays] = useState<GymDay[]>(initial.gymDays);
  const [supplements, setSupplements] = useState<Supplement[]>(initial.supplements ?? []);
  const [workoutLogs, setWorkoutLogs] = useState<WorkoutLog[]>(initial.workoutLogs);
  const [payments, setPayments] = useState<PaymentItem[]>(initial.payments);
  const [paymentReviewQueue, setPaymentReviewQueue] = useState<PaymentReviewItem[]>(initial.paymentReviewQueue);
  const [recurringDues, setRecurringDues] = useState<RecurringDue[]>(initial.recurringDues);
  const [dailyMetrics, setDailyMetrics] = useState<DailyMetric[]>(initial.dailyMetrics);
  const [habits, setHabits] = useState<DailyHabit[]>(initial.habits);
  const [calendarEvents, setCalendarEvents] = useState<GoogleCalendarEvent[]>(initial.calendarEvents);
  const [emailDigest, setEmailDigest] = useState<CollegeEmailDigestItem[]>(initial.emailDigest);
  const [emailReviewQueue, setEmailReviewQueue] = useState<EmailReviewItem[]>(initial.emailReviewQueue ?? []);
  const [processedEmailIds, setProcessedEmailIds] = useState<string[]>(initial.processedEmailIds ?? []);
  const [processedPaymentEmailIds, setProcessedPaymentEmailIds] = useState<string[]>(
    initial.processedPaymentEmailIds ?? []
  );
  const [gmailAccessError, setGmailAccessError] = useState<{
    reason: GmailErrorReason;
    authState?: SourceAuthState;
    message: string;
    apiName?: string;
    missingScope?: string;
  } | null>(null);
  const [gmailSyncStats, setGmailSyncStats] = useState<{
    resultSizeEstimate: number;
    fetchedMessageCount: number;
    skippedNewsletters: number;
    skippedNonWhitelisted: number;
    lastSyncedAtUtc?: string;
    fromCache?: boolean;
  } | null>(null);
  const [classroomSyncError, setClassroomSyncError] = useState<{
    reason: GmailErrorReason;
    authState: SourceAuthState;
    message: string;
    apiName?: string;
    missingScope?: string;
  } | null>(null);
  const [isPullingEmails, setIsPullingEmails] = useState(false);
  const [isScanningBankAlerts, setIsScanningBankAlerts] = useState(false);
  const [classroomCourses, setClassroomCourses] = useState<ClassroomCourseSummary[]>(initial.classroomCourses);
  const [classroomAnnouncements, setClassroomAnnouncements] = useState<ClassroomAnnouncement[]>(
    initial.classroomAnnouncements ?? []
  );
  // Phase B bounded sync collections (loaded lazily — not part of cold-open budget)
  const [mailDocs, setMailDocs] = useState<MailMessageDoc[]>([]);
  const [classroomPostDocs, setClassroomPostDocs] = useState<ClassroomPostDoc[]>([]);
  const [syncStateDoc, setSyncStateDoc] = useState<SyncStateDoc | null>(null);
  const [fullSyncRunning, setFullSyncRunning] = useState(false);
  const [pendingShortcutExtracts, setPendingShortcutExtracts] = useState<PendingShortcutExtract[]>([]);
  const [studyBlocks, setStudyBlocks] = useState<StudyBlock[]>(initial.studyBlocks ?? []);
  const [focusSessions, setFocusSessions] = useState<FocusSession[]>(initial.focusSessions ?? []);
  const [examPrepPlans, setExamPrepPlans] = useState<ExamPrepPlan[]>(initial.examPrepPlans ?? []);
  const [courseGrades, setCourseGrades] = useState<CourseGradeRecord[]>(initial.courseGrades ?? []);
  const [personalReminders, setPersonalReminders] = useState<PersonalReminder[]>(initial.personalReminders ?? []);
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>(() => validateUiPrefs(initial.uiPrefs, localClientId));
  const [driveBackupMeta, setDriveBackupMeta] = useState<DriveBackupMeta>(
    () => initial.driveBackupMeta ?? createDefaultDriveBackupMeta()
  );
  const [splitPeople, setSplitPeople] = useState<SplitPerson[]>(initial.splitPeople ?? []);
  const [splitExpenses, setSplitExpenses] = useState<SplitExpense[]>(initial.splitExpenses ?? []);
  const [splitSettlements, setSplitSettlements] = useState<SplitSettlement[]>(initial.splitSettlements ?? []);
  const [whiteboardNotes, setWhiteboardNotes] = useState<WhiteboardNote[]>(initial.whiteboardNotes ?? []);
  const [lectureRecaps, setLectureRecaps] = useState<LectureRecap[]>(initial.lectureRecaps ?? []);

  const [syncStatus, setSyncStatus] = useState<SyncStatusMap>({
    calendar: { state: 'disconnected' },
    classroom: { state: 'disconnected' },
    gmail: { state: 'disconnected' },
  });

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastUndoEntryId, setToastUndoEntryId] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [calendarConfirm, setCalendarConfirm] = useState<CalendarConfirmRequest | null>(null);
  const undoStackRef = useRef<ActionUndoStack>(new ActionUndoStack());
  const [undoStack, setUndoStack] = useState<UndoEntrySummary[]>([]);

  // S3b UI/Session state slices managed by Action Layer
  const [activeTab, setActiveTab] = useState<HubTab>(() => {
    try {
      const raw = localStorage.getItem('cadence_last_nav_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { tab?: string };
        if (
          parsed.tab === 'today' ||
          parsed.tab === 'timetable' ||
          parsed.tab === 'tasks' ||
          parsed.tab === 'gym_mess' ||
          parsed.tab === 'life'
        ) {
          return parsed.tab;
        }
      }
    } catch {}
    return 'today';
  });
  const [subtabHint, setSubtabHint] = useState<string | undefined>(() => {
    try {
      const raw = localStorage.getItem('cadence_last_nav_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { subtab?: string };
        return typeof parsed.subtab === 'string' ? parsed.subtab : undefined;
      }
    } catch {}
    return undefined;
  });
  const [activeRestTimer, setActiveRestTimer] = useState<ActiveRestTimer | null>(null);
  const [activeFocusTimer, setActiveFocusTimer] = useState<ActiveFocusTimer | null>(null);
  const [activeWorkout, setActiveWorkout] = useState<ActiveWorkoutSession | null>(null);
  const [commandHistory, setCommandHistory] = useState<CommandHistoryEntry[]>(initial.commandHistory ?? []);

  const ownerId = user?.uid ?? localClientId;

  const stateRef = useRef<CadenceStateSnapshot>({
    ownerId,
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    messSchedule,
    gymDays,
    supplements,
    workoutLogs,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    habits,
    calendarEvents,
    emailDigest,
    emailReviewQueue,
    processedEmailIds,
    processedPaymentEmailIds,
    studyBlocks,
    focusSessions,
    examPrepPlans,
    courseGrades,
    personalReminders,
    uiPrefs,
    driveBackupMeta,
    splitPeople,
    splitExpenses,
    splitSettlements,
    whiteboardNotes,
    lectureRecaps,
    activeTab,
    subtabHint,
    activeRestTimer,
    activeFocusTimer,
    activeWorkout,
    commandHistory,
  });
  stateRef.current = {
    ownerId,
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    messSchedule,
    gymDays,
    supplements,
    workoutLogs,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    habits,
    calendarEvents,
    emailDigest,
    emailReviewQueue,
    processedEmailIds,
    processedPaymentEmailIds,
    studyBlocks,
    focusSessions,
    examPrepPlans,
    courseGrades,
    personalReminders,
    uiPrefs,
    driveBackupMeta,
    splitPeople,
    splitExpenses,
    splitSettlements,
    whiteboardNotes,
    lectureRecaps,
    activeTab,
    subtabHint,
    activeRestTimer,
    activeFocusTimer,
    activeWorkout,
    commandHistory,
  };

  const applyStatePatch = useCallback((patch: Partial<CadenceStateSnapshot>) => {
    stateRef.current = { ...stateRef.current, ...patch };
    if (patch.profile !== undefined) setProfile(patch.profile);
    if (patch.academicTerm !== undefined) setAcademicTerm(patch.academicTerm);
    if (patch.academicEvents !== undefined) setAcademicEvents(patch.academicEvents);
    if (patch.dayOrderOverrides !== undefined) setDayOrderOverrides(patch.dayOrderOverrides);
    if (patch.courses !== undefined) setCourses(patch.courses);
    if (patch.attendanceLogs !== undefined) setAttendanceLogs(patch.attendanceLogs);
    if (patch.tasks !== undefined) setTasks(patch.tasks);
    if (patch.messSchedule !== undefined) setMessSchedule(patch.messSchedule);
    if (patch.gymDays !== undefined) setGymDays(patch.gymDays);
    if (patch.workoutLogs !== undefined) setWorkoutLogs(patch.workoutLogs);
    if (patch.payments !== undefined) setPayments(patch.payments);
    if (patch.paymentReviewQueue !== undefined) setPaymentReviewQueue(patch.paymentReviewQueue);
    if (patch.recurringDues !== undefined) setRecurringDues(patch.recurringDues);
    if (patch.dailyMetrics !== undefined) setDailyMetrics(patch.dailyMetrics);
    if (patch.habits !== undefined) setHabits(patch.habits);
    if (patch.calendarEvents !== undefined) setCalendarEvents(patch.calendarEvents);
    if (patch.emailDigest !== undefined) setEmailDigest(patch.emailDigest);
    if (patch.emailReviewQueue !== undefined) setEmailReviewQueue(patch.emailReviewQueue);
    if (patch.processedEmailIds !== undefined) setProcessedEmailIds(patch.processedEmailIds);
    if (patch.processedPaymentEmailIds !== undefined) {
      setProcessedPaymentEmailIds(patch.processedPaymentEmailIds);
    }
    if (patch.activeTab !== undefined) {
      setActiveTab(patch.activeTab);
      try {
        localStorage.setItem(
          'cadence_last_nav_v1',
          JSON.stringify({ tab: patch.activeTab, subtab: patch.subtabHint })
        );
      } catch {}
    }
    if ('subtabHint' in patch) setSubtabHint(patch.subtabHint);
    if ('activeRestTimer' in patch) setActiveRestTimer(patch.activeRestTimer ?? null);
    if ('activeFocusTimer' in patch) setActiveFocusTimer(patch.activeFocusTimer ?? null);
    if ('activeWorkout' in patch) setActiveWorkout(patch.activeWorkout ?? null);
    if (patch.commandHistory !== undefined) setCommandHistory(patch.commandHistory);
    if (patch.studyBlocks !== undefined) setStudyBlocks(patch.studyBlocks);
    if (patch.focusSessions !== undefined) setFocusSessions(patch.focusSessions);
    if (patch.examPrepPlans !== undefined) setExamPrepPlans(patch.examPrepPlans);
    if (patch.courseGrades !== undefined) setCourseGrades(patch.courseGrades);
    if (patch.personalReminders !== undefined) setPersonalReminders(patch.personalReminders);
    if (patch.uiPrefs !== undefined) setUiPrefs(validateUiPrefs(patch.uiPrefs, stateRef.current.ownerId));
    if (patch.driveBackupMeta !== undefined) setDriveBackupMeta(patch.driveBackupMeta);
    if (patch.splitPeople !== undefined) setSplitPeople(patch.splitPeople);
    if (patch.splitExpenses !== undefined) setSplitExpenses(patch.splitExpenses);
    if (patch.splitSettlements !== undefined) setSplitSettlements(patch.splitSettlements);
    if (patch.whiteboardNotes !== undefined) setWhiteboardNotes(patch.whiteboardNotes);
    if (patch.lectureRecaps !== undefined) setLectureRecaps(patch.lectureRecaps);
    if (patch.supplements !== undefined) setSupplements(patch.supplements);
  }, []);

  const showToast = useCallback((msg: string, opts?: { undoEntryId?: string }) => {
    setToastMessage(msg);
    setToastUndoEntryId(opts?.undoEntryId ?? null);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      setToastUndoEntryId(null);
    }, opts?.undoEntryId ? 6500 : 4000);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToastMessage(null);
    setToastUndoEntryId(null);
  }, []);

  // Theme + Customization Pack UI Prefs application (Light/Dark + AA Accent CSS vars + Density/Text Size)
  useEffect(() => {
    const applyTheme = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const shouldDark = profile.theme === 'dark' || (profile.theme === 'system' && prefersDark);
      document.documentElement.classList.toggle('dark', shouldDark);
      applyUiPrefsToDocument(uiPrefs, shouldDark ? 'dark' : 'light');
    };
    applyTheme();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, [profile.theme, uiPrefs]);

  // Online/offline listeners
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Persist local snapshot offline cache so Today renders immediately even offline (P4).
  // Debounced (~300ms) so rapid state updates don't block main thread with repeated JSON.stringify,
  // and flushed immediately on pagehide / visibilitychange(hidden) / beforeunload.
  const debouncedSnapshotWriterRef = useRef(
    createDebouncedStorageWriter({ delayMs: 300 })
  );

  useEffect(() => {
    const writer = debouncedSnapshotWriterRef.current;
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        writer.flush();
      }
    };
    const onPageHide = () => writer.flush();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('beforeunload', onPageHide);
    }
    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('beforeunload', onPageHide);
      }
      writer.flush();
    };
  }, []);

  // Skip the initial render since we just hydrated from localStorage, avoiding a redundant main-thread JSON write on boot.
  const hasHydratedSnapshotRef = useRef(false);
  useEffect(() => {
    if (!hasHydratedSnapshotRef.current) {
      hasHydratedSnapshotRef.current = true;
      return;
    }
    const snap: PersistedLocalSnapshot = {
      schemaVersion: SCHEMA_VERSION,
      profile,
      academicTerm,
      academicEvents,
      dayOrderOverrides,
      courses,
      attendanceLogs,
      tasks,
      messSchedule,
      gymDays,
      supplements,
      workoutLogs,
      payments,
      paymentReviewQueue,
      recurringDues,
      dailyMetrics,
      habits,
      calendarEvents,
      emailDigest,
      emailReviewQueue,
      processedEmailIds,
      processedPaymentEmailIds,
      classroomCourses,
      classroomAnnouncements,
      commandHistory,
      studyBlocks,
      focusSessions,
      examPrepPlans,
      courseGrades,
      personalReminders,
      uiPrefs,
      driveBackupMeta,
      splitPeople,
      splitExpenses,
      splitSettlements,
      whiteboardNotes,
      lectureRecaps,
    };
    debouncedSnapshotWriterRef.current.schedule(LOCAL_STORAGE_KEY, () => JSON.stringify(snap));
  }, [
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    messSchedule,
    gymDays,
    supplements,
    workoutLogs,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    habits,
    calendarEvents,
    emailDigest,
    emailReviewQueue,
    processedEmailIds,
    processedPaymentEmailIds,
    classroomCourses,
    classroomAnnouncements,
    commandHistory,
    studyBlocks,
    focusSessions,
    examPrepPlans,
    courseGrades,
    personalReminders,
    uiPrefs,
    driveBackupMeta,
    splitPeople,
    splitExpenses,
    splitSettlements,
    whiteboardNotes,
    lectureRecaps,
  ]);

  // Firebase Auth listener (deferred until after first paint so vendor-firebase never blocks Today render)
  useEffect(() => {
    let active = true;
    let unsubAuth: (() => void) | null = null;
    let idleHandle: number | null = null;
    let timerHandle: number | null = null;

    const bootAuth = () => {
      if (!active) return;
      void loadFirebaseRuntime()
        .then(({ fb }) => {
          if (!active) return;
          // Completing a redirect sign-in returns the fresh user+token; the
          // regular initAuth listener then keeps state in sync. Failures and
          // cancels surface as googleAuthError on the signed-out screen.
          void fb.completeRedirectSignIn().then((res) => {
            if (res.status === 'signed-in' && res.user) {
              setUser(res.user);
              setHasGoogleToken(true);
              setGoogleRedirectFallback(false);
              setGoogleAuthError(null);
            } else if (res.status === 'error') {
              setGoogleAuthError(`Google sign-in failed: ${res.message}`);
            } else if (res.status === 'cancelled') {
              setGoogleAuthError('Google sign-in was cancelled or did not finish. You can try again below.');
            }
          });
          if (fb.isStandaloneDisplayMode()) setIsStandalonePwa(true);
          unsubAuth = fb.initAuth((authUser, token) => {
            setUser(authUser);
            // A Firebase user means the user is signed in — stay that way until they
            // log out, even if the Workspace access token has aged past its TTL
            // (it is silently refreshed on the next sync). Do not force re-auth on
            // every reload/tab restore.
            setHasGoogleToken(Boolean(authUser));
            setTokenExpiredNotice(false);
          });
          // Proactive token status check: surface "expired" state before sync tries
          const checkTokenStatus = () => {
            const status = fb.getGoogleTokenStatus();
            setHasGoogleToken(status.hasValidToken);
            if (status.isExpired) {
              setTokenExpiredNotice(true);
            }
          };
          checkTokenStatus();
          // Re-check periodically while app is visible
          tokenCheckIntervalRef.current = window.setInterval(() => {
            if (typeof document !== 'undefined' && !document.hidden) {
              checkTokenStatus();
            }
          }, 60_000);
        })
        .catch((err) => {
          // Offline / restricted environment — continue with local-first snapshot.
          console.error('[cadence] Firebase runtime load failed; continuing local-first.', err);
        });
    };

    const win = typeof window !== 'undefined' ? (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    }) : null;

    if (win?.requestIdleCallback) {
      idleHandle = win.requestIdleCallback(bootAuth, { timeout: 500 });
    } else if (typeof window !== 'undefined') {
      timerHandle = window.setTimeout(bootAuth, 200);
    }

    return () => {
      active = false;
      if (idleHandle !== null && win?.cancelIdleCallback) win.cancelIdleCallback(idleHandle);
      if (timerHandle !== null && typeof window !== 'undefined') window.clearTimeout(timerHandle);
      if (tokenCheckIntervalRef.current) window.clearInterval(tokenCheckIntervalRef.current);
      unsubAuth?.();
    };
  }, []);

  // Helper to safely mirror writes to Firestore when authenticated & Firestore is reachable
  const writeFirestoreDoc = useCallback(
    async (colPath: string, docId: string, data: Record<string, unknown>) => {
      if (!user) return;
      const { fb, fs } = await loadFirebaseRuntime();
      if (!fb.isFirestoreAvailable) return;
      const fullPath = `users/${user.uid}/${colPath}/${docId}`;
      // Deep-strip: nested `undefined` values (e.g. GymExerciseSlot.lastWeightKg)
      // make Firestore setDoc reject the WHOLE doc — this silently killed every
      // gymDay write in production. Same failure mode as the syncState bug.
      const cleaned = stripUndefinedDeep(data) as Record<string, unknown>;
      try {
        await fs.setDoc(fs.doc(fb.db, 'users', user.uid, colPath, docId), {
          ...cleaned,
          ownerId: user.uid,
          schemaVersion: SCHEMA_VERSION,
        });
      } catch (err) {
        fb.handleFirestoreError(err, fb.OperationType.WRITE, fullPath, true);
      }
    },
    [user]
  );

  const deleteFirestoreDoc = useCallback(
    async (colPath: string, docId: string) => {
      if (!user) return;
      const { fb, fs } = await loadFirebaseRuntime();
      if (!fb.isFirestoreAvailable) return;
      const fullPath = `users/${user.uid}/${colPath}/${docId}`;
      try {
        await fs.deleteDoc(fs.doc(fb.db, 'users', user.uid, colPath, docId));
      } catch (err) {
        fb.handleFirestoreError(err, fb.OperationType.DELETE, fullPath, true);
      }
    },
    [user]
  );

  // S8b (DEF-03): Strictly bounded cold-open limits summing to 147 (+2 single-doc listeners = 149 worst-case reads, still < 150).
  // academicEvents=40 covers a full semester calendar; the budget is rebalanced onto collections this account does not populate yet.
  const COLD_OPEN_LISTENER_LIMITS = {
    academicEvents: 40,
    dayOrderOverrides: 4,
    courses: 9,
    attendanceLogs: 15,
    tasks: 20,
    gymDays: 7,
    workoutLogs: 6,
    payments: 7,
    recurringDues: 4,
    dailyMetrics: 9,
    habits: 4,
    studyBlocks: 4,
    focusSessions: 3,
    examPrepPlans: 2,
    courseGrades: 3,
    personalReminders: 3,
    splitPeople: 2,
    splitExpenses: 2,
    splitSettlements: 1,
    whiteboardNotes: 1,
    lectureRecaps: 1,
  } as const;

  // Scoped, bounded Firestore listeners deferred until after first paint (requestIdleCallback)
  // One listener per collection max; bounded queries keep cold-open reads strictly under 150.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const unsubs: Array<() => void> = [];
    const uid = user.uid;
    let initialSnapshotReads = 0;

    const recordColdOpenRead = (count: number) => {
      initialSnapshotReads += Math.max(1, count);
      (window as Window & { __cadenceColdOpenReads?: number }).__cadenceColdOpenReads =
        initialSnapshotReads;
    };

    const attachListeners = () => {
      if (cancelled) return;
      void loadFirebaseRuntime().then(({ fb, fs }) => {
        if (cancelled || !fb.isFirestoreAvailable) return;

        const watchQuery = <T,>(
          colName: string,
          q: Query<DocumentData>,
          setter: React.Dispatch<React.SetStateAction<T[]>>
        ) => {
          let firstBatch = true;
          const unsub = fs.onSnapshot(
            q,
            (snap) => {
              if (firstBatch) {
                firstBatch = false;
                if (!snap.metadata.fromCache) {
                  recordColdOpenRead(snap.size);
                }
              }
              if (!snap.empty) {
                setter(snap.docs.map((d) => d.data() as T));
              } else if (!snap.metadata.fromCache) {
                // Server confirmed empty collection: clear non-sample remote items without wiping local starter samples
                setter((prev) => prev.filter((item) => (item as { isSample?: boolean }).isSample === true));
              }
            },
            (err) => {
              fb.handleFirestoreError(err, fb.OperationType.LIST, `users/${uid}/${colName}`, true);
            }
          );
          unsubs.push(unsub);
        };

        const col = (name: string) => fs.collection(fb.db, 'users', uid, name);

        watchQuery<AcademicEvent>('academicEvents', fs.query(col('academicEvents'), fs.orderBy('startDate', 'desc'), fs.limit(COLD_OPEN_LISTENER_LIMITS.academicEvents)), mergeSetter(setAcademicEvents));
        watchQuery<DayOrderOverride>('dayOrderOverrides', fs.query(col('dayOrderOverrides'), fs.limit(COLD_OPEN_LISTENER_LIMITS.dayOrderOverrides)), mergeSetter(setDayOrderOverrides, (d) => d.dateLocal));
        watchQuery<Course>('courses', fs.query(col('courses'), fs.limit(COLD_OPEN_LISTENER_LIMITS.courses)), mergeSetter(setCourses));
        watchQuery<TaskItem>('tasks', fs.query(col('tasks'), fs.limit(COLD_OPEN_LISTENER_LIMITS.tasks)), mergeSetter(setTasks));
        watchQuery<GymDay>('gymDays', fs.query(col('gymDays'), fs.limit(COLD_OPEN_LISTENER_LIMITS.gymDays)), mergeSetter(setGymDays, (d) => String(d.dayOfWeek)));
        watchQuery<WorkoutLog>(
          'workoutLogs',
          fs.query(col('workoutLogs'), fs.orderBy('dateLocal', 'desc'), fs.limit(COLD_OPEN_LISTENER_LIMITS.workoutLogs)),
          mergeSetter(setWorkoutLogs)
        );
        watchQuery<PaymentItem>(
          'payments',
          fs.query(col('payments'), fs.orderBy('timestampUtc', 'desc'), fs.limit(COLD_OPEN_LISTENER_LIMITS.payments)),
          mergeSetter(setPayments)
        );
        watchQuery<RecurringDue>('recurringDues', fs.query(col('recurringDues'), fs.limit(COLD_OPEN_LISTENER_LIMITS.recurringDues)), mergeSetter(setRecurringDues));
        watchQuery<DailyMetric>(
          'dailyMetrics',
          fs.query(col('dailyMetrics'), fs.orderBy('dateLocal', 'desc'), fs.limit(COLD_OPEN_LISTENER_LIMITS.dailyMetrics)),
          mergeSetter(setDailyMetrics, (d) => d.dateLocal)
        );
        watchQuery<DailyHabit>('habits', fs.query(col('habits'), fs.limit(COLD_OPEN_LISTENER_LIMITS.habits)), mergeSetter(setHabits));
        watchQuery<StudyBlock>('studyBlocks', fs.query(col('studyBlocks'), fs.limit(COLD_OPEN_LISTENER_LIMITS.studyBlocks)), mergeSetter(setStudyBlocks));
        watchQuery<FocusSession>('focusSessions', fs.query(col('focusSessions'), fs.limit(COLD_OPEN_LISTENER_LIMITS.focusSessions)), mergeSetter(setFocusSessions));
        watchQuery<ExamPrepPlan>('examPrepPlans', fs.query(col('examPrepPlans'), fs.limit(COLD_OPEN_LISTENER_LIMITS.examPrepPlans)), mergeSetter(setExamPrepPlans));
        watchQuery<CourseGradeRecord>('courseGrades', fs.query(col('courseGrades'), fs.limit(COLD_OPEN_LISTENER_LIMITS.courseGrades)), mergeSetter(setCourseGrades));
        watchQuery<PersonalReminder>('personalReminders', fs.query(col('personalReminders'), fs.limit(COLD_OPEN_LISTENER_LIMITS.personalReminders)), mergeSetter(setPersonalReminders));
        watchQuery<SplitPerson>('splitPeople', fs.query(col('splitPeople'), fs.limit(COLD_OPEN_LISTENER_LIMITS.splitPeople)), mergeSetter(setSplitPeople));
        watchQuery<SplitExpense>('splitExpenses', fs.query(col('splitExpenses'), fs.limit(COLD_OPEN_LISTENER_LIMITS.splitExpenses)), mergeSetter(setSplitExpenses));
        watchQuery<SplitSettlement>('splitSettlements', fs.query(col('splitSettlements'), fs.limit(COLD_OPEN_LISTENER_LIMITS.splitSettlements)), mergeSetter(setSplitSettlements));
        watchQuery<WhiteboardNote>('whiteboardNotes', fs.query(col('whiteboardNotes'), fs.limit(COLD_OPEN_LISTENER_LIMITS.whiteboardNotes)), mergeSetter(setWhiteboardNotes));
        watchQuery<LectureRecap>('lectureRecaps', fs.query(col('lectureRecaps'), fs.limit(COLD_OPEN_LISTENER_LIMITS.lectureRecaps)), mergeSetter(setLectureRecaps));

        // Single validated UI prefs doc (`users/{uid}/settings/uiPrefs`)
        let uiFirst = true;
        const unsubUiPrefs = fs.onSnapshot(
          fs.doc(fb.db, 'users', uid, 'settings', 'uiPrefs'),
          (snap) => {
            if (uiFirst) {
              uiFirst = false;
              if (!snap.metadata.fromCache) recordColdOpenRead(1);
            }
            if (snap.exists()) {
              setUiPrefs((local) => mergeServerDoc(local, validateUiPrefs(snap.data(), uid)));
            }
          },
          (err) => {
            fb.handleFirestoreError(err, fb.OperationType.GET, `users/${uid}/settings/uiPrefs`, true);
          }
        );
        unsubs.push(unsubUiPrefs);

        let driveFirst = true;
        const unsubDriveMeta = fs.onSnapshot(
          fs.doc(fb.db, 'users', uid, 'settings', 'driveBackupMeta'),
          (snap) => {
            if (driveFirst) {
              driveFirst = false;
              if (!snap.metadata.fromCache) recordColdOpenRead(1);
            }
            if (snap.exists()) {
              setDriveBackupMeta({
                ...createDefaultDriveBackupMeta(),
                ...(snap.data() as Partial<DriveBackupMeta>),
              });
            }
          },
          (err) => {
            fb.handleFirestoreError(err, fb.OperationType.GET, `users/${uid}/settings/driveBackupMeta`, true);
          }
        );
        unsubs.push(unsubDriveMeta);

        // Supplements live in a single doc (`users/{uid}/supplements/list`)
        let suppFirst = true;
        const unsubSupplements = fs.onSnapshot(
          fs.doc(fb.db, 'users', uid, 'supplements', 'list'),
          (snap) => {
            if (suppFirst) {
              suppFirst = false;
              if (!snap.metadata.fromCache) recordColdOpenRead(1);
            }
            if (snap.exists()) {
              const items = (snap.data() as { items?: Supplement[] }).items;
              if (Array.isArray(items)) setSupplements(items);
            }
          },
          (err) => {
            fb.handleFirestoreError(err, fb.OperationType.GET, `users/${uid}/supplements/list`, true);
          }
        );
        unsubs.push(unsubSupplements);
      });
    };

    // Defer network/IndexedDB listener attachment until after first paint
    let idleHandle: number | null = null;
    let timerHandle: number | null = null;
    const win = typeof window !== 'undefined' ? (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    }) : null;

    if (win?.requestIdleCallback) {
      idleHandle = win.requestIdleCallback(attachListeners, { timeout: 250 });
    } else if (typeof window !== 'undefined') {
      timerHandle = window.setTimeout(attachListeners, 120);
    }

    return () => {
      cancelled = true;
      if (idleHandle !== null && win?.cancelIdleCallback) win.cancelIdleCallback(idleHandle);
      if (timerHandle !== null && typeof window !== 'undefined') window.clearTimeout(timerHandle);
      unsubs.forEach((u) => u());
    };
  }, [user]);

  // Isolated bounded attendanceLogs listener so changing semesterStartDate doesn't re-read all other collections
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    let unsub: (() => void) | null = null;
    const uid = user.uid;
    void loadFirebaseRuntime().then(({ fb, fs }) => {
      if (cancelled || !fb.isFirestoreAvailable) return;
      let firstBatch = true;
      const q = fs.query(
        fs.collection(fb.db, 'users', uid, 'attendanceLogs'),
        fs.where('dateLocal', '>=', academicTerm.semesterStartDate),
        fs.limit(COLD_OPEN_LISTENER_LIMITS.attendanceLogs)
      );
      unsub = fs.onSnapshot(
        q,
        (snap) => {
          if (firstBatch) {
            firstBatch = false;
            if (!snap.metadata.fromCache) {
              const winRef = window as Window & { __cadenceColdOpenReads?: number };
              winRef.__cadenceColdOpenReads = (winRef.__cadenceColdOpenReads ?? 0) + Math.max(1, snap.size);
            }
          }
          if (!snap.empty) {
            setAttendanceLogs(snap.docs.map((d) => d.data() as AttendanceLog));
          } else if (!snap.metadata.fromCache) {
            setAttendanceLogs((prev) => prev.filter((item) => (item as { isSample?: boolean }).isSample === true));
          }
        },
        (err) => {
          fb.handleFirestoreError(err, fb.OperationType.LIST, `users/${uid}/attendanceLogs`, true);
        }
      );
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [academicTerm.semesterStartDate, user]);

  const getServerAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Cadence-Client-Id': localClientId,
    };
    const { fb } = await loadFirebaseRuntime();
    const idToken = await fb.getFirebaseIdToken();
    if (idToken) {
      headers['X-Firebase-Id-Token'] = idToken;
      headers['Authorization'] = `Bearer ${idToken}`;
    }
    return headers;
  }, [localClientId]);

  // Pull any pending iOS Shortcuts /api/health payloads on boot/online
  const pullPendingShortcutsHealth = useCallback(async () => {
    if (!isOnline) return;
    try {
      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/health/pending', { headers });
      if (!res.ok) return;
      const data = (await res.json()) as {
        entries?: Array<{
          id: string;
          dateLocal: string;
          steps?: number;
          activeCaloriesKcal?: number;
          sleepHours?: number;
          restingHeartRateBpm?: number;
          waterLiters?: number;
          proteinGrams?: number;
          receivedAtUtc: string;
        }>;
      };
      const entries = data.entries ?? [];
      if (entries.length === 0) return;

      const { mergeDailyMetricPayload } = await import('../lib/healthWebhook');
      setDailyMetrics((prev) => {
        const next = [...prev];
        for (const e of entries) {
          const idx = next.findIndex((m) => m.dateLocal === e.dateLocal);
          const merged = mergeDailyMetricPayload(idx >= 0 ? next[idx] : undefined, e, {
            ownerId,
            dateLocal: e.dateLocal,
            nowIso: e.receivedAtUtc,
            source: 'ios_shortcut',
          });
          if (idx >= 0) next[idx] = merged;
          else next.push(merged);
          void writeFirestoreDoc('dailyMetrics', merged.dateLocal, merged as unknown as Record<string, unknown>);
        }
        return next;
      });

      await fetch('/api/health/ack', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ids: entries.map((e) => e.id) }),
      });
      showToast(`Synced ${entries.length} Apple Health update(s) from iOS Shortcut.`);
    } catch {
      // Quietly retry next time
    }
  }, [getServerAuthHeaders, isOnline, ownerId, showToast, writeFirestoreDoc]);

  // Spike (b): Pull any pending iOS Shortcut /api/ai/extract tasks straight into the installed PWA
  const pullPendingShortcutsExtracts = useCallback(async () => {
    if (!isOnline) return;
    try {
      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/extract/pending', { headers });
      if (!res.ok) return;
      const data = (await res.json()) as { entries?: PendingShortcutExtract[] };
      const entries = (data.entries ?? []).filter((e) => Array.isArray(e.tasks) && e.tasks.length > 0);
      setPendingShortcutExtracts(entries);
    } catch {
      // Quietly retry on next focus/online
    }
  }, [getServerAuthHeaders, isOnline]);

  const dismissShortcutExtract = useCallback(
    async (id: string) => {
      setPendingShortcutExtracts((prev) => prev.filter((e) => e.id !== id));
      try {
        const headers = await getServerAuthHeaders();
        await fetch('/api/extract/ack', {
          method: 'POST',
          headers,
          body: JSON.stringify({ ids: [id] }),
        });
      } catch {
        // Best-effort ack
      }
    },
    [getServerAuthHeaders]
  );

  useEffect(() => {
    if (!user || (typeof document !== 'undefined' && document.hidden)) return;
    const timer = window.setTimeout(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void pullPendingShortcutsHealth();
        void pullPendingShortcutsExtracts();
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [pullPendingShortcutsExtracts, pullPendingShortcutsHealth, user]);

  const extractTaskClassroomCourseId = (t: TaskItem): string | undefined => {
    if (t.classroomCourseId) return t.classroomCourseId;
    if (t.externalId?.startsWith('classroom_')) {
      const rest = t.externalId.slice('classroom_'.length);
      const sep = rest.indexOf('_');
      if (sep > 0) return rest.slice(0, sep);
    }
    return undefined;
  };

  const updateProfileRef = useRef<((patch: Partial<UserProfile>) => Promise<void>) | null>(null);

  // Phase B: bounded persistent Google sync → Firestore (mail/classroomPosts/syncState).
  // Lazy readers keep these collections out of the cold-open listener budget.
  const refreshBoundedSyncData = useCallback(async () => {
    if (!user) {
      setMailDocs([]);
      setClassroomPostDocs([]);
      setSyncStateDoc(null);
      return;
    }
    const uid = user.uid;
    const sf = await import('./syncFirestore');
    const [mail, posts, state] = await Promise.all([
      sf.readRecentMail(uid),
      sf.readRecentClassroomPosts(uid),
      sf.readSyncState(uid),
    ]);
    setMailDocs(mail);
    setClassroomPostDocs(posts);
    setSyncStateDoc(state);
  }, [user]);

  // Auto-triggered bounded syncs are capped at one attempt per 15 minutes per
  // app session; manual "Sync now" is unrestricted. Cursor-level minInterval
  // (passed to runFullSync) enforces the same gate across reloads.
  const lastAutoBoundedSyncAtRef = useRef(0);
  const lastAutoClassifyAtRef = useRef(0);
  const boundedSyncCancelRef = useRef<{ cancelled: boolean } | null>(null);
  const [boundedSyncProgress, setBoundedSyncProgress] = useState<{
    source: 'gmail' | 'classroom';
    phase: string;
    processed: number;
    written: number;
  } | null>(null);
  const BOUNDED_SYNC_AUTO_MIN_INTERVAL_MS = 15 * 60 * 1000;
  /** Auto (background) classification may use at most 40% of the daily AI cap. */
  const AUTO_CLASSIFY_BUDGET_RATIO = 0.4;

  const cancelBoundedSync = useCallback(() => {
    if (boundedSyncCancelRef.current) boundedSyncCancelRef.current.cancelled = true;
  }, []);

  const runBoundedSync = useCallback(async (opts?: { trigger?: 'auto' | 'manual' }) => {
    const trigger = opts?.trigger ?? 'manual';
    let token = getLoadedAccessToken();
    if (!token && user) {
      // Bug L: mint a fresh access token from the server-stored refresh token,
      // falling back to silent popup refresh when no server token is stored.
      const { fb } = await loadFirebaseRuntime();
      const refreshed = await fb.refreshGoogleAccessTokenFromServer() ?? await fb.refreshGoogleAccessTokenSilently();
      token = refreshed ?? getLoadedAccessToken();
    }
    if (!token || !user) {
      // Visible state instead of a silent no-op: the panel shows Reconnect.
      if (user && !token) setHasGoogleToken(true); // Firebase session still valid
      return;
    }
    const nowMs = Date.now();
    if (trigger === 'auto') {
      if (nowMs - lastAutoBoundedSyncAtRef.current < BOUNDED_SYNC_AUTO_MIN_INTERVAL_MS) return;
      lastAutoBoundedSyncAtRef.current = nowMs;
    }
    if (boundedSyncCancelRef.current) return; // already running
    const cancelState = { cancelled: false };
    boundedSyncCancelRef.current = cancelState;
    setBoundedSyncProgress(null);
    setFullSyncRunning(true);
    try {
      const whitelistInfo = ensureDefaultCollegeWhitelist(
        profile.collegeSenderWhitelist,
        profile.whitelistSeedVersion
      );
      const { runFullSync } = await import('./fullSync');
      const effectiveSelectedIds = Array.isArray(profile.selectedClassroomCourseIds)
        ? profile.selectedClassroomCourseIds
        : undefined;
      await runFullSync({
        accessToken: token,
        ownerId: user.uid,
        whitelist: whitelistInfo.whitelist,
        courses,
        daysWindow: profile.emailDigestDays ?? 30,
        includeBankAlerts: profile.bankAlertEnabled,
        bankSenders: profile.bankSenderWhitelist,
        includeUpdates: profile.emailIncludeUpdates ?? true,
        includePromotions: profile.emailIncludePromotions ?? false,
        includeSocial: profile.emailIncludeSocial ?? false,
        includeSent: profile.emailIncludeSent ?? false,
        classroom: {
          selectedCourseIds: effectiveSelectedIds,
          hiddenCourseIds: profile.hiddenClassroomCourseIds ?? [],
        },
        minIntervalMs: trigger === 'auto' ? BOUNDED_SYNC_AUTO_MIN_INTERVAL_MS : 0,
        timeZone: profile.timeZone,
        isCancelled: () => cancelState.cancelled,
        onProgress: (p) => setBoundedSyncProgress(p),
      });

      // B3: rules-passed mail gets a bounded AI classification pass. Manual
      // syncs always classify; auto syncs classify at most once per 15 min AND
      // may consume at most 40% of the daily AI cap, leaving headroom for
      // manual syncs and voice features.
      const canClassify =
        trigger === 'manual' ||
        nowMs - lastAutoClassifyAtRef.current >= BOUNDED_SYNC_AUTO_MIN_INTERVAL_MS;
      if (canClassify && !cancelState.cancelled) {
        if (trigger === 'auto') lastAutoClassifyAtRef.current = nowMs;
        try {
          const { classifyPendingMailDocs } = await import('./mailClassifier');
          const { writeDocsBatch } = await import('./syncFirestore');
          let maxBatches: number | undefined;
          if (trigger === 'auto') {
            try {
              const headers = await getServerAuthHeaders();
              const statusRes = await fetch('/api/ai/status', { headers });
              if (statusRes.ok) {
                const st = (await statusRes.json()) as { usedToday?: number; dailyCap?: number };
                const cap = typeof st.dailyCap === 'number' && st.dailyCap > 0 ? st.dailyCap : 150;
                const used = typeof st.usedToday === 'number' ? st.usedToday : 0;
                maxBatches = Math.max(0, Math.floor(cap * AUTO_CLASSIFY_BUDGET_RATIO) - used);
              }
            } catch {
              maxBatches = 0; // can't verify budget → don't spend auto AI calls
            }
          }
          if (trigger === 'manual' || (maxBatches ?? 0) > 0) {
            await classifyPendingMailDocs({
              ownerId: user.uid,
              timeZone: profile.timeZone,
              courses,
              maxBatches,
              deps: {
                getAuthHeaders: getServerAuthHeaders,
                writeDocs: (uid, docs) => writeDocsBatch(uid, 'mail', docs),
              },
            });
          }
        } catch {
          // Classification is best-effort; docs stay 'rule' and retry next run.
        }
      }
    } catch {
      // Sync failures are captured in syncState cursors; UI surfaces them via syncStateDoc.
    } finally {
      boundedSyncCancelRef.current = null;
      setBoundedSyncProgress(null);
      setFullSyncRunning(false);
      void refreshBoundedSyncData();
    }
  }, [
    courses,
    getServerAuthHeaders,
    profile.bankAlertEnabled,
    profile.bankSenderWhitelist,
    profile.collegeSenderWhitelist,
    profile.emailDigestDays,
    profile.emailIncludePromotions,
    profile.emailIncludeSent,
    profile.emailIncludeSocial,
    profile.emailIncludeUpdates,
    profile.hiddenClassroomCourseIds,
    profile.selectedClassroomCourseIds,
    profile.timeZone,
    profile.whitelistSeedVersion,
    refreshBoundedSyncData,
    user,
  ]);

  // Hydrate bounded sync collections whenever the signed-in user changes.
  useEffect(() => {
    void refreshBoundedSyncData();
  }, [refreshBoundedSyncData]);

  // Browser-direct Google Workspace Sync (S3, P4, P5, Phase A)
  const runWorkspaceSync = useCallback(
    async (opts?: { forceRefresh?: boolean; hiddenIdsOverride?: string[]; selectedIdsOverride?: string[] }) => {
      let token = getLoadedAccessToken();
      if (!token && user) {
        // Bug L: mint a fresh access token from the server-stored refresh token,
        // falling back to silent popup refresh when no server token is stored.
        const { fb } = await loadFirebaseRuntime();
        const refreshed = await fb.refreshGoogleAccessTokenFromServer() ?? await fb.refreshGoogleAccessTokenSilently();
        token = refreshed ?? getLoadedAccessToken();
      }
      if (!token) {
        // Keep the signed-in state when a Firebase session exists; only the Workspace
        // access token is missing/expired. Surface a reconnect prompt (expired) vs a
        // first-time sign-in (disconnected) accordingly.
        setHasGoogleToken(Boolean(user));
        setTokenExpiredNotice(Boolean(user));
        const fallbackAuthState: SourceAuthState = user ? 'expired' : 'disconnected';
        setSyncStatus((prev) => ({
          calendar: { ...prev.calendar, state: user ? 'error' : 'disconnected', authState: user && calendarEvents.length > 0 ? 'cached' : fallbackAuthState },
          classroom: { ...prev.classroom, state: user ? 'error' : 'disconnected', authState: user && (classroomCourses.length > 0 || classroomAnnouncements.length > 0) ? 'cached' : fallbackAuthState },
          gmail: { ...prev.gmail, state: user ? 'error' : 'disconnected', authState: user && emailDigest.length > 0 ? 'cached' : fallbackAuthState },
        }));
        return;
      }

      setSyncStatus((prev) => ({
        calendar: { ...prev.calendar, state: 'syncing' },
        classroom: { ...prev.classroom, state: 'syncing' },
        gmail: { ...prev.gmail, state: 'syncing' },
      }));

      const whitelistInfo = ensureDefaultCollegeWhitelist(
        profile.collegeSenderWhitelist,
        profile.whitelistSeedVersion
      );
      if (whitelistInfo.changed) {
        void updateProfileRef.current?.({
          collegeSenderWhitelist: whitelistInfo.whitelist,
          whitelistSeedVersion: whitelistInfo.seedVersion,
        });
      }

      const effectiveSelectedIds =
        opts?.selectedIdsOverride ??
        (Array.isArray(profile.selectedClassroomCourseIds) ? profile.selectedClassroomCourseIds : undefined);
      const effectiveHiddenIds = opts?.hiddenIdsOverride ?? profile.hiddenClassroomCourseIds ?? [];
      const nowIso = new Date().toISOString();
      const gws = await import('./googleWorkspace');

      const [calRes, clsRes, gmailRes] = await Promise.allSettled([
        gws.fetchPrimaryCalendarEvents(token, 7, undefined, { forceRefresh: opts?.forceRefresh }),
        gws.fetchClassroomSync(token, ownerId, tasks, profile.timeZone, {
          forceRefresh: opts?.forceRefresh,
          selectedCourseIds: effectiveSelectedIds,
          hiddenCourseIds: effectiveHiddenIds,
          deletedExternalIds: profile.deletedClassroomExternalIds ?? [],
          permanentExcludedCourseIds: profile.permanentExcludedClassroomCourseIds ?? [],
          academicTerm,
        }),
        gws.fetchGmailDigestHeaders(token, {
          whitelist: whitelistInfo.whitelist,
          courses,
          daysWindow: profile.emailDigestDays ?? 30,
          includeBankAlerts: profile.bankAlertEnabled,
          bankSenders: profile.bankSenderWhitelist,
          includeUpdates: profile.emailIncludeUpdates ?? true,
          includePromotions: profile.emailIncludePromotions ?? false,
          includeSocial: profile.emailIncludeSocial ?? false,
          includeSent: profile.emailIncludeSent ?? false,
          existingDigest: emailDigest,
          forceRefresh: opts?.forceRefresh,
          maxResults: 250,
        }),
      ]);

      let anyAuthExpired = false;

      if (calRes.status === 'fulfilled') {
        setCalendarEvents(calRes.value);
        setSyncStatus((s) => ({
          ...s,
          calendar: { state: 'ok', authState: 'connected', lastSyncedAtUtc: nowIso },
        }));
      } else {
        const err = calRes.reason;
        if (err instanceof gws.WorkspaceAuthError && err.status === 401) anyAuthExpired = true;
        setSyncStatus((s) => ({
          ...s,
          calendar: {
            ...s.calendar,
            state: 'error',
            authState: err instanceof gws.WorkspaceAuthError ? err.authState : 'blocked',
            apiName: err instanceof gws.WorkspaceAuthError ? err.apiName : undefined,
            missingScope: err instanceof gws.WorkspaceAuthError ? err.missingScope : undefined,
            errorMessage: err?.message || 'Calendar sync failed',
          },
        }));
      }

      if (clsRes.status === 'fulfilled') {
        setClassroomSyncError(null);
        setClassroomCourses(clsRes.value.classroomCourses);

        // Migrate legacy hiddenClassroomCourseIds or initialize first-run preselection
        const resolved = resolveClassroomSelectionState({
          activeCourses: clsRes.value.classroomCourses,
          timetableCourses: courses,
          selectedClassroomCourseIds:
            opts?.selectedIdsOverride ?? profile.selectedClassroomCourseIds,
          excludedClassroomCourseIds: profile.excludedClassroomCourseIds,
          classroomSelectionConfirmed: profile.classroomSelectionConfirmed,
          hiddenClassroomCourseIds: effectiveHiddenIds,
        });
        if (
          !Array.isArray(profile.selectedClassroomCourseIds) &&
          clsRes.value.classroomCourses.length > 0
        ) {
          void updateProfileRef.current?.({
            selectedClassroomCourseIds: resolved.selectedIds,
            excludedClassroomCourseIds: resolved.excludedIds,
            classroomSelectionConfirmed: resolved.confirmed,
            classroomSelectionSource: resolved.migratedFromHidden ? 'migration' : 'preselect',
            classroomSelectionUpdatedAtUtc: new Date().toISOString(),
          });
        }

        const activeSelectedSet = new Set(resolved.selectedIds);
        setClassroomAnnouncements(
          clsRes.value.announcements.filter((ann) => activeSelectedSet.has(ann.courseId))
        );

        // Merge Classroom tasks for selected courses (keep existing excluded-class tasks until user confirms removal)
        setTasks((prev) => {
          const byExt = new Map(clsRes.value.mergedTasks.map((t) => [t.externalId!, t]));
          const kept = prev.filter((t) => {
            if (t.externalId && byExt.has(t.externalId)) return false;
            return true;
          });
          return [...kept, ...clsRes.value.mergedTasks];
        });
        for (const t of clsRes.value.mergedTasks) {
          void writeFirestoreDoc('tasks', t.id, t as unknown as Record<string, unknown>);
        }
        setSyncStatus((s) => ({
          ...s,
          classroom: {
            state: 'ok',
            authState: clsRes.value.fromCache ? 'cached' : 'connected',
            lastSyncedAtUtc: clsRes.value.fromCache ? s.classroom.lastSyncedAtUtc ?? nowIso : nowIso,
            cachedAtUtc: clsRes.value.fromCache ? nowIso : undefined,
          },
        }));
      } else {
        const err = clsRes.reason;
        if (err instanceof gws.WorkspaceAuthError && err.status === 401) anyAuthExpired = true;
        const authErr =
          err instanceof gws.WorkspaceAuthError
            ? {
                reason: err.reason,
                authState: err.authState,
                message: err.message,
                apiName: err.apiName,
                missingScope: err.missingScope,
              }
            : {
                reason: 'unknown' as const,
                authState: 'blocked' as const,
                message: err?.message || 'Classroom sync failed',
              };
        setClassroomSyncError(authErr);
        setSyncStatus((s) => ({
          ...s,
          classroom: {
            ...s.classroom,
            state: 'error',
            authState: authErr.authState,
            apiName: authErr.apiName,
            missingScope: authErr.missingScope,
            errorMessage: authErr.message,
          },
        }));
      }

      if (gmailRes.status === 'fulfilled') {
        const gRes = gmailRes.value;
        setGmailAccessError(null);
        setEmailDigest(gRes.items);
        setGmailSyncStats((prev) => ({
          resultSizeEstimate: gRes.resultSizeEstimate,
          fetchedMessageCount: gRes.fetchedMessageCount,
          skippedNewsletters: gRes.skippedNewsletters,
          skippedNonWhitelisted: gRes.skippedNonWhitelisted,
          lastSyncedAtUtc: gRes.fromCache ? prev?.lastSyncedAtUtc ?? nowIso : nowIso,
          fromCache: gRes.fromCache,
        }));
        setSyncStatus((s) => ({
          ...s,
          gmail: {
            state: 'ok',
            authState: gRes.fromCache ? 'cached' : 'connected',
            lastSyncedAtUtc: gRes.fromCache ? s.gmail.lastSyncedAtUtc ?? nowIso : nowIso,
            cachedAtUtc: gRes.fromCache ? nowIso : undefined,
          },
        }));
      } else {
        const err = gmailRes.reason;
        if (err instanceof gws.WorkspaceAuthError && err.status === 401) anyAuthExpired = true;
        const authErr =
          err instanceof gws.WorkspaceAuthError
            ? {
                reason: err.reason,
                authState: err.authState,
                message: err.message,
                apiName: err.apiName,
                missingScope: err.missingScope,
              }
            : {
                reason: 'unknown' as const,
                authState: 'blocked' as const,
                message: err?.message || 'Gmail sync failed',
              };
        setGmailAccessError(authErr);
        setSyncStatus((s) => ({
          ...s,
          gmail: {
            ...s.gmail,
            state: 'error',
            authState: authErr.authState,
            apiName: authErr.apiName,
            missingScope: authErr.missingScope,
            errorMessage: authErr.message,
          },
        }));
      }

      // Phase B: kick the bounded persistent sync after a successful workspace pull.
      // Engine self-throttles via syncState cursors (min interval + backoff).
      if (gmailRes.status === 'fulfilled' || clsRes.status === 'fulfilled') {
        void runBoundedSync({ trigger: 'auto' });
      }

      if (anyAuthExpired) {
        const { fb } = await loadFirebaseRuntime();
        fb.clearAccessToken();
        setHasGoogleToken(false);
        setTokenExpiredNotice(true);
      }
    },
    [
      calendarEvents.length,
      classroomAnnouncements.length,
      classroomCourses.length,
      courses,
      emailDigest,
      ownerId,
      profile.bankAlertEnabled,
      profile.bankSenderWhitelist,
      profile.classroomSelectionConfirmed,
      profile.collegeSenderWhitelist,
      profile.emailDigestDays,
      profile.emailIncludePromotions,
      profile.emailIncludeSent,
      profile.emailIncludeSocial,
      profile.emailIncludeUpdates,
      profile.excludedClassroomCourseIds,
      profile.hiddenClassroomCourseIds,
      profile.selectedClassroomCourseIds,
      profile.timeZone,
      profile.whitelistSeedVersion,
      runBoundedSync,
      tasks,
      user,
      writeFirestoreDoc,
    ]
  );

  const syncGoogleWorkspace = useCallback(async () => {
    await runWorkspaceSync();
  }, [runWorkspaceSync]);

  const syncNow = useCallback(async () => {
    await runWorkspaceSync({ forceRefresh: true });
  }, [runWorkspaceSync]);

  const refreshClassroomSync = useCallback(async () => {
    await runWorkspaceSync({ forceRefresh: true });
  }, [runWorkspaceSync]);

  const signInWithGoogle = useCallback(async () => {
    setIsSigningIn(true);
    setGoogleRedirectFallback(false);
    try {
      const { fb } = await loadFirebaseRuntime();
      // Installed PWA (iOS home-screen app): popups cannot complete there —
      // the window either never opens or dies in Safari. Go straight to the
      // full-page redirect flow, which stays inside the app webview.
      if (fb.isStandaloneDisplayMode()) {
        await fb.googleSignInRedirect();
        return; // page navigates away; completion handled on reload
      }
      const res = await fb.googleSignIn();
      setUser(res.user);
      setHasGoogleToken(true);
      setGoogleRedirectFallback(false);
      setGoogleAuthError(null);
      setTokenExpiredNotice(false);
      showToast(`Connected as ${res.user.email ?? 'Google Account'}`);
      // Kick off immediate sync with fresh token
      setTimeout(() => {
        void syncGoogleWorkspace();
      }, 150);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/popup-timeout' ||
        code === 'auth/popup-failed-to-open'
      ) {
        setGoogleRedirectFallback(true);
        showToast('Popup sign-in did not complete — use "Try redirect sign-in" below.');
      } else {
        showToast(err instanceof Error ? err.message : 'Google sign-in cancelled or failed.');
      }
    } finally {
      setIsSigningIn(false);
    }
  }, [showToast, syncGoogleWorkspace]);

  const signInWithGoogleRedirect = useCallback(async () => {
    setIsSigningIn(true);
    try {
      const { fb } = await loadFirebaseRuntime();
      showToast('Opening Google sign-in…');
      await fb.googleSignInRedirect();
      // Page navigates away; completion handled by completeRedirectSignIn on load.
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Redirect sign-in failed to start.';
      setGoogleAuthError(msg);
      showToast(msg);
      setIsSigningIn(false);
    }
  }, [showToast]);

  const signOutUser = useCallback(async () => {
    const { fb } = await loadFirebaseRuntime();
    await fb.logout();
    setUser(null);
    setHasGoogleToken(false);
    setGoogleRedirectFallback(false);
    setGoogleAuthError(null);
    setTokenExpiredNotice(false);
    setSyncStatus({
      calendar: { state: 'disconnected' },
      classroom: { state: 'disconnected' },
      gmail: { state: 'disconnected' },
    });
    showToast('Signed out of Google.');
  }, [showToast]);

  // ---------------- S3a Typed Action Dispatcher & Routed Mutations ----------------
  const persistHabitsBatch = useCallback(
    async (updatedList: DailyHabit[]) => {
      if (!user || updatedList.length === 0) return;
      const { fb, fs } = await loadFirebaseRuntime();
      if (!fb.isFirestoreAvailable) return;
      try {
        const batch = fs.writeBatch(fb.db);
        for (const h of updatedList) {
          batch.set(fs.doc(fb.db, 'users', user.uid, 'habits', h.id), {
            ...h,
            ownerId: user.uid,
            schemaVersion: SCHEMA_VERSION,
          });
        }
        await batch.commit();
      } catch (err) {
        fb.handleFirestoreError(err, fb.OperationType.WRITE, `users/${user.uid}/habits`, true);
      }
    },
    [user]
  );

  const writeDocRef = useRef(writeFirestoreDoc);
  writeDocRef.current = writeFirestoreDoc;
  const deleteDocRef = useRef(deleteFirestoreDoc);
  deleteDocRef.current = deleteFirestoreDoc;
  const persistHabitsBatchRef = useRef(persistHabitsBatch);
  persistHabitsBatchRef.current = persistHabitsBatch;

  const actionDispatcherPromiseRef = useRef<Promise<ReturnType<typeof import('../actions/registry')['createActionDispatcher']>> | null>(null);
  const getActionDispatcher = useCallback(() => {
    if (!actionDispatcherPromiseRef.current) {
      actionDispatcherPromiseRef.current = import('../actions/registry').then(({ createActionDispatcher }) =>
        createActionDispatcher(
          {
            getState: () => stateRef.current,
            applyPatch: applyStatePatch,
            persistDoc: (col, id, data) => writeDocRef.current(col, id, data),
            deleteDoc: (col, id) => deleteDocRef.current(col, id),
            persistHabitsBatch: (list) => persistHabitsBatchRef.current(list),
          },
          undoStackRef.current,
          () => setUndoStack(undoStackRef.current.listSummaries())
        )
      );
    }
    return actionDispatcherPromiseRef.current;
  }, [applyStatePatch]);

  const dispatchAction = useCallback(
    async <K extends ActionName>(name: K, input: ActionInputMap[K]) => {
      const dispatcher = await getActionDispatcher();
      return dispatcher.dispatch(name, input);
    },
    [getActionDispatcher]
  );

  const undoLastAction = useCallback(async () => {
    const dispatcher = await getActionDispatcher();
    return dispatcher.undoLast();
  }, [getActionDispatcher]);

  const undoActionById = useCallback(
    async (undoEntryId: string) => {
      const dispatcher = await getActionDispatcher();
      return dispatcher.undoById(undoEntryId);
    },
    [getActionDispatcher]
  );

  const getStateSnapshot = useCallback((): CadenceStateSnapshot => stateRef.current, []);

  const setActiveTabDirect = useCallback((tab: HubTab, subtab?: string) => {
    setActiveTab(tab);
    setSubtabHint(subtab);
    stateRef.current = { ...stateRef.current, activeTab: tab, subtabHint: subtab };
    try {
      localStorage.setItem('cadence_last_nav_v1', JSON.stringify({ tab, subtab }));
    } catch {}
  }, []);

  const clearRestTimer = useCallback(() => {
    setActiveRestTimer(null);
    stateRef.current = { ...stateRef.current, activeRestTimer: null };
  }, []);

  const clearFocusTimer = useCallback(() => {
    setActiveFocusTimer(null);
    stateRef.current = { ...stateRef.current, activeFocusTimer: null };
  }, []);

  const recordCommandHistory = useCallback(
    (entry: CommandHistoryEntry) => {
      setCommandHistory((prev) => {
        const next = [entry, ...prev.filter((e) => e.id !== entry.id)].slice(0, 50);
        stateRef.current = { ...stateRef.current, commandHistory: next };
        void writeDocRef.current('settings', 'commandHistory', {
          entries: next,
          updatedAtUtc: new Date().toISOString(),
        });
        return next;
      });
    },
    []
  );

  const markCommandHistoryUndone = useCallback((entryId: string) => {
    setCommandHistory((prev) => {
      const next = prev.map((e) => (e.id === entryId ? { ...e, undone: true } : e));
      stateRef.current = { ...stateRef.current, commandHistory: next };
      void writeDocRef.current('settings', 'commandHistory', {
        entries: next,
        updatedAtUtc: new Date().toISOString(),
      });
      return next;
    });
  }, []);

  const updateProfile = useCallback(
    async (patch: Partial<UserProfile>) => {
      await dispatchAction('profile.update', { patch });
    },
    [dispatchAction]
  );
  updateProfileRef.current = updateProfile;

  const saveClassroomSelection = useCallback(
    async (selectedIds: string[], excludedIds: string[], confirmed = true) => {
      const cleanSelected = Array.from(new Set(selectedIds.map((x) => x.trim()).filter(Boolean)));
      const cleanExcluded = Array.from(new Set(excludedIds.map((x) => x.trim()).filter(Boolean))).filter(
        (id) => !cleanSelected.includes(id)
      );
      // Bug E: tombstone excluded classes permanently so they never resurface
      // as "new classes found" on re-sync.
      const existingPermanent = profile.permanentExcludedClassroomCourseIds ?? [];
      const nextPermanent = Array.from(
        new Set([...existingPermanent, ...cleanExcluded])
      );
      await updateProfile({
        selectedClassroomCourseIds: cleanSelected,
        excludedClassroomCourseIds: cleanExcluded,
        hiddenClassroomCourseIds: cleanExcluded,
        permanentExcludedClassroomCourseIds: nextPermanent,
        classroomSelectionConfirmed: confirmed,
        classroomSelectionSource: 'user',
        classroomSelectionUpdatedAtUtc: new Date().toISOString(),
      });
      if (getLoadedAccessToken()) {
        void runWorkspaceSync({ forceRefresh: true, selectedIdsOverride: cleanSelected });
      }
    },
    [runWorkspaceSync, updateProfile, profile]
  );

  const removeExcludedClassroomData = useCallback(
    async (excludedIds: string[]): Promise<number> => {
      const excludedSet = new Set(excludedIds.map((x) => x.trim()).filter(Boolean));
      if (excludedSet.size === 0) return 0;
      let removedCount = 0;
      const toDeleteTaskIds: string[] = [];
      setTasks((prev) =>
        prev.filter((t) => {
          const isClassroom = t.source === 'classroom' || Boolean(t.externalId?.startsWith('classroom_'));
          const cid = isClassroom ? extractTaskClassroomCourseId(t) : null;
          if (cid && excludedSet.has(cid)) {
            removedCount += 1;
            toDeleteTaskIds.push(t.id);
            return false;
          }
          return true;
        })
      );
      setClassroomAnnouncements((prev) =>
        prev.filter((ann) => {
          if (excludedSet.has(ann.courseId)) {
            removedCount += 1;
            return false;
          }
          return true;
        })
      );
      for (const tid of toDeleteTaskIds) {
        void deleteFirestoreDoc('tasks', tid);
      }
      return removedCount;
    },
    [deleteFirestoreDoc]
  );

  const updateHiddenClassroomCourses = useCallback(
    async (hiddenIds: string[]) => {
      const cleanHidden = Array.from(new Set(hiddenIds.map((x) => x.trim()).filter(Boolean)));
      const hiddenSet = new Set(cleanHidden);
      const selectedIds = classroomCourses.filter((c) => !hiddenSet.has(c.id)).map((c) => c.id);
      await saveClassroomSelection(selectedIds, cleanHidden, true);
    },
    [classroomCourses, saveClassroomSelection]
  );

  const updateAcademicTerm = useCallback(
    async (patch: Partial<AcademicTerm>) => {
      await dispatchAction('academicTerm.update', { patch });
    },
    [dispatchAction]
  );

  const saveCourse = useCallback(
    async (course: Course) => {
      await dispatchAction('course.save', { course });
    },
    [dispatchAction]
  );

  const deleteCourse = useCallback(
    async (courseId: string) => {
      await dispatchAction('course.delete', { courseId });
    },
    [dispatchAction]
  );

  const setAttendanceStatus = useCallback(
    async (courseId: string, blockId: string, dateLocal: string, status: AttendanceStatus | null) => {
      await dispatchAction('attendance.setStatus', { courseId, blockId, dateLocal, status });
    },
    [dispatchAction]
  );

  const consumeStreakFreeze = useCallback(
    async (dateLocal: string) => {
      const next = Array.from(new Set([...(profile.streakFreezeDates ?? []), dateLocal]));
      await updateProfile({ streakFreezeDates: next });
    },
    [dispatchAction, updateProfile, profile.streakFreezeDates]
  );

  const saveTask = useCallback(
    async (task: TaskItem) => {
      await dispatchAction('task.save', { task });
    },
    [dispatchAction]
  );

  const deleteTask = useCallback(
    async (taskId: string) => {
      await dispatchAction('task.delete', { taskId });
    },
    [dispatchAction]
  );

  const markTaskOpened = useCallback(
    async (taskId: string) => {
      await dispatchAction('task.markOpened', { taskId });
    },
    [dispatchAction]
  );

  const saveAcademicEvent = useCallback(
    async (event: AcademicEvent) => {
      await dispatchAction('academicEvent.save', { event });
    },
    [dispatchAction]
  );

  const deleteAcademicEvent = useCallback(
    async (eventId: string) => {
      await dispatchAction('academicEvent.delete', { eventId });
    },
    [dispatchAction]
  );

  const saveDayOrderOverride = useCallback(
    async (override: DayOrderOverride) => {
      await dispatchAction('dayOrderOverride.save', { override });
    },
    [dispatchAction]
  );

  const deleteDayOrderOverride = useCallback(
    async (dateLocal: string) => {
      await dispatchAction('dayOrderOverride.delete', { dateLocal });
    },
    [dispatchAction]
  );

  const saveWorkoutLog = useCallback(
    async (log: WorkoutLog) => {
      await dispatchAction('workoutLog.save', { log });
    },
    [dispatchAction]
  );

  const deleteWorkoutLog = useCallback(
    async (logId: string) => {
      await dispatchAction('workoutLog.delete', { logId });
    },
    [dispatchAction]
  );

  const saveMessSchedule = useCallback(
    async (mess: MessSchedule) => {
      await dispatchAction('messSchedule.save', { mess });
    },
    [dispatchAction]
  );

  const saveGymDay = useCallback(
    async (day: GymDay) => {
      await dispatchAction('gymDay.save', { day });
    },
    [dispatchAction]
  );

  const saveSupplements = useCallback(
    async (supplements: Supplement[]) => {
      await dispatchAction('supplements.save', { supplements });
    },
    [dispatchAction]
  );

  const savePayment = useCallback(
    async (payment: PaymentItem) => {
      await dispatchAction('payment.save', { payment });
    },
    [dispatchAction]
  );

  const deletePayment = useCallback(
    async (paymentId: string) => {
      await dispatchAction('payment.delete', { paymentId });
    },
    [dispatchAction]
  );

  // W6: Bank/UPI Email Review Queue (never auto-posted; deduplicated against manual entries)
  const addPaymentReviewItem = useCallback(
    (item: PaymentReviewItem) => {
      void dispatchAction('paymentReview.add', { item });
    },
    [dispatchAction]
  );

  const approvePaymentReviewItem = useCallback(
    async (id: string) => {
      const target = stateRef.current.paymentReviewQueue.find((q) => q.id === id);
      if (!target) return;
      const res = await dispatchAction('paymentReview.approve', { id });
      if (res.ok) {
        showToast(`Posted ₹${target.amount} (${target.merchant}) to Everyday Spend.`);
      }
    },
    [dispatchAction, showToast]
  );

  const dismissPaymentReviewItem = useCallback(
    (id: string) => {
      void dispatchAction('paymentReview.dismiss', { id });
    },
    [dispatchAction]
  );

  // S5b: Accept / Dismiss detected bank-alert transaction with optional edits, merchant memory & Undo
  const acceptTransaction = useCallback(
    async (
      id: string,
      edits?: {
        amount?: number;
        merchant?: string;
        category?: string;
        paymentMethod?: PaymentItem['paymentMethod'];
      }
    ) => {
      const target = stateRef.current.paymentReviewQueue.find((q) => q.id === id);
      const res = await dispatchAction('acceptTransaction', { id, edits });
      if (res.ok) {
        const merchant = edits?.merchant || target?.merchant || 'Transaction';
        const amount = edits?.amount ?? target?.amount ?? 0;
        showToast(`Recorded ₹${amount} at ${merchant}`, { undoEntryId: res.undoEntryId });
      }
    },
    [dispatchAction, showToast]
  );

  const dismissTransaction = useCallback(
    async (id: string) => {
      const res = await dispatchAction('dismissTransaction', { id });
      if (res.ok) {
        showToast('Dismissed detected bank transaction', { undoEntryId: res.undoEntryId });
      }
    },
    [dispatchAction, showToast]
  );

  const queueParsedBankAlert = useCallback(
    async (params: {
      emailId: string;
      from: string;
      subject: string;
      snippet: string;
      timestampUtc: string;
      amount: number;
      merchant: string;
      category: string;
      paymentMethod: PaymentItem['paymentMethod'];
      direction: 'debit' | 'credit';
      parsedBy: 'regex' | 'ai';
      confidence: 'high' | 'low';
    }): Promise<boolean> => {
      const [payMod, mailMod] = await Promise.all([
        import('../lib/payments'),
        import('../lib/emailDigest'),
      ]);
      const snap = stateRef.current;
      const dup = payMod.findDuplicatePayment({
        emailId: params.emailId,
        amount: params.amount,
        merchant: params.merchant,
        timestampUtc: params.timestampUtc,
        payments: snap.payments,
        paymentReviewQueue: snap.paymentReviewQueue,
        processedPaymentEmailIds: snap.processedPaymentEmailIds ?? [],
        timeZone: snap.profile.timeZone,
      });
      if (dup.hardSkip) return false;

      const reviewItem: PaymentReviewItem = {
        id: `payrev_${params.emailId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28)}_${Date.now().toString(36)}`,
        emailId: params.emailId,
        amount: params.amount,
        merchant: params.merchant,
        category: params.category,
        paymentMethod: params.paymentMethod,
        timestampUtc: params.timestampUtc,
        snippet: mailMod.sanitizePlainText(params.snippet || params.subject, 220),
        from: mailMod.sanitizePlainText(params.from, 140),
        direction: params.direction,
        parsedBy: params.parsedBy,
        confidence: params.confidence,
        ...(dup.duplicateOfId ? { possibleDuplicateOfId: dup.duplicateOfId } : {}),
      };
      void dispatchAction('paymentReview.add', { item: reviewItem });
      return true;
    },
    [dispatchAction]
  );

  const scanBankAlertEmails = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      const token = getLoadedAccessToken();
      if (!token) {
        return {
          scanned: 0,
          queued: 0,
          regexParsed: 0,
          aiParsed: 0,
          error: 'Sign in with Google to scan read-only bank alert emails, or paste an alert below.',
        };
      }
      setIsScanningBankAlerts(true);
      const [gws, payMod] = await Promise.all([
        import('./googleWorkspace'),
        import('../lib/payments'),
      ]);
      try {
        const snap = stateRef.current;
        const bankSenders =
          snap.profile.bankSenderWhitelist && snap.profile.bankSenderWhitelist.length > 0
            ? snap.profile.bankSenderWhitelist
            : payMod.DEFAULT_BANK_SENDER_WHITELIST;
        const headersResult = await gws.fetchGmailDigestHeaders(token, {
          whitelist: bankSenders,
          daysWindow: snap.profile.emailDigestDays ?? 14,
          includeBankAlerts: true,
          bankSenders,
          existingDigest: snap.emailDigest,
          forceRefresh: opts?.forceRefresh,
          maxResults: 25,
        });
        setGmailAccessError(null);

        const processedSet = new Set(snap.processedPaymentEmailIds ?? []);
        const candidates = headersResult.items.filter(
          (item) =>
            !processedSet.has(item.id) &&
            payMod.isConfiguredBankAlertSender(item.from, item.subject, bankSenders)
        );

        let queued = 0;
        let regexParsed = 0;
        let aiParsed = 0;

        for (const msg of candidates.slice(0, 15)) {
          // Fetch body ephemerally; never persisted
          let bodyText = msg.snippet;
          try {
            const plain = await gws.fetchSingleEmailPlainBody(token, msg.id);
            if (plain) bodyText = plain;
          } catch {
            // Fall back to snippet if body fetch fails
          }

          // 1. Local deterministic regex parser FIRST (zero AI cost)
          const parsedLocal = payMod.parseBankAlertEmail({
            from: msg.from,
            subject: msg.subject,
            bodyText,
            merchantCategoryMemory: stateRef.current.profile.merchantCategoryMemory,
          });
          if (parsedLocal) {
            regexParsed += 1;
            if (
              await queueParsedBankAlert({
                emailId: msg.id,
                from: msg.from,
                subject: msg.subject,
                snippet: msg.snippet || msg.subject,
                timestampUtc: msg.dateUtc,
                amount: parsedLocal.amount,
                merchant: parsedLocal.merchant,
                category: parsedLocal.category,
                paymentMethod: parsedLocal.paymentMethod,
                direction: parsedLocal.direction,
                parsedBy: 'regex',
                confidence: parsedLocal.confidence,
              })
            ) {
              queued += 1;
            }
            continue;
          }

          // 2. AI fallback ONLY when regex did not match
          try {
            const authHeaders = await getServerAuthHeaders();
            const res = await fetch('/api/ai/email-extract', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...authHeaders },
              body: JSON.stringify({
                mode: 'payment',
                from: msg.from,
                subject: msg.subject,
                bodyText: bodyText.slice(0, 1800),
              }),
            });
            if (res.ok) {
              const raw = await res.json();
              const parsedAi = payMod.BankAlertAiResponseSchema.safeParse({
                isTransaction: Boolean(raw?.amount && Number(raw.amount) > 0),
                amount: typeof raw?.amount === 'number' ? raw.amount : Number(raw?.amount || 0) || null,
                merchant: raw?.merchant ?? null,
                category: raw?.category ?? null,
                paymentMethod: raw?.paymentMethod ?? 'UPI',
                direction: raw?.direction === 'credit' ? 'credit' : 'debit',
                confidence: raw?.confidence === 'high' ? 'high' : 'low',
              });
              if (parsedAi.success && parsedAi.data.isTransaction && parsedAi.data.amount) {
                aiParsed += 1;
                const merchant = parsedAi.data.merchant || 'Merchant';
                const cat =
                  parsedAi.data.category ||
                  payMod.lookupMerchantCategory(
                    merchant,
                    stateRef.current.profile.merchantCategoryMemory,
                    parsedAi.data.direction
                  );
                if (
                  await queueParsedBankAlert({
                    emailId: msg.id,
                    from: msg.from,
                    subject: msg.subject,
                    snippet: msg.snippet || msg.subject,
                    timestampUtc: msg.dateUtc,
                    amount: parsedAi.data.amount,
                    merchant,
                    category: cat,
                    paymentMethod: parsedAi.data.paymentMethod ?? 'UPI',
                    direction: parsedAi.data.direction,
                    parsedBy: 'ai',
                    confidence: parsedAi.data.confidence,
                  })
                ) {
                  queued += 1;
                }
              }
            }
          } catch {
            // AI fallback failed cleanly; skip without crashing
          }
        }

        if (queued > 0) {
          showToast(
            `Found ${queued} transaction${queued === 1 ? '' : 's'} to review (${regexParsed} local regex${aiParsed > 0 ? `, ${aiParsed} AI` : ''}).`
          );
        } else {
          showToast(`Scanned ${candidates.length} bank alert email${candidates.length === 1 ? '' : 's'} — nothing new to review.`);
        }
        return { scanned: candidates.length, queued, regexParsed, aiParsed };
      } catch (err) {
        if (err instanceof gws.WorkspaceAuthError) {
          setGmailAccessError({ reason: err.reason, message: err.message });
          return { scanned: 0, queued: 0, regexParsed: 0, aiParsed: 0, error: err.message };
        }
        const msg = err instanceof Error ? err.message : 'Bank alert scan failed.';
        return { scanned: 0, queued: 0, regexParsed: 0, aiParsed: 0, error: msg };
      } finally {
        setIsScanningBankAlerts(false);
      }
    },
    [getServerAuthHeaders, queueParsedBankAlert, showToast]
  );

  const parsePastedBankAlertText = useCallback(
    async (text: string, from = 'Pasted Bank Alert') => {
      const [payMod, mailMod] = await Promise.all([
        import('../lib/payments'),
        import('../lib/emailDigest'),
      ]);
      const clean = mailMod.sanitizePlainText(text, 2000);
      if (clean.length < 8) {
        return { ok: false, queued: 0, error: 'Paste a bank or UPI alert message first.' };
      }
      const pasteId = `paste_bank_${Date.now().toString(36)}`;
      const nowIso = new Date().toISOString();
      const parsedLocal = payMod.parseBankAlertEmail({
        from,
        subject: 'Bank Alert',
        bodyText: clean,
        merchantCategoryMemory: stateRef.current.profile.merchantCategoryMemory,
      });
      if (parsedLocal) {
        const added = await queueParsedBankAlert({
          emailId: pasteId,
          from,
          subject: 'Pasted Bank Alert',
          snippet: clean.slice(0, 180),
          timestampUtc: nowIso,
          amount: parsedLocal.amount,
          merchant: parsedLocal.merchant,
          category: parsedLocal.category,
          paymentMethod: parsedLocal.paymentMethod,
          direction: parsedLocal.direction,
          parsedBy: 'regex',
          confidence: parsedLocal.confidence,
        });
        if (added) {
          showToast(`Parsed ₹${parsedLocal.amount} (${parsedLocal.merchant}) locally — review below.`);
        }
        return { ok: true, queued: added ? 1 : 0, parsedBy: 'regex' as const };
      }

      try {
        const authHeaders = await getServerAuthHeaders();
        const res = await fetch('/api/ai/email-extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            mode: 'payment',
            from,
            subject: 'Pasted Bank Alert',
            bodyText: clean,
          }),
        });
        if (!res.ok) {
          return {
            ok: false,
            queued: 0,
            error: 'Could not match a standard Indian bank format locally and AI fallback is unavailable.',
          };
        }
        const raw = await res.json();
        const parsedAi = payMod.BankAlertAiResponseSchema.safeParse({
          isTransaction: Boolean(raw?.amount && Number(raw.amount) > 0),
          amount: typeof raw?.amount === 'number' ? raw.amount : Number(raw?.amount || 0) || null,
          merchant: raw?.merchant ?? null,
          category: raw?.category ?? null,
          paymentMethod: raw?.paymentMethod ?? 'UPI',
          direction: raw?.direction === 'credit' ? 'credit' : 'debit',
          confidence: raw?.confidence === 'high' ? 'high' : 'low',
        });
        if (!parsedAi.success || !parsedAi.data.isTransaction || !parsedAi.data.amount) {
          return { ok: false, queued: 0, error: 'No transaction amount detected in that text.' };
        }
        const merchant = parsedAi.data.merchant || 'Merchant';
        const added = await queueParsedBankAlert({
          emailId: pasteId,
          from,
          subject: 'Pasted Bank Alert',
          snippet: clean.slice(0, 180),
          timestampUtc: nowIso,
          amount: parsedAi.data.amount,
          merchant,
          category:
            parsedAi.data.category ||
            payMod.lookupMerchantCategory(
              merchant,
              stateRef.current.profile.merchantCategoryMemory,
              parsedAi.data.direction
            ),
          paymentMethod: parsedAi.data.paymentMethod ?? 'UPI',
          direction: parsedAi.data.direction,
          parsedBy: 'ai',
          confidence: parsedAi.data.confidence,
        });
        if (added) {
          showToast(`Extracted ₹${parsedAi.data.amount} (${merchant}) via AI — review below.`);
        }
        return { ok: true, queued: added ? 1 : 0, parsedBy: 'ai' as const };
      } catch {
        return { ok: false, queued: 0, error: 'Could not parse bank alert text.' };
      }
    },
    [getServerAuthHeaders, queueParsedBankAlert, showToast]
  );

  const saveRecurringDue = useCallback(
    async (due: RecurringDue) => {
      await dispatchAction('recurringDue.save', { due });
    },
    [dispatchAction]
  );

  const markRecurringDuePaid = useCallback(
    async (dueId: string) => {
      const existing = stateRef.current.recurringDues.find((d) => d.id === dueId);
      if (!existing) return;
      const nowIso = new Date().toISOString();
      const { computeNextDueDateLocal } = await import('../lib/payments');
      const nextDueDate = computeNextDueDateLocal(
        existing.dueDateLocal,
        existing.frequency ?? 'monthly',
        existing.frequencyDays
      );
      const res = await dispatchAction('recurringDue.save', {
        due: {
          ...existing,
          dueDateLocal: nextDueDate,
          paid: false,
          lastPaidAtUtc: nowIso,
        },
      });
      if (res.ok) {
        showToast(`Marked "${existing.title}" paid · Next due ${nextDueDate}`, {
          undoEntryId: res.undoEntryId,
        });
      }
    },
    [dispatchAction, showToast]
  );

  const deleteRecurringDue = useCallback(
    async (dueId: string) => {
      await dispatchAction('recurringDue.delete', { dueId });
    },
    [dispatchAction]
  );

  const saveDailyMetric = useCallback(
    async (patch: Partial<DailyMetric> & { dateLocal: string; source: DailyMetric['source'] }) => {
      await dispatchAction('dailyMetric.save', { patch });
    },
    [dispatchAction]
  );

  const saveHabit = useCallback(
    async (habit: DailyHabit) => {
      await dispatchAction('habit.save', { habit });
    },
    [dispatchAction]
  );

  const toggleHabitCompletion = useCallback(
    async (habitId: string, dateLocal: string) => {
      await dispatchAction('habit.toggle', { habitId, dateLocal });
    },
    [dispatchAction]
  );

  const setAllHabitsForDate = useCallback(
    async (dateLocal: string, completed: boolean) => {
      await dispatchAction('habit.setAllForDate', { dateLocal, completed });
    },
    [dispatchAction]
  );

  const deleteHabit = useCallback(
    async (habitId: string) => {
      await dispatchAction('habit.delete', { habitId });
    },
    [dispatchAction]
  );

  const markEmailOpened = useCallback(
    (emailId: string) => {
      void dispatchAction('email.markOpened', { emailId });
    },
    [dispatchAction]
  );

  // S5a: Read-only Gmail digest pull (headers first, 15-min TTL, newsletter filter, <=10 batched AI call, discard bodies)
  const pullGmailDigest = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      const token = getLoadedAccessToken();
      if (!token) {
        if (user) {
          setGmailAccessError({
            reason: 'token_expired',
            message:
              'Your Google session expired. Tap Reconnect Google to refresh read-only Gmail access, or use Paste Email Text below.',
          });
        }
        return {
          fetchedHeaders: 0,
          skippedNewsletters: 0,
          queuedItems: 0,
          error: 'Sign in with Google to refresh your read-only Gmail digest, or paste email text below.',
        };
      }

      setIsPullingEmails(true);
      setSyncStatus((s) => ({ ...s, gmail: { state: 'syncing' } }));
      const [gws, mailMod] = await Promise.all([
        import('./googleWorkspace'),
        import('../lib/emailDigest'),
      ]);
      try {
        const snap = stateRef.current;
        const whitelistInfo = ensureDefaultCollegeWhitelist(
          snap.profile.collegeSenderWhitelist,
          snap.profile.whitelistSeedVersion
        );
        const headersRes = await gws.fetchGmailDigestHeaders(token, {
          whitelist: whitelistInfo.whitelist,
          courses: snap.courses,
          daysWindow: snap.profile.emailDigestDays ?? 30,
          includeBankAlerts: false,
          includeUpdates: snap.profile.emailIncludeUpdates ?? true,
          includePromotions: snap.profile.emailIncludePromotions ?? false,
          includeSocial: snap.profile.emailIncludeSocial ?? false,
          includeSent: snap.profile.emailIncludeSent ?? false,
          existingDigest: snap.emailDigest,
          forceRefresh: opts?.forceRefresh,
          maxResults: 250,
        });

        const nowSyncIso = new Date().toISOString();
        setGmailAccessError(null);
        setEmailDigest(headersRes.items);
        setGmailSyncStats((prev) => ({
          resultSizeEstimate: headersRes.resultSizeEstimate,
          fetchedMessageCount: headersRes.fetchedMessageCount,
          skippedNewsletters: headersRes.skippedNewsletters,
          skippedNonWhitelisted: headersRes.skippedNonWhitelisted,
          lastSyncedAtUtc: headersRes.fromCache ? prev?.lastSyncedAtUtc ?? nowSyncIso : nowSyncIso,
          fromCache: headersRes.fromCache,
        }));
        setSyncStatus((s) => ({
          ...s,
          gmail: {
            state: 'ok',
            authState: headersRes.fromCache ? 'cached' : 'connected',
            lastSyncedAtUtc: headersRes.fromCache ? s.gmail.lastSyncedAtUtc ?? nowSyncIso : nowSyncIso,
            cachedAtUtc: headersRes.fromCache ? nowSyncIso : undefined,
          },
        }));

        const processedSet = new Set(snap.processedEmailIds ?? []);
        // Bug F: one-time compaction - dedupe existing queue by (sender+subject+date)
        // signature, keep newest, mark rest dismissed.
        const dedupedQueue = dedupeEmailQueue(snap.emailReviewQueue ?? []);
        if (dedupedQueue.length !== (snap.emailReviewQueue ?? []).length) {
          setEmailReviewQueue(dedupedQueue);
        }
        const queuedMsgSet = new Set(dedupedQueue.map((q) => q.messageId));
        const toAnalyze = headersRes.items.filter(
          (item) =>
            item.senderCategory !== 'Bank/UPI' &&
            !processedSet.has(item.id) &&
            !queuedMsgSet.has(item.id)
        );

        let queuedItems = 0;
        const newlyProcessedIds: string[] = [];
        const newReviewItems: EmailReviewItem[] = [];

        if (toAnalyze.length > 0) {
          const authHeaders = await getServerAuthHeaders();
          const batches = mailMod.chunkEmailsForBatch(toAnalyze, 10);
          for (const batch of batches) {
            // Fetch plain-text bodies ONLY for whitelisted unprocessed messages; discard immediately after AI call
            const payloadEmails = await Promise.all(
              batch.map(async (msg) => {
                let bodyText = msg.snippet;
                try {
                  const plain = await gws.fetchSingleEmailPlainBody(token, msg.id);
                  if (plain) bodyText = plain;
                } catch {
                  // Fall back to Gmail snippet
                }
                return {
                  messageId: msg.id,
                  from: msg.from,
                  subject: msg.subject,
                  dateUtc: msg.dateUtc,
                  receivedAtUtc: msg.dateUtc,
                  bodyText: mailMod.sanitizePlainText(bodyText, 2400),
                };
              })
            );

            const res = await fetch('/api/ai/email-digest-batch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...authHeaders },
              body: JSON.stringify({
                timeZone: snap.profile.timeZone,
                courses: snap.courses.map((c) => ({
                  id: c.id,
                  code: c.code,
                  name: c.name,
                  professorEmail: c.professorEmail,
                })),
                emails: payloadEmails,
              }),
            });

            if (res.ok) {
              const rawJson = await res.json();
              const parsed = mailMod.EmailDigestBatchResponseSchema.safeParse(rawJson);
              if (parsed.success) {
                const headerById = new Map(batch.map((m) => [m.id, m]));
                for (const extracted of parsed.data.items) {
                  if (!extracted.actionable) continue;
                  const hdr = headerById.get(extracted.messageId);
                  if (!hdr) continue;
                  const reviewItem = mailMod.buildEmailReviewItemFromExtraction({
                    extracted,
                    from: hdr.from,
                    subject: hdr.subject,
                    receivedAtUtc: hdr.dateUtc,
                    courses: snap.courses,
                    tasks: snap.tasks,
                    academicEvents: snap.academicEvents,
                    emailReviewQueue: [...(snap.emailReviewQueue ?? []), ...newReviewItems],
                    processedEmailIds: snap.processedEmailIds ?? [],
                  });
                  if (!reviewItem.duplicateOf) {
                    newReviewItems.push(reviewItem);
                    queuedItems += 1;
                  }
                }
                for (const m of batch) {
                  newlyProcessedIds.push(m.id);
                }
              }
            }
          }
        }

        if (newReviewItems.length > 0 || newlyProcessedIds.length > 0) {
          const nextQueue = [...newReviewItems, ...(stateRef.current.emailReviewQueue ?? [])];
          const nextProcessed = Array.from(
            new Set([...(stateRef.current.processedEmailIds ?? []), ...newlyProcessedIds])
          ).slice(-300);
          applyStatePatch({
            emailReviewQueue: nextQueue,
            processedEmailIds: nextProcessed,
          });
        }

        return {
          fetchedHeaders: headersRes.items.length,
          skippedNewsletters: headersRes.skippedNewsletters,
          queuedItems,
          cached: headersRes.fromCache,
        };
      } catch (err) {
        if (err instanceof gws.WorkspaceAuthError) {
          setGmailAccessError({
            reason: err.reason,
            authState: err.authState,
            message: err.message,
            apiName: err.apiName,
            missingScope: err.missingScope,
          });
          if (err.reason === 'token_expired') {
            setTokenExpiredNotice(true);
            setHasGoogleToken(false);
          }
          setSyncStatus((s) => ({
            ...s,
            gmail: {
              ...s.gmail,
              state: 'error',
              authState: err.authState,
              apiName: err.apiName,
              missingScope: err.missingScope,
              errorMessage: err.message,
            },
          }));
          return { fetchedHeaders: 0, skippedNewsletters: 0, queuedItems: 0, error: err.message };
        }
        const msg = err instanceof Error ? err.message : 'Failed to refresh Gmail digest.';
        setSyncStatus((s) => ({
          ...s,
          gmail: { ...s.gmail, state: 'error', authState: 'blocked', errorMessage: msg },
        }));
        return { fetchedHeaders: 0, skippedNewsletters: 0, queuedItems: 0, error: msg };
      } finally {
        setIsPullingEmails(false);
      }
    },
    [applyStatePatch, getServerAuthHeaders, user]
  );

  // Non-blocking deferred email digest refresh on app open (respects 15-min TTL & emailAutoRefresh setting)
  useEffect(() => {
    if (!hasGoogleToken || !isOnline || profile.emailAutoRefresh === false) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const timer = window.setTimeout(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void pullGmailDigest({ forceRefresh: false });
      }
    }, 900);
    return () => window.clearTimeout(timer);
  }, [hasGoogleToken, isOnline, profile.emailAutoRefresh, pullGmailDigest]);

  // Periodic Workspace sync every 15 min while the app is open & visible —
  // keeps Classroom announcements and the Gmail digest fresh without manual
  // taps. Uses cached reads (no forceRefresh) so it stays cheap; a manual
  // Feature D: tiered, visibility-aware auto refresh.
  // - Visible/foreground: cheap Firestore-backed state (~15s) + Google-backed
  //   sync starting at 1 minute. Consecutive Google-sync errors back off
  //   adaptively (up to 15 minutes); a success resets to the foreground interval.
  // - Hidden/background: cheap polling paused; Google sync slows to ~60s.
  // - Triggers: app open and visibilitychange -> visible fire an immediate refresh.
  //   Manual "Sync now" (forceRefresh) always runs a full refresh regardless.
  const CHEAP_POLL_FOREGROUND_MS = 15 * 1000;
  const GOOGLE_SYNC_FOREGROUND_START_MS = 60 * 1000;
  const GOOGLE_SYNC_BACKGROUND_MS = 60 * 1000;
  const GOOGLE_SYNC_MAX_MS = 15 * 60 * 1000;

  const runWorkspaceSyncRef = useRef(runWorkspaceSync);
  runWorkspaceSyncRef.current = runWorkspaceSync;
  const refreshBoundedSyncDataRef = useRef(refreshBoundedSyncData);
  refreshBoundedSyncDataRef.current = refreshBoundedSyncData;
  const lastCheapPollRef = useRef(0);
  const lastGoogleSyncRef = useRef(0);
  const googleSyncIntervalRef = useRef(GOOGLE_SYNC_FOREGROUND_START_MS);
  const googleFailCountRef = useRef(0);
  const googleSyncInFlightRef = useRef(false);
  const googleErrorRef = useRef(false);
  useEffect(() => {
    googleErrorRef.current =
      syncStatus.calendar.state === 'error' ||
      syncStatus.classroom.state === 'error' ||
      syncStatus.gmail.state === 'error';
  }, [syncStatus]);

  const isDocumentHidden = () =>
    typeof document !== 'undefined' && document.hidden;

  const tick = async () => {
    if (googleSyncInFlightRef.current) return;
    if (!hasGoogleToken || !isOnline) return;
    googleSyncInFlightRef.current = true;
    try {
      const hidden = isDocumentHidden();
      const now = Date.now();
      if (!hidden) {
        // Cheap endpoints (Firestore-backed): every 15s while visible.
        if (now - lastCheapPollRef.current >= CHEAP_POLL_FOREGROUND_MS) {
          lastCheapPollRef.current = now;
          void refreshBoundedSyncDataRef.current();
        }
        // Google-backed sync at the adaptive foreground interval.
        if (now - lastGoogleSyncRef.current >= googleSyncIntervalRef.current) {
          lastGoogleSyncRef.current = now;
          await runWorkspaceSyncRef.current();
        }
      } else {
        // Background: slow Google sync to ~60s; skip cheap polling.
        if (now - lastGoogleSyncRef.current >= GOOGLE_SYNC_BACKGROUND_MS) {
          lastGoogleSyncRef.current = now;
          void runWorkspaceSyncRef.current();
        }
      }
    } finally {
      // Adaptive backoff: consecutive Google-sync errors lengthen the interval;
      // a success works it back down to the foreground interval.
      if (googleErrorRef.current) {
        googleFailCountRef.current += 1;
        googleSyncIntervalRef.current = Math.min(
          nextBackoffMs(googleFailCountRef.current),
          GOOGLE_SYNC_MAX_MS
        );
      } else if (googleFailCountRef.current > 0) {
        googleFailCountRef.current = Math.max(0, googleFailCountRef.current - 1);
        googleSyncIntervalRef.current = GOOGLE_SYNC_FOREGROUND_START_MS;
      }
      googleSyncInFlightRef.current = false;
    }
  };

  const onVisible = () => void tick();
  useEffect(() => {
    if (!hasGoogleToken || !isOnline) return;
    void tick();
    const id = window.setInterval(() => void tick(), 5000);
    const onVisibilityChange = () => {
      if (!isDocumentHidden()) void tick();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [hasGoogleToken, isOnline]);


  const extractPastedEmailText = useCallback(
    async (input: { from?: string; subject?: string; bodyText: string }) => {
      const mailMod = await import('../lib/emailDigest');
      const cleanBody = mailMod.sanitizePlainText(input.bodyText, 2400);
      if (cleanBody.length < 10) {
        return { ok: false, queued: 0, error: 'Paste at least a sentence of the email first.' };
      }
      const pasteId = `paste_${Date.now().toString(36)}`;
      const nowIso = new Date().toISOString();
      const from = mailMod.sanitizePlainText(input.from || 'Pasted College Email', 160);
      const subject = mailMod.sanitizePlainText(input.subject || 'Pasted Email', 200);
      const snap = stateRef.current;

      try {
        const authHeaders = await getServerAuthHeaders();
        const res = await fetch('/api/ai/email-digest-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            timeZone: snap.profile.timeZone,
            courses: snap.courses.map((c) => ({
              id: c.id,
              code: c.code,
              name: c.name,
              professorEmail: c.professorEmail,
            })),
            emails: [
              {
                messageId: pasteId,
                from,
                subject,
                receivedAtUtc: nowIso,
                bodyText: cleanBody,
              },
            ],
          }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          return {
            ok: false,
            queued: 0,
            error:
              typeof errBody?.error === 'string'
                ? errBody.error
                : 'Email extraction failed (check server AI configuration).',
          };
        }
        const rawJson = await res.json();
        const parsed = mailMod.EmailDigestBatchResponseSchema.safeParse(rawJson);
        if (!parsed.success) {
          return { ok: false, queued: 0, error: 'AI returned an invalid extraction payload.' };
        }
        const newItems: EmailReviewItem[] = [];
        for (const extracted of parsed.data.items) {
          if (!extracted.actionable) continue;
          const reviewItem = mailMod.buildEmailReviewItemFromExtraction({
            extracted,
            from,
            subject,
            receivedAtUtc: nowIso,
            courses: snap.courses,
            tasks: snap.tasks,
            academicEvents: snap.academicEvents,
            emailReviewQueue: [...(snap.emailReviewQueue ?? []), ...newItems],
            processedEmailIds: snap.processedEmailIds ?? [],
          });
          newItems.push(reviewItem);
        }
        if (newItems.length > 0) {
          applyStatePatch({
            emailReviewQueue: [...newItems, ...(stateRef.current.emailReviewQueue ?? [])],
          });
          showToast(`Added ${newItems.length} item${newItems.length === 1 ? '' : 's'} to the Email Review Queue.`);
          return { ok: true, queued: newItems.length };
        }
        showToast('No deadlines, exams, or fees found in that email.');
        return { ok: true, queued: 0 };
      } catch (err) {
        return {
          ok: false,
          queued: 0,
          error: err instanceof Error ? err.message : 'Failed to extract pasted email.',
        };
      }
    },
    [applyStatePatch, getServerAuthHeaders, showToast]
  );

  const acceptEmailItem = useCallback(
    async (id: string, edits?: EmailReviewEdits) => {
      const target = (stateRef.current.emailReviewQueue ?? []).find((e) => e.id === id);
      const res = await dispatchAction('acceptEmailItem', { id, edits });
      if (res.ok) {
        showToast(`Added "${edits?.title || target?.title || 'email item'}" from Email Digest`, {
          undoEntryId: res.undoEntryId,
        });
      }
    },
    [dispatchAction, showToast]
  );

  const dismissEmailItem = useCallback(
    async (id: string) => {
      const res = await dispatchAction('dismissEmailItem', { id });
      if (res.ok) {
        showToast('Dismissed email digest item', { undoEntryId: res.undoEntryId });
      }
    },
    [dispatchAction, showToast]
  );

  const resetProcessedEmails = useCallback(() => {
    applyStatePatch({
      processedEmailIds: [],
      processedPaymentEmailIds: [],
    });
    showToast('Reset processed email IDs. Next refresh will re-scan your selected date range.');
  }, [applyStatePatch, showToast]);

  const linkCalendarEventToCourse = useCallback(
    (eventId: string, courseId: string) => {
      void dispatchAction('calendarEvent.linkCourse', { eventId, courseId });
      showToast('Linked Google Calendar event to class.');
    },
    [dispatchAction, showToast]
  );

  const navigateTo = useCallback(
    async (tab: HubTab, subtab?: string) => {
      await dispatchAction('navigateTo', { tab, subtab });
    },
    [dispatchAction]
  );

  const setLayer = useCallback(
    async (layer: keyof CalendarLayerPrefs, enabled: boolean) => {
      await dispatchAction('setLayer', { layer, enabled });
    },
    [dispatchAction]
  );

  const startRestTimer = useCallback(
    async (seconds: number, label?: string) => {
      await dispatchAction('startRestTimer', { seconds, label });
    },
    [dispatchAction]
  );

  const startFocusTimer = useCallback(
    async (minutes: number, label?: string) => {
      await dispatchAction('startFocusTimer', { minutes, label });
    },
    [dispatchAction]
  );

  const skipMeal = useCallback(
    async (dateLocal: string, mealType?: MealType) => {
      await dispatchAction('skipMeal', { dateLocal, mealType });
    },
    [dispatchAction]
  );

  const logWater = useCallback(
    async (input: { liters?: number; ml?: number; dateLocal?: string }) => {
      await dispatchAction('logWater', input);
    },
    [dispatchAction]
  );

  const logProtein = useCallback(
    async (grams: number, dateLocal?: string) => {
      await dispatchAction('logProtein', { grams, dateLocal });
    },
    [dispatchAction]
  );

  const startWorkout = useCallback(
    async (input?: { dayOfWeek?: number; focusTitle?: string; exercises?: WorkoutLogExercise[] }) => {
      await dispatchAction('startWorkout', input ?? {});
    },
    [dispatchAction]
  );

  const updateActiveWorkout = useCallback(
    (updater: (prev: ActiveWorkoutSession | null) => ActiveWorkoutSession | null) => {
      setActiveWorkout((prev) => updater(prev));
    },
    []
  );

  const logWorkoutSet = useCallback(
    async (input: {
      exerciseId?: string;
      exerciseName?: string;
      reps: string | number;
      weightKg: number;
      unit?: 'kg' | 'lb';
      sets?: number;
    }) => {
      await dispatchAction('logWorkoutSet', input);
    },
    [dispatchAction]
  );

  const finishWorkout = useCallback(
    async (input?: {
      durationMinutes?: number;
      notes?: string;
      dateLocal?: string;
      exercises?: WorkoutLogExercise[];
      focusTitle?: string;
      dayOfWeek?: number;
    }) => {
      await dispatchAction('finishWorkout', input ?? {});
    },
    [dispatchAction]
  );

  // ---------------- Dedicated "Cadence" Calendar Alerts (Feature-Flag Gated + Routine Trust Option) ----------------
  const scheduleCadenceAlert = useCallback(
    (params: {
      targetKind: 'task' | 'exam' | 'due' | 'mess_all';
      targetId?: string;
      summary: string;
      description?: string;
      location?: string;
      startUtc: string;
      durationMinutes?: number;
      popupMinutesBefore?: number;
      recurrenceRule?: string[];
    }) => {
      if (!isGoogleCalendarWritesEnabled()) {
        showToast(
          'Google Calendar writes are currently OFF (safety flag). Enable in Life → Settings → Feature Flags when ready.'
        );
        return;
      }

      const token = getLoadedAccessToken();
      if (!token) {
        showToast('Connect Google first to create alerts on your Cadence calendar.');
        return;
      }

      // L10 guard: never write sample rows to Google Calendar
      if (params.targetKind === 'task' && params.targetId) {
        const t = tasks.find((x) => x.id === params.targetId);
        if (t?.isSample) {
          showToast(
            'Sample tasks are never written to Google Calendar. Create a real task or clear sample data first.'
          );
          return;
        }
      }

      const executeWrite = async () => {
        const gws = await import('./googleWorkspace');
        const calId = await gws.ensureCadenceCalendar(token, profile.cadenceCalendarId, profile.timeZone);
        if (calId !== profile.cadenceCalendarId) {
          await updateProfile({ cadenceCalendarId: calId });
        }

        let existingEventId: string | undefined;
        if (params.targetKind === 'task' && params.targetId) {
          existingEventId = tasks.find((x) => x.id === params.targetId)?.calendarEventId;
        } else if (params.targetKind === 'exam' && params.targetId) {
          existingEventId = academicEvents.find((x) => x.id === params.targetId)?.calendarEventId;
        } else if (params.targetKind === 'due' && params.targetId) {
          existingEventId = recurringDues.find((x) => x.id === params.targetId)?.calendarEventId;
        }

        const eventId = await gws.upsertCadenceCalendarEvent(token, calId, {
          eventId: existingEventId,
          summary: params.summary,
          description: params.description,
          location: params.location,
          startUtc: params.startUtc,
          durationMinutes: params.durationMinutes ?? 30,
          popupMinutesBefore: params.popupMinutesBefore ?? 15,
          recurrenceRule: params.recurrenceRule,
          timeZone: profile.timeZone,
        });

        if (params.targetKind === 'task' && params.targetId) {
          const t = tasks.find((x) => x.id === params.targetId);
          if (t) await saveTask({ ...t, calendarEventId: eventId });
        } else if (params.targetKind === 'exam' && params.targetId) {
          const ex = academicEvents.find((x) => x.id === params.targetId);
          if (ex) await saveAcademicEvent({ ...ex, calendarEventId: eventId });
        } else if (params.targetKind === 'due' && params.targetId) {
          const d = recurringDues.find((x) => x.id === params.targetId);
          if (d) await saveRecurringDue({ ...d, calendarEventId: eventId });
        } else if (params.targetKind === 'mess_all') {
          await saveMessSchedule({ ...messSchedule, calendarEventId: eventId });
        }

        showToast('Saved alert to your dedicated "Cadence" Google Calendar.');
      };

      const isRoutineWrite = params.targetKind === 'task' || params.targetKind === 'mess_all';
      if (isRoutineWrite && isTrustRoutineReminderWritesEnabled()) {
        void executeWrite().catch((err) => {
          showToast(err instanceof Error ? err.message : 'Calendar alert failed.');
        });
        return;
      }

      setCalendarConfirm({
        title: `Add alert to "Cadence" Google Calendar?`,
        description: `Creates "${params.summary}" on your dedicated secondary Cadence calendar (primary calendar is never modified) with a ${params.popupMinutesBefore ?? 15}-minute native iOS popup alert.`,
        actionLabel: 'Confirm & Add Alert',
        onConfirm: executeWrite,
      });
    },
    [
      academicEvents,
      messSchedule,
      profile.cadenceCalendarId,
      profile.timeZone,
      recurringDues,
      saveAcademicEvent,
      saveMessSchedule,
      saveRecurringDue,
      saveTask,
      showToast,
      tasks,
      updateProfile,
    ]
  );

  const removeCadenceAlert = useCallback(
    (params: { targetKind: 'task' | 'exam' | 'due'; targetId: string; calendarEventId: string; summary: string }) => {
      if (!isGoogleCalendarWritesEnabled()) {
        showToast(
          'Google Calendar writes are currently OFF (safety flag). Enable in Life → Settings → Feature Flags when ready.'
        );
        return;
      }
      const token = getLoadedAccessToken();
      if (!token || !profile.cadenceCalendarId) {
        showToast('Connect Google to remove alerts from your Cadence calendar.');
        return;
      }
      setCalendarConfirm({
        title: `Remove "${params.summary}" from Cadence Calendar?`,
        description: 'Deletes this reminder event from your dedicated Cadence secondary calendar.',
        actionLabel: 'Confirm Delete Alert',
        destructive: true,
        onConfirm: async () => {
          const gws = await import('./googleWorkspace');
          await gws.deleteCadenceCalendarEvent(token, profile.cadenceCalendarId!, params.calendarEventId);
          if (params.targetKind === 'task') {
            const t = tasks.find((x) => x.id === params.targetId);
            if (t) await saveTask({ ...t, calendarEventId: undefined });
          } else if (params.targetKind === 'exam') {
            const e = academicEvents.find((x) => x.id === params.targetId);
            if (e) await saveAcademicEvent({ ...e, calendarEventId: undefined });
          } else if (params.targetKind === 'due') {
            const d = recurringDues.find((x) => x.id === params.targetId);
            if (d) await saveRecurringDue({ ...d, calendarEventId: undefined });
          }
          showToast('Removed reminder from Cadence Calendar.');
        },
      });
    },
    [academicEvents, profile.cadenceCalendarId, recurringDues, saveAcademicEvent, saveRecurringDue, saveTask, showToast, tasks]
  );

  // ---------------- S6a (X1–X6) Action Wrappers with Undo Toasts ----------------
  const saveStudyBlock = useCallback(
    async (block: StudyBlock) => {
      const res = await dispatchAction('studyBlock.save', { block });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const deleteStudyBlock = useCallback(
    async (blockId: string) => {
      const res = await dispatchAction('studyBlock.delete', { blockId });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const logFocusSession = useCallback(
    async (session: FocusSession) => {
      const res = await dispatchAction('focusSession.log', { session });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const deleteFocusSession = useCallback(
    async (sessionId: string) => {
      const res = await dispatchAction('focusSession.delete', { sessionId });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const saveExamPrepPlan = useCallback(
    async (plan: ExamPrepPlan) => {
      const res = await dispatchAction('examPrep.save', { plan });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const saveCourseGradeRecord = useCallback(
    async (record: CourseGradeRecord) => {
      const res = await dispatchAction('courseGrade.save', { record });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const savePersonalReminder = useCallback(
    async (reminder: PersonalReminder) => {
      const res = await dispatchAction('personalReminder.save', { reminder });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const completePersonalReminder = useCallback(
    async (reminderId: string, dateLocal?: string) => {
      const res = await dispatchAction('personalReminder.complete', { reminderId, dateLocal });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const snoozePersonalReminder = useCallback(
    async (reminderId: string, days?: number, untilDateLocal?: string) => {
      const res = await dispatchAction('personalReminder.snooze', { reminderId, days, untilDateLocal });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const deletePersonalReminder = useCallback(
    async (reminderId: string) => {
      const res = await dispatchAction('personalReminder.delete', { reminderId });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const updateCourseContact = useCallback(
    async (input: {
      courseId: string;
      professor?: string;
      professorEmail?: string;
      professorPhone?: string;
      emailSubjectTemplate?: string;
      officeHours?: CourseOfficeHour[];
    }) => {
      const res = await dispatchAction('course.updateContact', input);
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  // ---------------- S6b (X10, Customization Pack, X9, X8, X7) Routed Mutations ----------------
  const updateDriveBackupMeta = useCallback(
    async (meta: Partial<DriveBackupMeta>) => {
      await dispatchAction('driveBackup.recordMeta', { meta });
    },
    [dispatchAction]
  );

  const updateUiPrefs = useCallback(
    async (patch: Partial<UiPrefs>) => {
      const res = await dispatchAction('uiPrefs.update', { patch });
      if (res.ok && !('recentSearches' in patch)) {
        showToast(res.summary, { undoEntryId: res.undoEntryId });
      }
    },
    [dispatchAction, showToast]
  );

  const resetUiPrefs = useCallback(async () => {
    const res = await dispatchAction('uiPrefs.reset', {});
    if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
  }, [dispatchAction, showToast]);

  const saveSplitPerson = useCallback(
    async (person: SplitPerson) => {
      const res = await dispatchAction('billSplit.savePerson', { person });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const saveSplitExpense = useCallback(
    async (expense: SplitExpense) => {
      const res = await dispatchAction('billSplit.saveExpense', { expense });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const deleteSplitExpense = useCallback(
    async (expenseId: string) => {
      const res = await dispatchAction('billSplit.deleteExpense', { expenseId });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const recordSplitSettlement = useCallback(
    async (settlement: SplitSettlement) => {
      const res = await dispatchAction('billSplit.recordSettlement', { settlement });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const saveWhiteboardNote = useCallback(
    async (note: WhiteboardNote) => {
      const res = await dispatchAction('whiteboardNote.save', { note });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const deleteWhiteboardNote = useCallback(
    async (noteId: string) => {
      const res = await dispatchAction('whiteboardNote.delete', { noteId });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const saveLectureRecap = useCallback(
    async (recap: LectureRecap, keepAudio = false) => {
      const res = await dispatchAction('lectureRecap.save', { recap, keepAudio });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  const deleteLectureRecap = useCallback(
    async (recapId: string) => {
      const res = await dispatchAction('lectureRecap.delete', { recapId });
      if (res.ok) showToast(res.summary, { undoEntryId: res.undoEntryId });
    },
    [dispatchAction, showToast]
  );

  // ---------------- L10: Sample Data Management ----------------
  const loadSampleWeek = useCallback(async () => {
    await dispatchAction('sampleData.loadWeek', {});
    showToast('Loaded sample college week (tagged isSample — never written to Calendar).');
  }, [dispatchAction, showToast]);

  const clearSampleData = useCallback(async () => {
    await dispatchAction('sampleData.clear', {});
    showToast('Cleared all sample data.');
  }, [dispatchAction, showToast]);

  // ---------------- S5 + X10: Schema-Versioned JSON Export & Import (Excludes Secrets) ----------------
  const exportJsonBackup = useCallback(
    (opts?: { includeWhiteboardImages?: boolean }): CadenceBackupPayload => {
      const includeImgs = opts?.includeWhiteboardImages ?? driveBackupMeta.includeWhiteboardImagesInBackup ?? false;
      const { ownerId: _pO, ...cleanProfile } = profile;
      const { ownerId: _tO, ...cleanTerm } = academicTerm;
      const { ownerId: _uO, ...cleanUiPrefs } = uiPrefs;
      const safeWhiteboardNotes = includeImgs
        ? whiteboardNotes
        : whiteboardNotes.map((n) => {
            const { imageDataUrl: _omit, ...rest } = n;
            return rest;
          });
      const safeRecaps = lectureRecaps.map((r) => {
        if (r.audioKept) return r;
        const { audioDataUrl: _omitAudio, ...rest } = r;
        return rest;
      });
      return {
        schemaVersion: SCHEMA_VERSION,
        exportedAtUtc: new Date().toISOString(),
        profile: cleanProfile,
        academicTerm: cleanTerm,
        academicEvents,
        dayOrderOverrides,
        courses,
        attendanceLogs,
        tasks,
        messSchedule,
        gymDays,
        workoutLogs,
        payments,
        paymentReviewQueue,
        recurringDues,
        dailyMetrics,
        habits,
        emailReviewQueue,
        processedEmailIds,
        processedPaymentEmailIds,
        commandHistory,
        studyBlocks,
        focusSessions,
        examPrepPlans,
        courseGrades,
        personalReminders,
        uiPrefs: cleanUiPrefs,
        driveBackupMeta,
        splitPeople,
        splitExpenses,
        splitSettlements,
        whiteboardNotes: safeWhiteboardNotes,
        lectureRecaps: safeRecaps,
      };
    },
    [
      academicEvents,
      academicTerm,
      attendanceLogs,
      commandHistory,
      courseGrades,
      courses,
      dailyMetrics,
      dayOrderOverrides,
      driveBackupMeta,
      emailReviewQueue,
      examPrepPlans,
      focusSessions,
      gymDays,
      habits,
      lectureRecaps,
      messSchedule,
      paymentReviewQueue,
      payments,
      personalReminders,
      processedEmailIds,
      processedPaymentEmailIds,
      profile,
      recurringDues,
      splitExpenses,
      splitPeople,
      splitSettlements,
      studyBlocks,
      tasks,
      uiPrefs,
      whiteboardNotes,
      workoutLogs,
    ]
  );

  const importJsonBackup = useCallback(
    async (
      raw: unknown,
      strategy: DriveRestoreStrategy = 'replace'
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!raw || typeof raw !== 'object') return { ok: false, error: 'Invalid JSON file.' };
      const incoming = raw as Partial<CadenceBackupPayload>;
      if (incoming.schemaVersion !== SCHEMA_VERSION) {
        return {
          ok: false,
          error: `Unsupported backup schemaVersion (${String(incoming.schemaVersion)}). Expected ${SCHEMA_VERSION}.`,
        };
      }
      let data: Partial<CadenceBackupPayload> = incoming;
      if (strategy === 'keep_newer') {
        const { mergeBackupPayloads } = await import('../lib/driveBackup');
        const currentBackup = exportJsonBackup({ includeWhiteboardImages: true });
        data = mergeBackupPayloads(currentBackup, incoming as CadenceBackupPayload, 'keep_newer');
      }

      if (data.profile) await updateProfile({ ...data.profile, ownerId });
      if (data.academicTerm) await updateAcademicTerm({ ...data.academicTerm, ownerId });
      const nextAcademicEvents = Array.isArray(data.academicEvents) ? data.academicEvents.map((e) => ({ ...e, ownerId })) : null;
      const nextDayOrderOverrides = Array.isArray(data.dayOrderOverrides) ? data.dayOrderOverrides.map((o) => ({ ...o, ownerId })) : null;
      const nextCourses = Array.isArray(data.courses) ? data.courses.map((c) => ({ ...c, ownerId })) : null;
      const nextAttendanceLogs = Array.isArray(data.attendanceLogs) ? data.attendanceLogs.map((l) => ({ ...l, ownerId })) : null;
      const nextTasks = Array.isArray(data.tasks) ? data.tasks.map((t) => ({ ...t, ownerId })) : null;
      const nextMess = data.messSchedule ? { ...data.messSchedule, ownerId } : null;
      const nextGymDays = Array.isArray(data.gymDays) ? data.gymDays.map((g) => ({ ...g, ownerId })) : null;
      const nextWorkoutLogs = Array.isArray(data.workoutLogs) ? data.workoutLogs.map((w) => ({ ...w, ownerId })) : null;
      const nextPayments = Array.isArray(data.payments) ? data.payments.map((p) => ({ ...p, ownerId })) : null;
      const nextRecurringDues = Array.isArray(data.recurringDues) ? data.recurringDues.map((d) => ({ ...d, ownerId })) : null;
      const nextDailyMetrics = Array.isArray(data.dailyMetrics) ? data.dailyMetrics.map((m) => ({ ...m, ownerId })) : null;
      const nextHabits = Array.isArray(data.habits) ? data.habits.map((h) => ({ ...h, ownerId })) : null;
      const nextStudyBlocks = Array.isArray(data.studyBlocks) ? data.studyBlocks.map((b) => ({ ...b, ownerId })) : null;
      const nextFocusSessions = Array.isArray(data.focusSessions) ? data.focusSessions.map((s) => ({ ...s, ownerId })) : null;
      const nextExamPrepPlans = Array.isArray(data.examPrepPlans) ? data.examPrepPlans.map((p) => ({ ...p, ownerId })) : null;
      const nextCourseGrades = Array.isArray(data.courseGrades) ? data.courseGrades.map((g) => ({ ...g, ownerId })) : null;
      const nextPersonalReminders = Array.isArray(data.personalReminders) ? data.personalReminders.map((r) => ({ ...r, ownerId })) : null;
      const nextSplitPeople = Array.isArray(data.splitPeople) ? data.splitPeople.map((p) => ({ ...p, ownerId })) : null;
      const nextSplitExpenses = Array.isArray(data.splitExpenses) ? data.splitExpenses.map((e) => ({ ...e, ownerId })) : null;
      const nextSplitSettlements = Array.isArray(data.splitSettlements) ? data.splitSettlements.map((s) => ({ ...s, ownerId })) : null;
      const nextWhiteboardNotes = Array.isArray(data.whiteboardNotes) ? data.whiteboardNotes.map((w) => ({ ...w, ownerId })) : null;
      const nextLectureRecaps = Array.isArray(data.lectureRecaps) ? data.lectureRecaps.map((r) => ({ ...r, ownerId })) : null;

      if (nextAcademicEvents) setAcademicEvents(nextAcademicEvents);
      if (nextDayOrderOverrides) setDayOrderOverrides(nextDayOrderOverrides);
      if (nextCourses) setCourses(nextCourses);
      if (nextAttendanceLogs) setAttendanceLogs(nextAttendanceLogs);
      if (nextTasks) setTasks(nextTasks);
      if (nextMess) setMessSchedule(nextMess);
      if (nextGymDays) setGymDays(nextGymDays);
      if (nextWorkoutLogs) setWorkoutLogs(nextWorkoutLogs);
      if (nextPayments) setPayments(nextPayments);
      if (Array.isArray(data.paymentReviewQueue)) setPaymentReviewQueue(data.paymentReviewQueue);
      if (nextRecurringDues) setRecurringDues(nextRecurringDues);
      if (nextDailyMetrics) setDailyMetrics(nextDailyMetrics);
      if (nextHabits) setHabits(nextHabits);
      if (Array.isArray(data.emailReviewQueue)) setEmailReviewQueue(data.emailReviewQueue);
      if (Array.isArray(data.processedEmailIds)) setProcessedEmailIds(data.processedEmailIds.slice(-300));
      if (Array.isArray(data.processedPaymentEmailIds)) {
        setProcessedPaymentEmailIds(data.processedPaymentEmailIds.slice(-300));
      }
      if (Array.isArray(data.commandHistory)) setCommandHistory(data.commandHistory.slice(0, 50));
      if (nextStudyBlocks) setStudyBlocks(nextStudyBlocks);
      if (nextFocusSessions) setFocusSessions(nextFocusSessions);
      if (nextExamPrepPlans) setExamPrepPlans(nextExamPrepPlans);
      if (nextCourseGrades) setCourseGrades(nextCourseGrades);
      if (nextPersonalReminders) setPersonalReminders(nextPersonalReminders);
      if (data.uiPrefs) {
        const validatedPrefs = validateUiPrefs(data.uiPrefs, ownerId);
        setUiPrefs(validatedPrefs);
        void writeDocRef.current('settings', 'uiPrefs', validatedPrefs as unknown as Record<string, unknown>);
      }
      if (data.driveBackupMeta) {
        const nextDrive = { ...createDefaultDriveBackupMeta(), ...data.driveBackupMeta };
        setDriveBackupMeta(nextDrive);
        void writeDocRef.current('settings', 'driveBackupMeta', nextDrive as unknown as Record<string, unknown>);
      }
      if (nextMess) {
        void writeDocRef.current('settings', 'messSchedule', nextMess as unknown as Record<string, unknown>);
      }
      if (nextSplitPeople) setSplitPeople(nextSplitPeople);
      if (nextSplitExpenses) setSplitExpenses(nextSplitExpenses);
      if (nextSplitSettlements) setSplitSettlements(nextSplitSettlements);
      if (nextWhiteboardNotes) setWhiteboardNotes(nextWhiteboardNotes);
      if (nextLectureRecaps) setLectureRecaps(nextLectureRecaps);

      // S8b (DEF-02): Persist restored collections to Firestore in chunked writeBatch (<= 450 ops/batch) when signed in
      if (user) {
        try {
          const { fb, fs } = await loadFirebaseRuntime();
          if (fb.isFirestoreAvailable) {
            const toPersist: Array<{ col: string; items: Array<{ id?: string; dayOfWeek?: number; dateLocal?: string }> }> = [
              { col: 'academicEvents', items: nextAcademicEvents ?? [] },
              { col: 'dayOrderOverrides', items: nextDayOrderOverrides ?? [] },
              { col: 'courses', items: nextCourses ?? [] },
              { col: 'attendanceLogs', items: nextAttendanceLogs ?? [] },
              { col: 'tasks', items: nextTasks ?? [] },
              { col: 'gymDays', items: nextGymDays ?? [] },
              { col: 'workoutLogs', items: nextWorkoutLogs ?? [] },
              { col: 'payments', items: nextPayments ?? [] },
              { col: 'recurringDues', items: nextRecurringDues ?? [] },
              { col: 'dailyMetrics', items: nextDailyMetrics ?? [] },
              { col: 'habits', items: nextHabits ?? [] },
              { col: 'studyBlocks', items: nextStudyBlocks ?? [] },
              { col: 'focusSessions', items: nextFocusSessions ?? [] },
              { col: 'examPrepPlans', items: nextExamPrepPlans ?? [] },
              { col: 'courseGrades', items: nextCourseGrades ?? [] },
              { col: 'personalReminders', items: nextPersonalReminders ?? [] },
              { col: 'splitPeople', items: nextSplitPeople ?? [] },
              { col: 'splitExpenses', items: nextSplitExpenses ?? [] },
              { col: 'splitSettlements', items: nextSplitSettlements ?? [] },
              { col: 'whiteboardNotes', items: nextWhiteboardNotes ?? [] },
              { col: 'lectureRecaps', items: nextLectureRecaps ?? [] },
            ];
            const ops: Array<{ col: string; id: string; doc: Record<string, unknown> }> = [];
            for (const entry of toPersist) {
              for (const item of entry.items) {
                const docId =
                  item.id ??
                  (typeof item.dayOfWeek === 'number' ? String(item.dayOfWeek) : undefined) ??
                  item.dateLocal;
                if (docId) {
                  ops.push({ col: entry.col, id: docId, doc: item as unknown as Record<string, unknown> });
                }
              }
            }
            for (let i = 0; i < ops.length; i += 450) {
              const batch = fs.writeBatch(fb.db);
              for (const op of ops.slice(i, i + 450)) {
                batch.set(fs.doc(fb.db, 'users', user.uid, op.col, op.id), op.doc);
              }
              await batch.commit();
            }
          }
        } catch (err) {
          console.error('Failed to sync restored backup to Firestore:', err);
        }
      }

      showToast(
        strategy === 'keep_newer'
          ? 'Backup merged (kept newer records by ID).'
          : 'Backup restored successfully.'
      );
      return { ok: true };
    },
    [exportJsonBackup, ownerId, showToast, updateAcademicTerm, updateProfile, user]
  );

  // ---------------- X10: Google Drive Backup Runner + 24h Auto-Backup ----------------
  const runDriveBackupNow = useCallback(
    async (opts?: { silent?: boolean }): Promise<{ ok: boolean; fileName?: string; error?: string }> => {
      const token = getLoadedAccessToken();
      if (!token) {
        const msg = 'Sign in with Google (Drive access) to back up to Google Drive, or download a local JSON copy.';
        if (!opts?.silent) showToast(msg);
        return { ok: false, error: msg };
      }
      try {
        const { uploadDriveBackup } = await import('./driveBackupClient');
        const payload = exportJsonBackup({
          includeWhiteboardImages: driveBackupMeta.includeWhiteboardImagesInBackup,
        });
        const res = await uploadDriveBackup(token, payload, {
          includeWhiteboardImages: driveBackupMeta.includeWhiteboardImagesInBackup,
        });
        await updateDriveBackupMeta({
          lastBackupAtUtc: res.uploaded.createdTime,
          lastBackupFileId: res.uploaded.fileId,
          lastBackupFileName: res.uploaded.name,
          recentBackups: res.allBackups,
        });
        if (!opts?.silent) {
          showToast(`Backed up to Google Drive (${res.uploaded.name}).`);
        }
        return { ok: true, fileName: res.uploaded.name };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Google Drive backup failed.';
        if (!opts?.silent) showToast(msg);
        return { ok: false, error: msg };
      }
    },
    [driveBackupMeta.includeWhiteboardImagesInBackup, exportJsonBackup, showToast, updateDriveBackupMeta]
  );

  // Auto-backup on app open if > 24h since last Drive backup
  const autoDriveBackupRanRef = useRef(false);
  useEffect(() => {
    if (autoDriveBackupRanRef.current) return;
    if (!hasGoogleToken || !isOnline || !isFeatureEnabled('driveBackupEnabled')) return;
    if (!driveBackupMeta.autoBackupEnabled) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (cancelled || (typeof document !== 'undefined' && document.hidden)) return;
      const { shouldRunAutoDriveBackup } = await import('../lib/driveBackup');
      if (shouldRunAutoDriveBackup(driveBackupMeta.lastBackupAtUtc, new Date(), driveBackupMeta.autoBackupEnabled)) {
        autoDriveBackupRanRef.current = true;
        void runDriveBackupNow({ silent: true });
      }
    }, 2200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [driveBackupMeta, hasGoogleToken, isOnline, runDriveBackupNow]);

  // ---------------- S7 / B3: Delete All My Data ----------------
  const deleteAllUserData = useCallback(
    async (alsoDeleteCadenceCalendar: boolean) => {
      const { fb, fs } = await loadFirebaseRuntime();
      const token = fb.getAccessToken();
      // 1. Optionally delete entire dedicated Cadence Google Calendar (B3, S7)
      if (alsoDeleteCadenceCalendar && token && profile.cadenceCalendarId) {
        try {
          const gws = await import('./googleWorkspace');
          await gws.deleteEntireCadenceCalendar(token, profile.cadenceCalendarId);
        } catch {
          // Proceed even if calendar was already removed
        }
      }

      // 2. Unsubscribe this browser's Web Push subscription (best-effort)
      try {
        if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          const sub = await reg?.pushManager?.getSubscription();
          if (sub) {
            await sub.unsubscribe();
          }
        }
      } catch {
        // Ignore when SW / PushManager unavailable
      }

      // 3. Clear server-side Shortcut inbox + /serverOnly/{uid}/docs/* (pushSubscriptions, alertState, reminderPlan)
      try {
        const headers = await getServerAuthHeaders();
        await fetch('/api/account/delete-all', { method: 'DELETE', headers });
      } catch {
        // Ignore offline failure
      }

      // 4. Delete Firestore documents if signed in (extracted module — emulator-tested)
      if (user && fb.isFirestoreAvailable) {
        const { deleteAllUserCollections } = await import('./deleteAllCollections');
        await deleteAllUserCollections(user.uid, fb.db, fs, (colName, err) => {
          fb.handleFirestoreError(err, fb.OperationType.DELETE, `users/${user!.uid}/${colName}`, true);
        });
      }

      // 5. Revoke Google OAuth grant & sign out (S7)
      await fb.revokeGoogleGrant();
      if (user) {
        await fb.logout();
      }

      // 6. Wipe IndexedDB voice recording queue and all cadence_* localStorage keys
      try {
        const { clearAllPendingVoiceRecordings } = await import('../lib/audioQueue');
        await clearAllPendingVoiceRecordings();
      } catch {
        // Best-effort cleanup
      }

      try {
        debouncedSnapshotWriterRef.current.cancel();
        localStorage.removeItem(LOCAL_STORAGE_KEY);
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('cadence_')) {
            keysToRemove.push(k);
          }
        }
        for (const k of keysToRemove) {
          localStorage.removeItem(k);
        }
      } catch {}

      const freshProfile = { ...createDefaultProfile(localClientId), onboardingCompleted: true };
      setProfile(freshProfile);
      setAcademicTerm(createDefaultAcademicTerm(localClientId));
      setAcademicEvents([]);
      setDayOrderOverrides([]);
      setCourses([]);
      setAttendanceLogs([]);
      setTasks([]);
      setMessSchedule({
        ...createSampleMessSchedule(localClientId),
        days: {},
        isSample: false,
      });
      setGymDays(createStarterGymDays(localClientId));
      setWorkoutLogs([]);
      setPayments([]);
      setPaymentReviewQueue([]);
      setRecurringDues([]);
      setDailyMetrics([]);
      setHabits(createDefaultHabits(localClientId));
      setCalendarEvents([]);
      setEmailDigest([]);
      setEmailReviewQueue([]);
      setProcessedEmailIds([]);
      setProcessedPaymentEmailIds([]);
      setGmailAccessError(null);
      setClassroomCourses([]);
      setClassroomAnnouncements([]);
      setCommandHistory([]);
      setStudyBlocks([]);
      setFocusSessions([]);
      setExamPrepPlans([]);
      setCourseGrades([]);
      setPersonalReminders([]);
      setUiPrefs(createDefaultUiPrefs(localClientId));
      setDriveBackupMeta(createDefaultDriveBackupMeta());
      setSplitPeople([]);
      setSplitExpenses([]);
      setSplitSettlements([]);
      setWhiteboardNotes([]);
      setLectureRecaps([]);
      setActiveRestTimer(null);
      setActiveFocusTimer(null);
      setActiveWorkout(null);
      setHasGoogleToken(false);
      setUser(null);
      undoStackRef.current.clear();
      setUndoStack([]);
      showToast('All Cadence local data, Firestore documents, push subscriptions, reminder plan, and Google grants have been removed.');
    },
    [getServerAuthHeaders, localClientId, profile.cadenceCalendarId, showToast, user]
  );

  const value: CadenceContextValue = {
    user,
    hasGoogleToken,
    tokenExpiredNotice,
    isSigningIn,
    isOnline,
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    messSchedule,
    gymDays,
    supplements,
    workoutLogs,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    habits,
    calendarEvents,
    emailDigest,
    emailReviewQueue,
    processedEmailIds,
    processedPaymentEmailIds,
    gmailAccessError,
    gmailSyncStats,
    classroomSyncError,
    isPullingEmails,
    isScanningBankAlerts,
    classroomCourses,
    classroomAnnouncements,
    mailDocs,
    classroomPostDocs,
    syncStateDoc,
    fullSyncRunning,
    boundedSyncProgress,
    cancelBoundedSync,
    runBoundedSync,
    refreshBoundedSyncData,
    pendingShortcutExtracts,
    studyBlocks,
    focusSessions,
    examPrepPlans,
    courseGrades,
    personalReminders,
    uiPrefs,
    driveBackupMeta,
    splitPeople,
    splitExpenses,
    splitSettlements,
    whiteboardNotes,
    lectureRecaps,
    syncStatus,
    toastMessage,
    toastUndoEntryId,
    showToast,
    dismissToast,
    dismissShortcutExtract,
    calendarConfirm,
    requestCalendarConfirm: setCalendarConfirm,
    closeCalendarConfirm: () => setCalendarConfirm(null),
    activeTab,
    subtabHint,
    activeRestTimer,
    activeFocusTimer,
    activeWorkout,
    commandHistory,
    setActiveTabDirect,
    clearRestTimer,
    clearFocusTimer,
    recordCommandHistory,
    markCommandHistoryUndone,
    signInWithGoogle,
    signInWithGoogleRedirect,
    googleRedirectFallback,
    isStandalonePwa,
    googleAuthError,
    signOutUser,
    syncGoogleWorkspace,
    syncNow,
    refreshClassroomSync,
    updateHiddenClassroomCourses,
    saveClassroomSelection,
    removeExcludedClassroomData,
    getServerAuthHeaders,
    updateProfile,
    updateAcademicTerm,
    saveAcademicEvent,
    deleteAcademicEvent,
    saveDayOrderOverride,
    deleteDayOrderOverride,
    saveCourse,
    deleteCourse,
    setAttendanceStatus,
    consumeStreakFreeze,
    saveTask,
    deleteTask,
    markTaskOpened,
    saveMessSchedule,
    saveGymDay,
    saveSupplements,
    saveWorkoutLog,
    deleteWorkoutLog,
    savePayment,
    deletePayment,
    addPaymentReviewItem,
    approvePaymentReviewItem,
    dismissPaymentReviewItem,
    acceptTransaction,
    dismissTransaction,
    scanBankAlertEmails,
    parsePastedBankAlertText,
    saveRecurringDue,
    markRecurringDuePaid,
    deleteRecurringDue,
    saveDailyMetric,
    saveHabit,
    toggleHabitCompletion,
    setAllHabitsForDate,
    deleteHabit,
    markEmailOpened,
    pullGmailDigest,
    extractPastedEmailText,
    acceptEmailItem,
    dismissEmailItem,
    resetProcessedEmails,
    linkCalendarEventToCourse,
    navigateTo,
    setLayer,
    startRestTimer,
    startFocusTimer,
    skipMeal,
    logWater,
    logProtein,
    startWorkout,
    updateActiveWorkout,
    logWorkoutSet,
    finishWorkout,
    scheduleCadenceAlert,
    removeCadenceAlert,
    saveStudyBlock,
    deleteStudyBlock,
    logFocusSession,
    deleteFocusSession,
    saveExamPrepPlan,
    saveCourseGradeRecord,
    savePersonalReminder,
    completePersonalReminder,
    snoozePersonalReminder,
    deletePersonalReminder,
    updateCourseContact,
    updateDriveBackupMeta,
    runDriveBackupNow,
    updateUiPrefs,
    resetUiPrefs,
    saveSplitPerson,
    saveSplitExpense,
    deleteSplitExpense,
    recordSplitSettlement,
    saveWhiteboardNote,
    deleteWhiteboardNote,
    saveLectureRecap,
    deleteLectureRecap,
    loadSampleWeek,
    clearSampleData,
    exportJsonBackup,
    importJsonBackup,
    deleteAllUserData,
    dispatchAction,
    undoLastAction,
    undoActionById,
    undoStack,
    canUndo: undoStack.length > 0,
    getStateSnapshot,
  };

  return <CadenceContext.Provider value={value}>{children}</CadenceContext.Provider>;
};

export function useCadence(): CadenceContextValue {
  const ctx = useContext(CadenceContext);
  if (!ctx) throw new Error('useCadence must be used inside CadenceProvider');
  return ctx;
}
