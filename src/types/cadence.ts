export const SCHEMA_VERSION = 1 as const;
export type SchemaVersion = number;

export type ThemeMode = 'system' | 'light' | 'dark';
export type AttendanceMode = 'to_date' | 'semester_total';
export type AttendanceScope = 'per_subject' | 'overall';
export type AttendanceStatus = 'attended' | 'missed' | 'cancelled';
export type TaskSource = 'voice' | 'manual' | 'classroom' | 'email' | 'share';
export type TaskEffort = 'low' | 'medium' | 'high';
export type ConfidenceLevel = 'high' | 'low';
export type AcademicEventType =
  | 'holiday'
  | 'break'
  | 'exam_week'
  | 'exam'
  | 'admin_deadline'
  | 'event';
export type AcademicEventSource = 'photo' | 'pdf' | 'ics' | 'manual' | 'voice' | 'email';
export type ClassroomSubmissionState =
  | 'NEW'
  | 'CREATED'
  | 'TURNED_IN'
  | 'RETURNED'
  | 'RECLAIMED_BY_STUDENT';

export interface NotificationSettings {
  classes: boolean;
  mess: boolean;
  homework: boolean;
  emailDigest: boolean;
  habitsEveningNudge?: boolean; // 8:00 PM nudge if Homework or Gym unchecked
  habitsNudgeTimeLocal?: string; // default "20:00"
  quietHoursStart: string; // "23:00"
  quietHoursEnd: string; // "07:00"
}

export interface CalendarLayerPrefs {
  classes: boolean;
  deadlines: boolean;
  homework: boolean;
  exams: boolean;
  gym: boolean;
  meals: boolean; // Off by default
  holidays: boolean;
  dues: boolean;
  googleEvents: boolean;
}

export const DEFAULT_CALENDAR_LAYER_PREFS: CalendarLayerPrefs = {
  classes: true,
  deadlines: true,
  homework: true,
  exams: true,
  gym: true,
  meals: false,
  holidays: true,
  dues: true,
  googleEvents: true,
};

export type GymEquipmentType = 'barbell' | 'dumbbell' | 'machine' | 'cable' | 'bodyweight';
export const DEFAULT_GYM_EQUIPMENT: GymEquipmentType[] = [
  'barbell',
  'dumbbell',
  'machine',
  'cable',
  'bodyweight',
];
export type GymSplitPreset = 'ppl' | 'upper_lower' | 'bro' | 'full_body' | 'custom';
export type WeightUnit = 'kg' | 'lb';
export type ExerciseLevel = 'beginner' | 'intermediate';

export interface UserProfile {
  ownerId: string;
  theme: ThemeMode;
  timeZone: string; // default "Asia/Kolkata"
  walkTimeMinutes: number;
  attendanceMode: AttendanceMode;
  attendanceScope: AttendanceScope;
  defaultTargetAttendancePct: number;
  budgetCycleDay: number; // 1..28
  monthlyBudget: number;
  cadenceCalendarId?: string;
  collegeSenderWhitelist: string[];
  bankAlertEnabled: boolean;
  notifications: NotificationSettings;
  calendarLayers?: CalendarLayerPrefs;
  syncClassesToCalendar?: boolean; // A5: default false
  voiceReadAloud?: boolean; // S3b: optional speechSynthesis for read-only answer cards (OFF by default)
  // S4: Gym, Health & Screen Time settings
  gymSplitPreset?: GymSplitPreset;
  gymEquipment?: GymEquipmentType[];
  weightUnit?: WeightUnit;
  defaultRestSeconds?: number;
  recoverySuggestionsEnabled?: boolean;
  wakeLockEnabled?: boolean;
  screenTimeGoalMinutes?: number;
  onboardingCompleted: boolean;
  schemaVersion: SchemaVersion;
  updatedAtUtc: string;
}

/** @deprecated D4: Migrated into unified `AcademicEvent` (`type: 'holiday' | 'break'`). Kept only for legacy migration input typing. */
export interface AcademicHoliday {
  dateLocal: string; // YYYY-MM-DD
  label: string;
}

/** @deprecated D4: Migrated into unified `AcademicEvent` (`type: 'exam_week'`). Kept only for legacy migration input typing. */
export interface ExamWeek {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  label: string;
}

/**
 * D4: Single-source-of-truth semester bounds only.
 * Holidays, breaks, and exam weeks live exclusively in `academicEvents`.
 */
export interface AcademicTerm {
  ownerId: string;
  semesterStartDate: string; // YYYY-MM-DD
  semesterEndDate: string; // YYYY-MM-DD
  schemaVersion: SchemaVersion;
  updatedAtUtc: string;
}

