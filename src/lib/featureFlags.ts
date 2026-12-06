/**
 * Central Feature Flags Registry (Personal-Use Mode / Master Build).
 * - Google Calendar/Classroom/Gmail WRITES default strictly OFF until the user enables them.
 * - "Trust routine reminder writes" defaults OFF (Efficiency #7).
 * - S6 Extras Pack flags: X1-X6, X9, X10, Customization default ON; X7 (Lecture Recap) & X8 (Whiteboard Photos) default OFF.
 * - Persisted in localStorage so changes survive reloads without requiring Firestore rule edits.
 */

export interface CadenceFeatureFlags {
  /** M2: Must remain OFF by default. Gates ALL Google Calendar write API calls. */
  googleCalendarWritesEnabled: boolean;
  /** Efficiency #7: Skip confirmation modal for routine homework/meal reminders once enabled. */
  trustRoutineReminderWrites: boolean;
  /** S6a X1: Plan My Day / Week study block generator (default ON). */
  planMyDayEnabled: boolean;
  /** S6a X2: Per-task Focus Sessions timer & study-time analytics (default ON). */
  focusSessionsEnabled: boolean;
  /** S6a X3: Exam Prep Mode checklists & deterministic revision schedule (default ON). */
  examPrepEnabled: boolean;
  /** S6a X4: Grades Tracker, final-needed calculator & CGPA estimator (default ON). */
  gradesTrackerEnabled: boolean;
  /** S6a X5: Personal Recurring Reminders (default ON). */
  personalRemindersEnabled: boolean;
  /** S6a X6: Course Contacts, office hours & mailto templates (default ON). */
  courseContactsEnabled: boolean;
  /** S6b X7: Lecture Recap audio AI summary (default OFF). */
  lectureRecapEnabled: boolean;
  /** S6b X8: Whiteboard / Note Photos attachment & OCR (default OFF). */
  whiteboardPhotosEnabled: boolean;
  /** S6b X9: Friends/Hostel Bill Splitting ledger (default ON). */
  billSplittingEnabled: boolean;
  /** S6b X10: Backup to Google Drive (drive.file, default ON). */
  driveBackupEnabled: boolean;
  /** S6b Customization Pack (accent, typography, Today card order, presets, global search — default ON). */
  customizationPackEnabled: boolean;
}

export const DEFAULT_FEATURE_FLAGS: CadenceFeatureFlags = {
  googleCalendarWritesEnabled: false,
  trustRoutineReminderWrites: false,
  planMyDayEnabled: true,
  focusSessionsEnabled: true,
  examPrepEnabled: true,
  gradesTrackerEnabled: true,
  personalRemindersEnabled: true,
  courseContactsEnabled: true,
  lectureRecapEnabled: false,
  whiteboardPhotosEnabled: false,
  billSplittingEnabled: true,
  driveBackupEnabled: true,
  customizationPackEnabled: true,
};

const STORAGE_KEY = 'cadence_feature_flags_v1';

let inMemoryFlags: CadenceFeatureFlags | null = null;
const listeners = new Set<() => void>();

function boolOrDefault(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback;
}

function readStoredFlags(): CadenceFeatureFlags {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return { ...DEFAULT_FEATURE_FLAGS };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_FEATURE_FLAGS };
    const parsed = JSON.parse(raw) as Partial<CadenceFeatureFlags>;
    return {
      googleCalendarWritesEnabled: parsed.googleCalendarWritesEnabled === true,
      trustRoutineReminderWrites: parsed.trustRoutineReminderWrites === true,
      planMyDayEnabled: boolOrDefault(parsed.planMyDayEnabled, DEFAULT_FEATURE_FLAGS.planMyDayEnabled),
      focusSessionsEnabled: boolOrDefault(parsed.focusSessionsEnabled, DEFAULT_FEATURE_FLAGS.focusSessionsEnabled),
      examPrepEnabled: boolOrDefault(parsed.examPrepEnabled, DEFAULT_FEATURE_FLAGS.examPrepEnabled),
      gradesTrackerEnabled: boolOrDefault(parsed.gradesTrackerEnabled, DEFAULT_FEATURE_FLAGS.gradesTrackerEnabled),
      personalRemindersEnabled: boolOrDefault(parsed.personalRemindersEnabled, DEFAULT_FEATURE_FLAGS.personalRemindersEnabled),
      courseContactsEnabled: boolOrDefault(parsed.courseContactsEnabled, DEFAULT_FEATURE_FLAGS.courseContactsEnabled),
      lectureRecapEnabled: parsed.lectureRecapEnabled === true,
      whiteboardPhotosEnabled: parsed.whiteboardPhotosEnabled === true,
      billSplittingEnabled: boolOrDefault(parsed.billSplittingEnabled, DEFAULT_FEATURE_FLAGS.billSplittingEnabled),
      driveBackupEnabled: boolOrDefault(parsed.driveBackupEnabled, DEFAULT_FEATURE_FLAGS.driveBackupEnabled),
      customizationPackEnabled: boolOrDefault(parsed.customizationPackEnabled, DEFAULT_FEATURE_FLAGS.customizationPackEnabled),
    };
  } catch {
    return { ...DEFAULT_FEATURE_FLAGS };
  }
}

export function getFeatureFlags(): CadenceFeatureFlags {
  if (!inMemoryFlags) {
    inMemoryFlags = readStoredFlags();
  }
  return { ...inMemoryFlags };
}

export function isGoogleCalendarWritesEnabled(): boolean {
  return getFeatureFlags().googleCalendarWritesEnabled === true;
}

export function isTrustRoutineReminderWritesEnabled(): boolean {
  return getFeatureFlags().trustRoutineReminderWrites === true;
}

export function isFeatureEnabled<K extends keyof CadenceFeatureFlags>(key: K): boolean {
  return getFeatureFlags()[key] === true;
}

export function setFeatureFlag<K extends keyof CadenceFeatureFlags>(
  key: K,
  value: CadenceFeatureFlags[K]
): CadenceFeatureFlags {
  const next: CadenceFeatureFlags = {
    ...getFeatureFlags(),
    [key]: value,
  };
  inMemoryFlags = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore quota errors
  }
  listeners.forEach((cb) => cb());
  return { ...next };
}

export function resetFeatureFlags(): CadenceFeatureFlags {
  inMemoryFlags = { ...DEFAULT_FEATURE_FLAGS };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  listeners.forEach((cb) => cb());
  return { ...DEFAULT_FEATURE_FLAGS };
}

export function subscribeFeatureFlags(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
