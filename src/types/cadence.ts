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
  studyBlocks?: boolean;
  reminders?: boolean;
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
  studyBlocks: true,
  reminders: true,
};

export type GymEquipmentType = 'barbell' | 'dumbbell' | 'machine' | 'cable' | 'bodyweight';
export const DEFAULT_GYM_EQUIPMENT: GymEquipmentType[] = [
  'barbell',
  'dumbbell',
  'machine',
  'cable',
  'bodyweight',
];
export type GymSplitPreset = 'ppl' | 'ppl6' | 'upper_lower' | 'bro' | 'full_body' | 'custom';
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
  streakFreezeDates?: string[]; // dates a streak freeze was consumed (WS1)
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
  // S5a: Read-Only Gmail Digest & Email-Derived Deadlines
  emailDigestDays?: 7 | 14 | 30 | 60 | 90;
  emailIncludeUpdates?: boolean; // default true
  emailIncludePromotions?: boolean; // default false
  emailIncludeSocial?: boolean; // default false
  emailIncludeSent?: boolean; // default false
  whitelistSeedVersion?: number;
  emailAutoRefresh?: boolean;
  emailLastOpenedAtUtc?: string;
  // S5b: Money, Mess & Maps
  bankSenderWhitelist?: string[];
  categoryBudgets?: Record<string, number>;
  merchantCategoryMemory?: Record<string, string>;
  messDietaryFilter?: MessDietaryFilter;
  messFavoriteDishes?: string[];
  campusMapsPrefix?: string;
  // S6a: Study planner wake/sleep hours & Grades Tracker scale
  wakeTimeLocal?: string; // default "07:00"
  sleepTimeLocal?: string; // default "23:00"
  gradeScale?: GradeScaleBand[];
  gradeScaleConfirmed?: boolean;
  // Current-Classes Policy: explicit allowlist replaces denylist
  selectedClassroomCourseIds?: string[];
  excludedClassroomCourseIds?: string[];
  /** Classes the user explicitly excluded — tombstoned permanently so they never resurface as "new". */
  permanentExcludedClassroomCourseIds?: string[];
  /** Classroom courseWork externalIds the user has deleted — prevents re-import resurrection (Bug A). */
  deletedClassroomExternalIds?: string[];
  classroomSelectionConfirmed?: boolean;
  /** Who last wrote the selection set: the user, timetable auto-preselect, or legacy migration. */
  classroomSelectionSource?: 'user' | 'preselect' | 'migration';
  classroomSelectionUpdatedAtUtc?: string;
  /** @deprecated Migrated into selectedClassroomCourseIds / excludedClassroomCourseIds */
  hiddenClassroomCourseIds?: string[];
  onboardingCompleted: boolean;
  schemaVersion: SchemaVersion;
  updatedAtUtc: string;
}

export type MessDietaryFilter = 'all' | 'veg' | 'eggetarian' | 'non_veg';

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
  sourceMessageId?: string; // Gmail messageId when created from Email Review Queue (S5a)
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
  professorPhone?: string;
  officeHours?: CourseOfficeHour[];
  emailSubjectTemplate?: string;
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

export interface ClassroomMaterial {
  title: string;
  url?: string;
  kind: 'driveFile' | 'youtubeVideo' | 'link' | 'form';
}

export interface TaskItem {
  ownerId: string;
  id: string;
  externalId?: string; // Classroom courseWork.id for idempotent sync
  classroomCourseId?: string; // Google Classroom course.id for per-class filtering/hiding
  classroomSubmissionState?: ClassroomSubmissionState;
  classroomLate?: boolean;
  classroomAssignedGrade?: number | null;
  classroomTopicId?: string;
  classroomAlternateLink?: string;
  classroomMaterials?: ClassroomMaterial[];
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
  sourceMessageId?: string; // Gmail messageId when created from Email Review Queue (S5a)
  updatedAtUtc: string;
  isSample?: boolean;
  schemaVersion: SchemaVersion;
}