/**
 * A2: Unified Academic Events collection (merges former `exams` collection into `academicEvents`).
 * Date-only fields (`startDate`, `endDate`) are inclusive local calendar dates (YYYY-MM-DD, Asia/Kolkata),
 * never UTC instants (A3).
 */
export interface AcademicEvent {
  ownerId: string;
  id: string;
  type: AcademicEventType;
  title: string;
  startDate: string; // YYYY-MM-DD (inclusive local date)
  endDate: string; // YYYY-MM-DD (inclusive local date, >= startDate)
  allDay: boolean;
  // Merged exam & timed event fields (A2, W2)
  courseId?: string;
  startTimeLocal?: string; // "09:30" (used when !allDay)
  endTimeLocal?: string; // "11:30"
  room?: string;
  mapsQuery?: string;
  notes?: string;
  source: AcademicEventSource;
  confidence: ConfidenceLevel;
  confirmed: boolean; // Low-confidence rows are never synced to Google Calendar until confirmed
  calendarEventId?: string; // Deterministic Google Calendar event ID (A4)
  isSample?: boolean;
  updatedAtUtc?: string;
  schemaVersion: SchemaVersion;
}

/**
 * Day-order swap rule (e.g. "Working Saturday follows Wednesday's timetable").
 * Stored in `/users/{uid}/dayOrderOverrides/{dateLocal}` where document ID === `dateLocal` (A9).
 */
export interface DayOrderOverride {
  ownerId: string;
  dateLocal: string; // YYYY-MM-DD (also Firestore doc ID)
  followsDayOfWeek: number; // 0 = Sun, 1 = Mon ... 6 = Sat
  label: string;
  source: 'photo' | 'pdf' | 'ics' | 'manual';
  confidence: ConfidenceLevel;
  confirmed: boolean;
  calendarEventIds?: Record<string, string>; // Optional synced one-off class event IDs keyed by `${courseId}_${blockId}`
  isSample?: boolean;
  updatedAtUtc?: string;
  schemaVersion: SchemaVersion;
}

export interface ScheduleBlock {
  blockId: string; // Stable UUID (B6)
  dayOfWeek: number; // 0 = Sun, 1 = Mon ... 6 = Sat
  startLocal: string; // "09:00"
  endLocal: string; // "10:00"
  calendarEventId?: string; // A5: Weekly recurring series ID on Cadence calendar (when class sync enabled)
}

export interface Course {
  ownerId: string;
  id: string;
  code: string;
  name: string;
  professor?: string;
  professorEmail?: string;
  location?: string;
  mapsQuery?: string;
  color: string;
  classroomCourseId?: string;
  targetAttendancePct?: number;
  scheduleBlocksById: Record<string, ScheduleBlock>; // Concurrent-safe map (S6)
  isSample?: boolean;
  schemaVersion: SchemaVersion;
  updatedAtUtc?: string;
}

