import type {
  AcademicEvent,
  AcademicTerm,
  ActiveFocusTimer,
  ActiveRestTimer,
  ActiveWorkoutSession,
  AttendanceLog,
  CollegeEmailDigestItem,
  CommandHistoryEntry,
  Course,
  DailyHabit,
  DailyMetric,
  DayOrderOverride,
  GoogleCalendarEvent,
  GymDay,
  HubTab,
  MessSchedule,
  PaymentItem,
  PaymentReviewItem,
  RecurringDue,
  TaskItem,
  UserProfile,
  WorkoutLog,
} from '../types/cadence';

export type ActionRiskLevel = 'low' | 'medium' | 'high';

export type ActionName =
  | 'profile.update'
  | 'academicTerm.update'
  | 'course.save'
  | 'course.delete'
  | 'attendance.setStatus'
  | 'task.save'
  | 'task.delete'
  | 'task.markOpened'
  | 'academicEvent.save'
  | 'academicEvent.delete'
  | 'dayOrderOverride.save'
  | 'dayOrderOverride.delete'
  | 'workoutLog.save'
  | 'workoutLog.delete'
  | 'messSchedule.save'
  | 'gymDay.save'
  | 'payment.save'
  | 'payment.delete'
  | 'paymentReview.add'
  | 'paymentReview.approve'
  | 'paymentReview.dismiss'
  | 'recurringDue.save'
  | 'recurringDue.delete'
  | 'dailyMetric.save'
  | 'habit.save'
  | 'habit.toggle'
  | 'habit.setAllForDate'
  | 'habit.delete'
  | 'email.markOpened'
  | 'calendarEvent.linkCourse'
  | 'sampleData.loadWeek'
  | 'sampleData.clear'
  | 'navigateTo'
  | 'setLayer'
  | 'startRestTimer'
  | 'startFocusTimer'
  | 'skipMeal'
  | 'logWater'
  | 'logProtein'
  | 'startWorkout'
  | 'logWorkoutSet'
  | 'finishWorkout';

export interface CadenceStateSnapshot {
  ownerId: string;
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
  activeTab?: HubTab;
  subtabHint?: string;
  activeRestTimer?: ActiveRestTimer | null;
  activeFocusTimer?: ActiveFocusTimer | null;
  activeWorkout?: ActiveWorkoutSession | null;
  commandHistory?: CommandHistoryEntry[];
}

export interface ActionExecutionContext {
  getState: () => CadenceStateSnapshot;
  applyPatch: (patch: Partial<CadenceStateSnapshot>) => void;
  persistDoc: (collectionName: string, docId: string, data: Record<string, unknown>) => Promise<void>;
  deleteDoc: (collectionName: string, docId: string) => Promise<void>;
  persistHabitsBatch?: (habits: DailyHabit[]) => Promise<void>;
  now?: () => Date;
}

export interface ActionJsonSchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  description?: string;
  enum?: string[];
  nullable?: boolean;
}

export interface ActionJsonSchema {
  type: 'object';
  properties: Record<string, ActionJsonSchemaProperty>;
  required?: string[];
}

export type SchemaValidationResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface ActionSchema<T> {
  jsonSchema: ActionJsonSchema;
  validate: (input: unknown) => SchemaValidationResult<T>;
}

export interface ActionDefinition<
  TName extends ActionName = ActionName,
  TInput = unknown,
  TResult = unknown,
> {
  name: TName;
  description: string;
  riskLevel: ActionRiskLevel;
  schema: ActionSchema<TInput>;
  summarize: (input: TInput, state: CadenceStateSnapshot) => string;
  execute: (
    input: TInput,
    ctx: ActionExecutionContext
  ) => Promise<{
    result: TResult;
    undo: () => Promise<void>;
  }>;
}

export interface UndoEntry {
  id: string;
  actionName: ActionName;
  summary: string;
  riskLevel: ActionRiskLevel;
  executedAtUtc: string;
  undo: () => Promise<void>;
}

export interface UndoEntrySummary {
  id: string;
  actionName: ActionName;
  summary: string;
  riskLevel: ActionRiskLevel;
  executedAtUtc: string;
}

export type ActionDispatchResult<TResult = unknown> =
  | {
      ok: true;
      actionName: ActionName;
      summary: string;
      riskLevel: ActionRiskLevel;
      result: TResult;
      undoEntryId: string;
    }
  | {
      ok: false;
      actionName: string;
      error: string;
    };

export type UndoResult =
  | {
      ok: true;
      actionName: ActionName;
      summary: string;
    }
  | {
      ok: false;
      error: string;
    };

export interface ActionMetadata {
  name: ActionName;
  description: string;
  riskLevel: ActionRiskLevel;
  jsonSchema: ActionJsonSchema;
}