export interface ClassroomAnnouncement {
  id: string;
  courseId: string;
  courseName: string;
  text: string;
  creationTime?: string;
  updateTime: string;
  alternateLink?: string;
  topicId?: string;
  materials?: ClassroomMaterial[];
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

export interface Supplement {
  id: string;
  name: string;
  dose?: string;
  timeLocal: string; // "08:00"
  daysOfWeek: number[]; // 0..6 (Sun..Sat)
  reminderEnabled: boolean;
  reminderMinutesBefore: number;
  createdAtUtc?: string;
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
  from?: string;
  direction?: 'debit' | 'credit';
  parsedBy?: 'regex' | 'ai' | 'manual';
  confidence?: ConfidenceLevel;
}

export type RecurringDueFrequency = 'monthly' | 'quarterly' | 'semester' | 'custom';

export interface RecurringDue {
  ownerId: string;
  id: string;
  title: string;
  amount: number;
  dueDateLocal: string; // YYYY-MM-DD
  frequency?: RecurringDueFrequency;
  frequencyDays?: number;
  notes?: string;
  calendarEventId?: string;
  paid: boolean;
  lastPaidAtUtc?: string;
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

export type EmailDigestCategory =
  | 'assignment'
  | 'exam'
  | 'schedule_change'
  | 'fee'
  | 'event'
  | 'general';

export interface EmailReviewItem {
  id: string;
  messageId: string;
  from: string;
  subject: string;
  receivedAtUtc: string;
  firstSeenAt: string;
  opened?: boolean;
  category: EmailDigestCategory;
  title: string;
  summary: string;
  dateLocal?: string | null;
  timeLocal?: string | null;
  endTimeLocal?: string | null;
  location?: string | null;
  courseHint?: string | null;
  linkedCourseId?: string;
  confidence: ConfidenceLevel;
  status: 'pending' | 'accepted' | 'dismissed';
  possibleDuplicateReason?: string;
  createdEntityKind?: 'task' | 'academicEvent';
  createdEntityId?: string;
}

export type SourceAuthState =
  | 'connected'
  | 'expired'
  | 'cached'
  | 'blocked'
  | 'api_not_enabled'
  | 'missing_scope'
  | 'disconnected';

export interface SourceSyncStatus {
  state: 'idle' | 'syncing' | 'ok' | 'error' | 'disconnected';
  authState?: SourceAuthState;
  lastSyncedAtUtc?: string;
  cachedAtUtc?: string;
  errorMessage?: string;
  apiName?: string;
  missingScope?: string;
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
  paymentReviewQueue?: PaymentReviewItem[];
  recurringDues: RecurringDue[];
  dailyMetrics: DailyMetric[];
  habits?: DailyHabit[];
  emailReviewQueue?: EmailReviewItem[];
  processedEmailIds?: string[];
  processedPaymentEmailIds?: string[];
  commandHistory?: CommandHistoryEntry[];
  // S6a collections
  studyBlocks?: StudyBlock[];
  focusSessions?: FocusSession[];
  examPrepPlans?: ExamPrepPlan[];
  courseGrades?: CourseGradeRecord[];
  personalReminders?: PersonalReminder[];
  // S6b collections (X7-X10 + Customization Pack)
  uiPrefs?: Omit<UiPrefs, 'ownerId'>;
  driveBackupMeta?: DriveBackupMeta;
  splitPeople?: SplitPerson[];
  splitExpenses?: SplitExpense[];
  splitSettlements?: SplitSettlement[];
  whiteboardNotes?: WhiteboardNote[];
  lectureRecaps?: LectureRecap[];
}

// ---------------- S6a Types (X1–X6) ----------------

export interface StudyBlock {
  ownerId: string;
  id: string;
  dateLocal: string; // YYYY-MM-DD
  startLocal: string; // "15:00"
  endLocal: string; // "16:30"
  durationMinutes: number;
  taskId?: string;
  courseId?: string;
  title: string;
  source: 'planner' | 'exam_prep' | 'manual';
  status: 'accepted' | 'completed';
  calendarEventId?: string;
  notes?: string;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export type FocusSessionMode = 'pomodoro_25_5' | 'deep_50_10' | 'custom';

export interface FocusSession {
  ownerId: string;
  id: string;
  taskId?: string;
  courseId?: string;
  title: string;
  mode: FocusSessionMode;
  plannedMinutes: number;
  actualMinutes: number;
  startedAtUtc: string;
  endedAtUtc: string;
  dateLocal: string; // YYYY-MM-DD
  notes?: string;
  schemaVersion: SchemaVersion;
}

export type TopicConfidence = 'low' | 'medium' | 'high';

export interface ExamPrepTopic {
  id: string;
  title: string;
  done: boolean;
  confidence: TopicConfidence;
  lastReviewedDateLocal?: string;
}

export interface ExamPrepPlan {
  ownerId: string;
  id: string; // matches academicEvent.id
  examEventId: string;
  courseId?: string;
  topics: ExamPrepTopic[];
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export interface GradeScaleBand {
  grade: string;
  minPct: number;
  points: number;
}

export interface GradeComponent {
  id: string;
  name: string;
  weightPct: number;
  maxScore: number;
  score: number | null;
}

export interface CourseGradeRecord {
  ownerId: string;
  id: string; // matches courseId
  courseId: string;
  credits: number;
  targetPct?: number;
  components: GradeComponent[];
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export type PersonalReminderRecurrence =
  | 'daily'
  | 'weekdays'
  | 'specific_weekdays'
  | 'every_n_days'
  | 'monthly_day';

export interface PersonalReminder {
  ownerId: string;
  id: string;
  title: string;
  timeLocal: string; // "09:00"
  recurrence: PersonalReminderRecurrence;
  weekdays?: number[]; // 0=Sun..6=Sat for 'specific_weekdays'
  intervalDays?: number; // for 'every_n_days'
  dayOfMonth?: number; // 1..31 for 'monthly_day'
  nextDueDateLocal: string; // YYYY-MM-DD
  snoozedUntilLocal?: string | null; // YYYY-MM-DD
  lastCompletedDateLocal?: string | null;
  completedDates: string[];
  active: boolean;
  calendarEventId?: string;
  notes?: string;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export interface CourseOfficeHour {
  dayOfWeek: number; // 0=Sun..6=Sat
  startLocal: string; // "15:00"
  endLocal: string; // "16:30"
  room?: string;
}

// ---------------- S6b Types (X10, Customization Pack, X9, X8, X7) ----------------

export interface DriveBackupFileMeta {
  fileId: string;
  name: string;
  createdTime: string;
  sizeBytes?: number;
}

export interface DriveBackupMeta {
  lastBackupAtUtc?: string;
  lastBackupFileId?: string;
  lastBackupFileName?: string;
  autoBackupEnabled: boolean;
  includeWhiteboardImagesInBackup: boolean;
  recentBackups: DriveBackupFileMeta[];
}

export type AccentPresetId = 'blue' | 'emerald' | 'violet' | 'amber' | 'rose' | 'sage';
export type UiTextSize = 'small' | 'normal' | 'large';
export type UiDensity = 'compact' | 'comfortable';
export type UiTimeFormat = '12h' | '24h';
export type WeekStartDay = 0 | 1; // 0 = Sun, 1 = Mon
export type TimetableDefaultView = 'week' | 'month' | 'semester';
export type PriorityPresetId = 'balanced' | 'deadline_heavy' | 'grade_heavy';
export type CourseIconId =
  | 'book'
  | 'code'
  | 'cpu'
  | 'flask'
  | 'calculator'
  | 'globe'
  | 'pen'
  | 'layers';

export type TodayCardId =
  | 'study_blocks'
  | 'habit_streak'
  | 'assignments'
  | 'reminders'
  | 'office_hours'
  | 'mess_today'
  | 'email_digest'
  | 'recovery_health'
  | 'money_budget';

export interface CourseStylePref {
  color?: string;
  icon?: CourseIconId;
}

/**
 * Single validated Firestore document at `users/{uid}/settings/uiPrefs`.
 */
export interface UiPrefs {
  ownerId: string;
  accentPreset: AccentPresetId;
  textSize: UiTextSize;
  density: UiDensity;
  timeFormat: UiTimeFormat;
  weekStartDay: WeekStartDay;
  courseStylesById: Record<string, CourseStylePref>;
  todayCardOrder: TodayCardId[];
  hiddenTodayCards: TodayCardId[];
  defaultTimetableView: TimetableDefaultView;
  defaultTimetableLayers: CalendarLayerPrefs;
  priorityPreset: PriorityPresetId;
  recentSearches: string[];
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export type SplitMode = 'equal' | 'exact' | 'percentage' | 'shares';

export interface SplitPerson {
  ownerId: string;
  id: string;
  name: string;
  upiId?: string;
  notes?: string;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export interface SplitShareEntry {
  personId: string;
  amountPaise: number; // integer paise (1 INR = 100 paise)
  percentage?: number;
  shareWeight?: number;
}

export interface SplitExpense {
  ownerId: string;
  id: string;
  title: string;
  totalPaise: number; // integer paise
  paidByPersonId: string;
  splitMode: SplitMode;
  shares: SplitShareEntry[];
  dateLocal: string; // YYYY-MM-DD
  category: string;
  linkedPaymentId?: string;
  notes?: string;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export interface SplitSettlement {
  ownerId: string;
  id: string;
  fromPersonId: string;
  toPersonId: string;
  amountPaise: number; // integer paise
  dateLocal: string; // YYYY-MM-DD
  linkedPaymentId?: string;
  notes?: string;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export interface WhiteboardNote {
  ownerId: string;
  id: string;
  title: string;
  courseId?: string;
  dateLocal: string; // YYYY-MM-DD
  extractedText: string;
  keyPoints: string[];
  /** Compressed JPEG/WebP data URL (~1600px max edge); omitted from backup unless "include images" checked. */
  imageDataUrl?: string;
  imageSizeBytes: number;
  imageWidth?: number;
  imageHeight?: number;
  extractedByAi: boolean;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

export interface LectureRecapTaskDraft {
  title: string;
  dueDateHint?: string | null;
  effort?: TaskEffort;
  accepted?: boolean;
}

export interface LectureRecap {
  ownerId: string;
  id: string;
  title: string;
  courseId?: string;
  dateLocal: string; // YYYY-MM-DD
  durationSeconds: number;
  summaryBullets: string[];
  keyTerms: string[];
  examHints: string[];
  extractedTasks: LectureRecapTaskDraft[];
  audioKept: boolean;
  audioDataUrl?: string; // Only kept when user explicitly opts into "keep audio"
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}



// ---------------------------------------------------------------------------
// Phase B: bounded Firestore-backed Google sync (mail, classroomPosts, syncState)
// ---------------------------------------------------------------------------

export type SyncSourceKind = 'gmail' | 'classroom' | 'calendar';

/**
 * Resumable cursor for one sync source. Stored under users/{uid}/syncState/doc.
 * `historyId` is the Gmail historyId watermark; `watermarkIso` is the
 * updateTime/creationTime high-water mark for Classroom; `pageToken` lets a
 * capped run resume mid-pagination instead of restarting.
 */
/** Per-run sync statistics persisted on the cursor for the Coverage Report. */
export interface SyncRunStats {
  atUtc: string;
  // gmail
  added?: number;
  deleted?: number;
  written?: number;
  skippedOtp?: number;
  skippedBulk?: number;
  skippedNonWhitelist?: number;
  /** Listed messages whose metadata fetch failed non-fatally (deleted/invalid). */
  metaFailed?: number;
  /** Gmail's own resultSizeEstimate for the synced window query. */
  gmailEstimate?: number;
  // classroom
  fetched?: number;
  coursesSynced?: number;
  coursesFailed?: number;
  perCourseFetched?: Record<string, number>;
  excludedCourses?: Array<{ id: string; name: string }>;
  /** Every course courses.list returned last run, grouped client-side by state. */
  coursesSeen?: Array<{ id: string; name: string; section?: string; state: string }>;
}

export interface SyncCursor {
  historyId?: string;
  watermarkIso?: string;
  pageToken?: string | null;
  /** Which sub-step a persisted pageToken belongs to ('list' | 'history' | 'posts'). */
  phase?: string;
  /** True once a full (non-incremental) pass has completed for this source. */
  backfillComplete?: boolean;
  lastSyncStartedAtUtc?: string;
  lastSyncCompletedAtUtc?: string;
  /** Per-sub-source watermarks, e.g. `classroom` cursor → { courseId: updateTime }. */
  watermarks?: Record<string, string>;
  /** Stats of the most recent run for this source (Coverage Report). */
  lastRunStats?: SyncRunStats;
  /** Consecutive failure count; drives exponential backoff. */
  failCount: number;
  backoffUntilUtc?: string;
  lastError?: string;
}

export type SyncRunMode = 'backfill' | 'incremental' | 'resume';

/** Estimated Firestore usage for one local day (Spark-plan meter). */
export interface SyncUsageDaily {
  /** Local date key (YYYY-MM-DD in profile timezone). */
  date: string;
  reads: number;
  writes: number;
}

export interface SyncStateDoc {
  ownerId: string;
  /** Keyed by source: 'gmail', 'calendar', or `classroom:${courseId}`. */
  cursors: Record<string, SyncCursor>;
  /** Estimated Firestore reads/writes today (reset when `date` rolls over). */
  usage?: SyncUsageDaily;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

/** One stored Gmail message under users/{uid}/mail/{gmailMessageId}. */
export interface MailMessageDoc {
  ownerId: string;
  /** Gmail message id (doc id). */
  id: string;
  threadId?: string;
  from: string;
  fromEmail?: string;
  fromDomain?: string;
  subject: string;
  snippet: string;
  receivedAtUtc: string;
  labelIds: string[];
  /** Whitelisted / college-domain / professor senders only. */
  whitelisted: boolean;
  senderCategory: CollegeEmailDigestItem['senderCategory'];
  bulkSkippedReason?: string;
  /** B3: rules-vs-AI classification outcome. */
  classification?: 'rule' | 'ai' | 'skipped';
  classificationReason?: string;
  /** B3: AI batch verdict (only when classification === 'ai'). */
  aiCategory?: EmailDigestCategory;
  aiActionable?: boolean;
  aiConfidence?: ConfidenceLevel;
  aiClassifiedAtUtc?: string;
  /** B4: set when the user opens the message in the Mail screen. */
  openedAtUtc?: string;
  /** Soft-deleted upstream (trashed/archived out of query) — kept for audit. */
  removedAtUtc?: string;
  firstSeenAtUtc: string;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}

/** One stored Classroom stream item under users/{uid}/classroomPosts/{id}. */
export interface ClassroomPostDoc {
  ownerId: string;
  /** `${courseId}:${announcementId}` or coursework id — doc id. */
  id: string;
  courseId: string;
  courseName: string;
  kind: 'announcement' | 'courseWork';
  text: string;
  title?: string;
  dueDate?: string;
  maxPoints?: number;
  creationTime?: string;
  updateTime: string;
  alternateLink?: string;
  topicId?: string;
  materials?: ClassroomAnnouncement['materials'];
  /** Submission state for coursework, when known. */
  submissionState?: ClassroomSubmissionState;
  removedAtUtc?: string;
  firstSeenAtUtc: string;
  updatedAtUtc: string;
  schemaVersion: SchemaVersion;
}