export interface AttendanceLog {
  ownerId: string;
  id: string; // {courseId}_{blockId}_{dateLocal}
  courseId: string;
  blockId: string;
  dateLocal: string; // YYYY-MM-DD
  status: AttendanceStatus;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export interface Subtask {
  id: string;
  title: string;
  dueAtUtc?: string | null;
  done: boolean;
}

export interface TaskItem {
  ownerId: string;
  id: string;
  externalId?: string; // Classroom courseWork.id for idempotent sync
  classroomSubmissionState?: ClassroomSubmissionState;
  calendarEventId?: string; // Cadence secondary calendar event ID (B3, A4)
  title: string;
  notes?: string;
  source: TaskSource;
  courseId?: string;
  subjectLabel?: string;
  dueAtUtc?: string | null;
  hasDueTime: boolean; // false -> 23:59 display timezone, labeled "no time set" (L6)
  remindAtUtc?: string | null;
  weightPct?: number | null; // 0 is valid (0 pts); null/undefined defaults to 10 pts (L1)
  effort: TaskEffort;
  completed: boolean;
  archived?: boolean;
  subtasksById: Record<string, Subtask>; // Concurrent-safe map (S6)
  transcript?: string;
  firstSeenAt?: string | null; // "New" marker (P5)
  openedAt?: string | null;
  lastSyncedAt?: string | null;
  updatedAtUtc: string;
  isSample?: boolean;
  schemaVersion: SchemaVersion;
}

export type MealType = 'Breakfast' | 'Lunch' | 'Snacks' | 'Dinner';

export interface MessMeal {
  type: MealType;
  startLocal: string; // "07:30"
  endLocal: string; // "08:45"
  items: string[];
  proteinGrams?: number;
  reminderEnabled: boolean;
  reminderMinutesBefore: number;
  calendarEventId?: string;
}

export interface MessSchedule {
  ownerId: string;
  cycleWeeks: number; // 1 or 2 (W4)
  cycleStartDate: string; // YYYY-MM-DD
  offDates: string[]; // YYYY-MM-DD[] (W4)
  skippedMealsByDate?: Record<string, MealType[]>; // Per-meal skips (e.g. skip dinner today)
  calendarEventId?: string;
  // key: "w0_d1" (weekIndex 0..cycleWeeks-1, dayOfWeek 0..6)
  days: Record<string, MessMeal[]>;
  isSample?: boolean;
  schemaVersion: SchemaVersion;
  updatedAtUtc?: string;
}

export type CuratedMuscleGroup =
  | 'Chest'
  | 'Back'
  | 'Shoulders'
  | 'Legs'
  | 'Arms'
  | 'Core'
  | 'Conditioning';

export interface CuratedExercise {
  id: string;
  name: string;
  muscleGroup: CuratedMuscleGroup;
  primaryMuscles: string[];
  secondaryMuscles: string[];
  equipment: string;
  equipmentCategory: GymEquipmentType;
  formCue: string;
  defaultSets: number;
  defaultReps: string;
  defaultRestSeconds: number;
  level: ExerciseLevel;
  substitutions: string[]; // Strictly references other CuratedExercise.id values
}

export interface GymExerciseSlot {
  exerciseId: string; // Strictly references CuratedExercise.id (W8)
  sets: number;
  reps: string;
  weightKg: number;
  restSeconds: number;
  completedSets: number;
  lastWeightKg?: number;
}

export interface GymDay {
  ownerId: string;
  dayOfWeek: number; // 0..6
  focusTitle: string;
  startLocal: string;
  endLocal: string;
  exercises: GymExerciseSlot[];
  calendarEventId?: string; // A5: Recurring series ID on Cadence calendar
  updatedAtUtc?: string;
  schemaVersion: SchemaVersion;
}

export interface WorkoutSetEntry {
  reps: string;
  weightKg: number;
  completed: boolean;
}

/**
 * A1: Single `workoutLogs` collection only.
 * Document ID is `{dateLocal}_{sessionIndex}` (e.g. "2026-11-29_1") supporting multiple sessions per day.
 * Calendar check marks are derived from this collection.
 */
export interface WorkoutLogExercise {
  exerciseId: string;
  sets: number;
  reps: string;
  weightKg: number;
  completedSets: number;
  setLogs?: WorkoutSetEntry[];
  prHit?: boolean;
}

export interface WorkoutLog {
  ownerId: string;
  id: string; // {dateLocal}_{sessionIndex}
  dateLocal: string; // YYYY-MM-DD (local Asia/Kolkata)
  sessionIndex: number; // 1-based session number for that dateLocal
  dayOfWeek: number; // 0..6
  focusTitle: string;
  exercises: WorkoutLogExercise[];
  durationMinutes?: number;
  notes?: string;
  loggedAtUtc: string;
  isSample?: boolean;
  schemaVersion: SchemaVersion;
}

export type PaymentMethod = 'UPI' | 'Card' | 'Cash' | 'Apple Pay';

export interface PaymentItem {
  ownerId: string;
  id: string;
  amount: number;
  currency: string; // "INR"
  merchant: string;
  category: string;
  paymentMethod: PaymentMethod;
  source: 'manual' | 'bank_email';
  timestampUtc: string;
  notes?: string;
  externalEmailId?: string;
  isSample?: boolean;
  schemaVersion: SchemaVersion;
}

export interface PaymentReviewItem {
  id: string;
  emailId: string;
  amount: number;
  merchant: string;
  category: string;
  paymentMethod: PaymentMethod;
  timestampUtc: string;
  snippet: string;
  possibleDuplicateOfId?: string;
}

export interface RecurringDue {
  ownerId: string;
  id: string;
  title: string;
  amount: number;
  dueDateLocal: string; // YYYY-MM-DD
  calendarEventId?: string;
  paid: boolean;
  schemaVersion: SchemaVersion;
}

export interface ScreenTimeAppEntry {
  name: string;
  minutes: number;
}

export interface DailyMetric {
  ownerId: string;
  dateLocal: string; // YYYY-MM-DD
  steps?: number;
  activeCaloriesKcal?: number;
  sleepHours?: number;
  restingHeartRateBpm?: number;
  waterLiters?: number;
  proteinGrams?: number;
  screenTimeMinutes?: number; // Optional screenshot import (W7)
  topApps?: ScreenTimeAppEntry[]; // S4b: Top apps extracted from confirmed Screen Time screenshot
  lastWebhookReceivedAtUtc?: string; // S4b: Last iOS Health webhook timestamp
  source: 'ios_shortcut' | 'manual' | 'screenshot';
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export type HabitCategory = 'academic' | 'fitness' | 'wellness' | 'personal';

export interface DailyHabit {
  ownerId: string;
  id: string;
  title: string;
  category: HabitCategory;
  /** Deduplicated, ascending-sorted local ISO dates (YYYY-MM-DD, Asia/Kolkata) */
  completedDates: string[];
  createdAtUtc: string;
  updatedAtUtc: string;
  isSample?: boolean;
  schemaVersion: SchemaVersion;
}

export interface GoogleCalendarEvent {
  id: string;
  summary: string;
  location?: string;
  startIso: string;
  endIso: string;
  allDay: boolean;
  /** Inclusive local YYYY-MM-DD range for all-day Google events (converted from exclusive end.date, A3) */
  startDateLocal?: string;
  endDateLocal?: string;
  htmlLink?: string;
  linkedCourseId?: string;
}

export interface CollegeEmailDigestItem {
  id: string;
  from: string;
  senderCategory: 'Professor' | 'Exam Cell' | 'Placement' | 'Bank/UPI' | 'College';
  subject: string;
  dateUtc: string;
  snippet: string;
  firstSeenAtUtc: string;
  opened?: boolean;
}

export interface SourceSyncStatus {
  state: 'idle' | 'syncing' | 'ok' | 'error' | 'disconnected';
  lastSyncedAtUtc?: string;
  errorMessage?: string;
}

export interface SyncStatusMap {
  calendar: SourceSyncStatus;
  classroom: SourceSyncStatus;
  gmail: SourceSyncStatus;
}

export interface RelativeDateExpression {
  kind: 'weekday' | 'offsetDays' | 'absolute' | 'beforeNextClass' | 'none';
  weekday?: number; // 0=Sun..6=Sat
  weekOffset?: number; // 0=this week, 1=next week
  daysOffset?: number; // e.g., 1 for tomorrow
  isoDate?: string; // YYYY-MM-DD
  timeLocal?: string | null; // "17:00" or null for no time set (23:59)
  isMidnightPhrase?: boolean; // "Friday midnight" -> 23:59 (L6)
}

export interface ExtractedTaskCandidate {
  title: string;
  courseId?: string | null;
  subjectHint?: string | null;
  relativeDateExpr: RelativeDateExpression;
  remindTimeLocal?: string | null;
  weightPct?: number | null;
  effort: TaskEffort;
  subtasks?: string[];
  needsSubjectConfirmation?: boolean;
  isExam?: boolean;
  examRoom?: string | null;
}

export type HubTab = 'today' | 'timetable' | 'tasks' | 'gym_mess' | 'life';

export interface ActiveRestTimer {
  id: string;
  durationSec: number;
  startedAtUtc: string;
  endsAtUtc: string;
  label?: string;
}

export interface ActiveFocusTimer {
  id: string;
  durationMin: number;
  startedAtUtc: string;
  endsAtUtc: string;
  label?: string;
}

export interface ActiveWorkoutSession {
  dayOfWeek: number;
  focusTitle: string;
  startedAtUtc: string;
  exercises: WorkoutLogExercise[];
}

export interface CommandHistoryActionRecord {
  actionName: string;
  summary: string;
  ok: boolean;
  error?: string;
  undoEntryId?: string;
}

export interface CommandHistoryEntry {
  id: string;
  timestampUtc: string;
  transcript: string;
  source: 'voice' | 'typed' | 'local';
  status: 'executed' | 'partial' | 'answered' | 'needs_disambiguation' | 'needs_confirmation' | 'unknown_intent' | 'error';
  summary: string;
  actions: CommandHistoryActionRecord[];
  undoEntryId?: string;
  undone?: boolean;
  latencyMs?: number;
}

export interface CadenceBackupPayload {
  schemaVersion: SchemaVersion;
  exportedAtUtc: string;
  profile: Omit<UserProfile, 'ownerId'>;
  academicTerm: Omit<AcademicTerm, 'ownerId'>;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  courses: Course[];
  attendanceLogs: AttendanceLog[];
  tasks: TaskItem[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  workoutLogs: WorkoutLog[];
  payments: PaymentItem[];
  recurringDues: RecurringDue[];
  dailyMetrics: DailyMetric[];
  habits?: DailyHabit[];
  commandHistory?: CommandHistoryEntry[];
}
