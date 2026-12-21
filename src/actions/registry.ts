import { CURATED_EXERCISES } from '../data/exercises';
import { createSampleCampusData } from '../data/sampleCampus';
import { buildAttendanceLogId } from '../lib/attendance';
import { addDaysToLocalDate, dayOfWeekForLocalDate, getLocalDateParts, isValidCalendarDate } from '../lib/dates';
import { buildAcceptedEntityFromEmail, type EmailReviewEdits } from '../lib/emailDigest';
import { detectExercisePR, lbToKg } from '../lib/gymEngine';
import { setHabitDateCompletion, toggleHabitDate } from '../lib/habits';
import { buildPaymentFromReviewItem, learnMerchantCategory } from '../lib/payments';
import { computeNextReminderDateLocal } from '../lib/personalReminders';
import { getNextWorkoutSessionIndex } from '../lib/semesterCalendar';
import { createDefaultUiPrefs, validateUiPrefs } from '../lib/uiPrefs';
import { prepareLectureRecapForSave } from '../lib/lectureRecap';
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
  type CalendarLayerPrefs,
  type Course,
  type CourseGradeRecord,
  type CourseOfficeHour,
  type DailyHabit,
  type DailyMetric,
  type DayOrderOverride,
  type DriveBackupMeta,
  type EmailReviewItem,
  type ExamPrepPlan,
  type FocusSession,
  type GymDay,
  type HubTab,
  type LectureRecap,
  type MealType,
  type MessSchedule,
  type PaymentItem,
  type PaymentReviewItem,
  type PersonalReminder,
  type RecurringDue,
  type SplitExpense,
  type SplitPerson,
  type SplitSettlement,
  type StudyBlock,
  type Supplement,
  type TaskItem,
  type UiPrefs,
  type UserProfile,
  type WhiteboardNote,
  type WorkoutLog,
  type WorkoutLogExercise,
} from '../types/cadence';
import type {
  ActionDefinition,
  ActionDispatchResult,
  ActionExecutionContext,
  ActionMetadata,
  ActionName,
  CadenceStateSnapshot,
  SchemaValidationResult,
  UndoResult,
} from './types';
import { ActionUndoStack } from './undoStack';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function validateRecordInput<T>(
  input: unknown,
  label: string,
  check?: (obj: Record<string, unknown>) => string | null
): SchemaValidationResult<T> {
  if (!isPlainObject(input)) {
    return { ok: false, error: `${label} input must be an object.` };
  }
  if (check) {
    const err = check(input);
    if (err) return { ok: false, error: err };
  }
  return { ok: true, data: input as T };
}

function upsertById<T extends { id: string }>(items: T[], next: T, prepend = false): T[] {
  const idx = items.findIndex((x) => x.id === next.id);
  if (idx >= 0) {
    const copy = [...items];
    copy[idx] = next;
    return copy;
  }
  return prepend ? [next, ...items] : [...items, next];
}

function getNowIso(ctx: ActionExecutionContext): string {
  return (ctx.now ? ctx.now() : new Date()).toISOString();
}

export interface ActionInputMap {
  'profile.update': { patch: Partial<UserProfile> };
  'academicTerm.update': { patch: Partial<AcademicTerm> };
  'course.save': { course: Course };
  'course.delete': { courseId: string };
  'attendance.setStatus': {
    courseId: string;
    blockId: string;
    dateLocal: string;
    status: AttendanceStatus | null;
  };
  'task.save': { task: TaskItem };
  'task.delete': { taskId: string };
  'task.markOpened': { taskId: string };
  'academicEvent.save': { event: AcademicEvent };
  'academicEvent.delete': { eventId: string };
  'dayOrderOverride.save': { override: DayOrderOverride };
  'dayOrderOverride.delete': { dateLocal: string };
  'workoutLog.save': { log: WorkoutLog };
  'workoutLog.delete': { logId: string };
  'messSchedule.save': { mess: MessSchedule };
  'gymDay.save': { day: GymDay };
  'supplements.save': { supplements: Supplement[] };
  'payment.save': { payment: PaymentItem };
  'payment.delete': { paymentId: string };
  'paymentReview.add': { item: PaymentReviewItem };
  'paymentReview.approve': { id: string };
  'paymentReview.dismiss': { id: string };
  'recurringDue.save': { due: RecurringDue };
  'recurringDue.delete': { dueId: string };
  'dailyMetric.save': {
    patch: Partial<DailyMetric> & { dateLocal: string; source: DailyMetric['source'] };
  };
  'habit.save': { habit: DailyHabit };
  'habit.toggle': { habitId: string; dateLocal: string };
  'habit.setAllForDate': { dateLocal: string; completed: boolean };
  'habit.delete': { habitId: string };
  'email.markOpened': { emailId: string };
  'calendarEvent.linkCourse': { eventId: string; courseId: string };
  'sampleData.loadWeek': Record<string, never>;
  'sampleData.clear': Record<string, never>;
  navigateTo: { tab: HubTab; subtab?: string };
  setLayer: { layer: keyof CalendarLayerPrefs; enabled: boolean };
  startRestTimer: { seconds: number; label?: string };
  startFocusTimer: { minutes: number; label?: string };
  skipMeal: { dateLocal: string; mealType?: MealType };
  logWater: { liters?: number; ml?: number; dateLocal?: string };
  logProtein: { grams: number; dateLocal?: string };
  startWorkout: { dayOfWeek?: number; focusTitle?: string; exercises?: WorkoutLogExercise[] };
  logWorkoutSet: {
    exerciseId?: string;
    exerciseName?: string;
    reps: string | number;
    weightKg: number;
    unit?: 'kg' | 'lb';
    sets?: number;
  };
  finishWorkout: {
    durationMinutes?: number;
    notes?: string;
    dateLocal?: string;
    exercises?: WorkoutLogExercise[];
    focusTitle?: string;
    dayOfWeek?: number;
  };
  acceptEmailItem: { id: string; edits?: EmailReviewEdits };
  dismissEmailItem: { id: string };
  acceptTransaction: {
    id: string;
    edits?: {
      amount?: number;
      merchant?: string;
      category?: string;
      paymentMethod?: PaymentItem['paymentMethod'];
    };
  };
  dismissTransaction: { id: string };
  // S6a (X1–X6)
  'studyBlock.save': { block: StudyBlock };
  'studyBlock.delete': { blockId: string };
  'focusSession.log': { session: FocusSession };
  'focusSession.delete': { sessionId: string };
  'examPrep.save': { plan: ExamPrepPlan };
  'courseGrade.save': { record: CourseGradeRecord };
  'personalReminder.save': { reminder: PersonalReminder };
  'personalReminder.complete': { reminderId: string; dateLocal?: string };
  'personalReminder.snooze': { reminderId: string; days?: number; untilDateLocal?: string };
  'personalReminder.delete': { reminderId: string };
  'course.updateContact': {
    courseId: string;
    professor?: string;
    professorEmail?: string;
    professorPhone?: string;
    emailSubjectTemplate?: string;
    officeHours?: CourseOfficeHour[];
  };
  // S6b (X10, Customization Pack, X9, X8, X7)
  'driveBackup.recordMeta': { meta: Partial<DriveBackupMeta> };
  'uiPrefs.update': { patch: Partial<UiPrefs> };
  'uiPrefs.reset': Record<string, never>;
  'billSplit.savePerson': { person: SplitPerson };
  'billSplit.saveExpense': { expense: SplitExpense };
  'billSplit.deleteExpense': { expenseId: string };
  'billSplit.recordSettlement': { settlement: SplitSettlement };
  'whiteboardNote.save': { note: WhiteboardNote };
  'whiteboardNote.delete': { noteId: string };
  'lectureRecap.save': { recap: LectureRecap; keepAudio?: boolean };
  'lectureRecap.delete': { recapId: string };
}

const VALID_ATTENDANCE_STATUSES = new Set<string>(['attended', 'missed', 'cancelled']);
const VALID_HUB_TABS = new Set<string>(['today', 'timetable', 'tasks', 'gym_mess', 'life']);
const VALID_CALENDAR_LAYERS = new Set<string>(Object.keys(DEFAULT_CALENDAR_LAYER_PREFS));
const VALID_MEAL_TYPES = new Set<string>(['Breakfast', 'Lunch', 'Snacks', 'Dinner']);

export const ACTION_REGISTRY: {
  [K in ActionName]: ActionDefinition<K, ActionInputMap[K], unknown>;
} = {
  'profile.update': {
    name: 'profile.update',
    description: 'Update user profile preferences such as theme, timezone, target attendance, or notification toggles.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { patch: { type: 'object', description: 'Partial UserProfile fields to update.' } },
        required: ['patch'],
      },
      validate: (input) =>
        validateRecordInput(input, 'profile.update', (obj) =>
          isPlainObject(obj.patch) ? null : 'patch must be an object.'
        ),
    },
    summarize: (input) => {
      const keys = Object.keys(input.patch);
      return keys.length > 0 ? `Update profile (${keys.slice(0, 3).join(', ')})` : 'Update profile';
    },
    execute: async ({ patch }, ctx) => {
      const prev = ctx.getState().profile;
      const ownerId = ctx.getState().ownerId;
      const next: UserProfile = {
        ...prev,
        ...patch,
        ownerId,
        schemaVersion: SCHEMA_VERSION,
        updatedAtUtc: getNowIso(ctx),
      };
      ctx.applyPatch({ profile: next });
      await ctx.persistDoc('settings', 'profile', next as unknown as Record<string, unknown>);
      return {
        result: next,
        undo: async () => {
          ctx.applyPatch({ profile: prev });
          await ctx.persistDoc('settings', 'profile', prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'academicTerm.update': {
    name: 'academicTerm.update',
    description: 'Update academic semester start and end dates.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { patch: { type: 'object', description: 'Partial AcademicTerm fields.' } },
        required: ['patch'],
      },
      validate: (input) =>
        validateRecordInput(input, 'academicTerm.update', (obj) => {
          if (!isPlainObject(obj.patch)) return 'patch must be an object.';
          const start = obj.patch.semesterStartDate;
          const end = obj.patch.semesterEndDate;
          if (start !== undefined && (typeof start !== 'string' || !isValidCalendarDate(start))) {
            return 'semesterStartDate must be a valid YYYY-MM-DD calendar date.';
          }
          if (end !== undefined && (typeof end !== 'string' || !isValidCalendarDate(end))) {
            return 'semesterEndDate must be a valid YYYY-MM-DD calendar date.';
          }
          return null;
        }),
    },
    summarize: () => 'Update semester dates',
    execute: async ({ patch }, ctx) => {
      const prev = ctx.getState().academicTerm;
      const ownerId = ctx.getState().ownerId;
      const next: AcademicTerm = {
        ...prev,
        ...patch,
        ownerId,
        schemaVersion: SCHEMA_VERSION,
        updatedAtUtc: getNowIso(ctx),
      };
      ctx.applyPatch({ academicTerm: next });
      await ctx.persistDoc('settings', 'academicTerm', next as unknown as Record<string, unknown>);
      return {
        result: next,
        undo: async () => {
          ctx.applyPatch({ academicTerm: prev });
          await ctx.persistDoc('settings', 'academicTerm', prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'course.save': {
    name: 'course.save',
    description: 'Create or update a course and its weekly schedule blocks.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { course: { type: 'object', description: 'Course record to upsert.' } },
        required: ['course'],
      },
      validate: (input) =>
        validateRecordInput(input, 'course.save', (obj) => {
          if (!isPlainObject(obj.course)) return 'course must be an object.';
          if (!isNonEmptyString(obj.course.id)) return 'course.id is required.';
          if (!isNonEmptyString(obj.course.code)) return 'course.code is required.';
          if (!isNonEmptyString(obj.course.name)) return 'course.name is required.';
          return null;
        }),
    },
    summarize: ({ course }, state) => {
      const exists = state.courses.some((c) => c.id === course.id);
      return `${exists ? 'Update' : 'Add'} course ${course.code} (${course.name})`;
    },
    execute: async ({ course }, ctx) => {
      const state = ctx.getState();
      const prevList = state.courses;
      const existing = prevList.find((c) => c.id === course.id) ?? null;
      const normalized: Course = {
        ...course,
        ownerId: state.ownerId,
        schemaVersion: SCHEMA_VERSION,
        updatedAtUtc: getNowIso(ctx),
      };
      ctx.applyPatch({ courses: upsertById(prevList, normalized) });
      await ctx.persistDoc('courses', normalized.id, normalized as unknown as Record<string, unknown>);
      return {
        result: normalized,
        undo: async () => {
          const latest = ctx.getState().courses;
          if (existing) {
            ctx.applyPatch({ courses: upsertById(latest, existing) });
            await ctx.persistDoc('courses', existing.id, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ courses: latest.filter((c) => c.id !== normalized.id) });
            await ctx.deleteDoc('courses', normalized.id);
          }
        },
      };
    },
  },

  'course.delete': {
    name: 'course.delete',
    description: 'Delete a course from the timetable.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { courseId: { type: 'string', description: 'Course ID to delete.' } },
        required: ['courseId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'course.delete', (obj) =>
          isNonEmptyString(obj.courseId) ? null : 'courseId is required.'
        ),
    },
    summarize: ({ courseId }, state) => {
      const found = state.courses.find((c) => c.id === courseId);
      return found ? `Delete course ${found.code} (${found.name})` : `Delete course ${courseId}`;
    },
    execute: async ({ courseId }, ctx) => {
      const prevList = ctx.getState().courses;
      const existing = prevList.find((c) => c.id === courseId) ?? null;
      ctx.applyPatch({ courses: prevList.filter((c) => c.id !== courseId) });
      await ctx.deleteDoc('courses', courseId);
      return {
        result: { deletedId: courseId },
        undo: async () => {
          if (!existing) return;
          ctx.applyPatch({ courses: upsertById(ctx.getState().courses, existing) });
          await ctx.persistDoc('courses', existing.id, existing as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'attendance.setStatus': {
    name: 'attendance.setStatus',
    description: 'Mark a class block attended, missed, cancelled, or clear its log.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          courseId: { type: 'string' },
          blockId: { type: 'string' },
          dateLocal: { type: 'string', description: 'YYYY-MM-DD local date' },
          status: { type: 'string', enum: ['attended', 'missed', 'cancelled'], nullable: true },
        },
        required: ['courseId', 'blockId', 'dateLocal', 'status'],
      },
      validate: (input) =>
        validateRecordInput(input, 'attendance.setStatus', (obj) => {
          if (!isNonEmptyString(obj.courseId)) return 'courseId is required.';
          if (!isNonEmptyString(obj.blockId)) return 'blockId is required.';
          if (typeof obj.dateLocal !== 'string' || !isValidCalendarDate(obj.dateLocal)) {
            return 'dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          if (obj.status !== null && (typeof obj.status !== 'string' || !VALID_ATTENDANCE_STATUSES.has(obj.status))) {
            return 'status must be attended, missed, cancelled, or null.';
          }
          return null;
        }),
    },
    summarize: ({ courseId, dateLocal, status }, state) => {
      const c = state.courses.find((x) => x.id === courseId);
      const label = c ? c.code : courseId;
      return status ? `Mark ${label} ${status} on ${dateLocal}` : `Clear ${label} attendance on ${dateLocal}`;
    },
    execute: async ({ courseId, blockId, dateLocal, status }, ctx) => {
      const state = ctx.getState();
      const id = buildAttendanceLogId(courseId, blockId, dateLocal);
      const existing = state.attendanceLogs.find((l) => l.id === id) ?? null;

      if (status === null) {
        ctx.applyPatch({ attendanceLogs: state.attendanceLogs.filter((l) => l.id !== id) });
        await ctx.deleteDoc('attendanceLogs', id);
      } else {
        const log: AttendanceLog = {
          ownerId: state.ownerId,
          id,
          courseId,
          blockId,
          dateLocal,
          status,
          updatedAtUtc: getNowIso(ctx),
          schemaVersion: SCHEMA_VERSION,
        };
        ctx.applyPatch({
          attendanceLogs: [...state.attendanceLogs.filter((l) => l.id !== id), log],
        });
        await ctx.persistDoc('attendanceLogs', id, log as unknown as Record<string, unknown>);
      }

      return {
        result: { id, status },
        undo: async () => {
          const latest = ctx.getState().attendanceLogs;
          if (existing) {
            ctx.applyPatch({ attendanceLogs: [...latest.filter((l) => l.id !== id), existing] });
            await ctx.persistDoc('attendanceLogs', id, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ attendanceLogs: latest.filter((l) => l.id !== id) });
            await ctx.deleteDoc('attendanceLogs', id);
          }
        },
      };
    },
  },

  'task.save': {
    name: 'task.save',
    description: 'Create or update a homework task or assignment.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { task: { type: 'object', description: 'TaskItem record to save.' } },
        required: ['task'],
      },
      validate: (input) =>
        validateRecordInput(input, 'task.save', (obj) => {
          if (!isPlainObject(obj.task)) return 'task must be an object.';
          if (!isNonEmptyString(obj.task.id)) return 'task.id is required.';
          if (!isNonEmptyString(obj.task.title)) return 'task.title is required.';
          return null;
        }),
    },
    summarize: ({ task }, state) => {
      const existing = state.tasks.find((t) => t.id === task.id);
      if (existing && existing.completed !== task.completed) {
        return `${task.completed ? 'Complete' : 'Reopen'} task "${task.title}"`;
      }
      return `${existing ? 'Update' : 'Add'} task "${task.title}"`;
    },
    execute: async ({ task }, ctx) => {
      const state = ctx.getState();
      const existing = state.tasks.find((t) => t.id === task.id) ?? null;
      const nowIso = getNowIso(ctx);
      const normalized: TaskItem = {
        ...task,
        ownerId: state.ownerId,
        archived: task.archived ?? false,
        isSample: task.isSample ?? false,
        firstSeenAt: task.firstSeenAt ?? nowIso,
        schemaVersion: SCHEMA_VERSION,
        updatedAtUtc: nowIso,
      };
      ctx.applyPatch({ tasks: upsertById(state.tasks, normalized, true) });
      await ctx.persistDoc('tasks', normalized.id, normalized as unknown as Record<string, unknown>);
      return {
        result: normalized,
        undo: async () => {
          const latest = ctx.getState().tasks;
          if (existing) {
            ctx.applyPatch({ tasks: upsertById(latest, existing, true) });
            await ctx.persistDoc('tasks', existing.id, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ tasks: latest.filter((t) => t.id !== normalized.id) });
            await ctx.deleteDoc('tasks', normalized.id);
          }
        },
      };
    },
  },

  'task.delete': {
    name: 'task.delete',
    description: 'Delete a task by ID.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        required: ['taskId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'task.delete', (obj) =>
          isNonEmptyString(obj.taskId) ? null : 'taskId is required.'
        ),
    },
    summarize: ({ taskId }, state) => {
      const existing = state.tasks.find((t) => t.id === taskId);
      return existing ? `Delete task "${existing.title}"` : `Delete task ${taskId}`;
    },
    execute: async ({ taskId }, ctx) => {
      const state = ctx.getState();
      const existing = state.tasks.find((t) => t.id === taskId) ?? null;
      // Bug A: tombstone classroom-sourced deletions so re-sync cannot resurrect them.
      if (existing?.source === 'classroom' && existing.externalId) {
        const nextDeleted = [
          ...new Set([...(state.profile.deletedClassroomExternalIds ?? []), existing.externalId]),
        ];
        await ctx.persistDoc('settings', 'profile', {
          ...state.profile,
          deletedClassroomExternalIds: nextDeleted,
          updatedAtUtc: new Date().toISOString(),
        });
      }
      ctx.applyPatch({ tasks: state.tasks.filter((t) => t.id !== taskId) });
      await ctx.deleteDoc('tasks', taskId);
      return {
        result: { deletedId: taskId },
        undo: async () => {
          if (!existing) return;
          // Undo removes the tombstone so the restored task can re-sync normally.
          if (existing.source === 'classroom' && existing.externalId) {
            const nextDeleted = (state.profile.deletedClassroomExternalIds ?? []).filter(
              (id) => id !== existing.externalId
            );
            await ctx.persistDoc('settings', 'profile', {
              ...state.profile,
              deletedClassroomExternalIds: nextDeleted,
              updatedAtUtc: new Date().toISOString(),
            });
          }
          ctx.applyPatch({ tasks: upsertById(ctx.getState().tasks, existing, true) });
          await ctx.persistDoc('tasks', existing.id, existing as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'task.markOpened': {
    name: 'task.markOpened',
    description: 'Mark a task as opened so its New badge clears.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        required: ['taskId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'task.markOpened', (obj) =>
          isNonEmptyString(obj.taskId) ? null : 'taskId is required.'
        ),
    },
    summarize: ({ taskId }, state) => {
      const existing = state.tasks.find((t) => t.id === taskId);
      return existing ? `Mark "${existing.title}" opened` : `Mark task ${taskId} opened`;
    },
    execute: async ({ taskId }, ctx) => {
      const state = ctx.getState();
      const target = state.tasks.find((t) => t.id === taskId) ?? null;
      if (!target || target.openedAt) {
        return {
          result: target,
          undo: async () => {},
        };
      }
      const nowIso = getNowIso(ctx);
      const updated: TaskItem = {
        ...target,
        ownerId: state.ownerId,
        openedAt: nowIso,
        updatedAtUtc: nowIso,
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ tasks: upsertById(state.tasks, updated, true) });
      await ctx.persistDoc('tasks', updated.id, updated as unknown as Record<string, unknown>);
      return {
        result: updated,
        undo: async () => {
          ctx.applyPatch({ tasks: upsertById(ctx.getState().tasks, target, true) });
          await ctx.persistDoc('tasks', target.id, target as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'academicEvent.save': {
    name: 'academicEvent.save',
    description: 'Create or update an academic event (holiday, exam, exam week, break, or campus event).',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { event: { type: 'object', description: 'AcademicEvent record.' } },
        required: ['event'],
      },
      validate: (input) =>
        validateRecordInput(input, 'academicEvent.save', (obj) => {
          if (!isPlainObject(obj.event)) return 'event must be an object.';
          if (!isNonEmptyString(obj.event.id)) return 'event.id is required.';
          if (!isNonEmptyString(obj.event.title)) return 'event.title is required.';
          if (typeof obj.event.startDate !== 'string' || !isValidCalendarDate(obj.event.startDate)) {
            return 'event.startDate must be a valid YYYY-MM-DD calendar date.';
          }
          if (typeof obj.event.endDate !== 'string' || !isValidCalendarDate(obj.event.endDate)) {
            return 'event.endDate must be a valid YYYY-MM-DD calendar date.';
          }
          return null;
        }),
    },
    summarize: ({ event }, state) => {
      const exists = state.academicEvents.some((e) => e.id === event.id);
      return `${exists ? 'Update' : 'Add'} ${event.type} "${event.title}" (${event.startDate})`;
    },
    execute: async ({ event }, ctx) => {
      const state = ctx.getState();
      const existing = state.academicEvents.find((e) => e.id === event.id) ?? null;
      const normalized: AcademicEvent = {
        ...event,
        ownerId: state.ownerId,
        endDate: event.endDate < event.startDate ? event.startDate : event.endDate,
        confirmed: event.confirmed ?? event.confidence === 'high',
        isSample: event.isSample ?? false,
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ academicEvents: upsertById(state.academicEvents, normalized) });
      await ctx.persistDoc('academicEvents', normalized.id, normalized as unknown as Record<string, unknown>);
      return {
        result: normalized,
        undo: async () => {
          const latest = ctx.getState().academicEvents;
          if (existing) {
            ctx.applyPatch({ academicEvents: upsertById(latest, existing) });
            await ctx.persistDoc('academicEvents', existing.id, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ academicEvents: latest.filter((e) => e.id !== normalized.id) });
            await ctx.deleteDoc('academicEvents', normalized.id);
          }
        },
      };
    },
  },

  'academicEvent.delete': {
    name: 'academicEvent.delete',
    description: 'Delete an academic calendar event.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { eventId: { type: 'string' } },
        required: ['eventId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'academicEvent.delete', (obj) =>
          isNonEmptyString(obj.eventId) ? null : 'eventId is required.'
        ),
    },
    summarize: ({ eventId }, state) => {
      const existing = state.academicEvents.find((e) => e.id === eventId);
      return existing ? `Delete event "${existing.title}"` : `Delete event ${eventId}`;
    },
    execute: async ({ eventId }, ctx) => {
      const state = ctx.getState();
      const existing = state.academicEvents.find((e) => e.id === eventId) ?? null;
      ctx.applyPatch({ academicEvents: state.academicEvents.filter((e) => e.id !== eventId) });
      await ctx.deleteDoc('academicEvents', eventId);
      return {
        result: { deletedId: eventId },
        undo: async () => {
          if (!existing) return;
          ctx.applyPatch({ academicEvents: upsertById(ctx.getState().academicEvents, existing) });
          await ctx.persistDoc('academicEvents', existing.id, existing as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'dayOrderOverride.save': {
    name: 'dayOrderOverride.save',
    description: 'Set a day-order override (e.g. Saturday follows Tuesday timetable).',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { override: { type: 'object' } },
        required: ['override'],
      },
      validate: (input) =>
        validateRecordInput(input, 'dayOrderOverride.save', (obj) => {
          if (!isPlainObject(obj.override)) return 'override must be an object.';
          if (typeof obj.override.dateLocal !== 'string' || !isValidCalendarDate(obj.override.dateLocal)) {
            return 'override.dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          return null;
        }),
    },
    summarize: ({ override }) => `Set day-order override for ${override.dateLocal}`,
    execute: async ({ override }, ctx) => {
      const state = ctx.getState();
      const existing = state.dayOrderOverrides.find((o) => o.dateLocal === override.dateLocal) ?? null;
      const normalized: DayOrderOverride = {
        ...override,
        ownerId: state.ownerId,
        confirmed: override.confirmed ?? override.confidence === 'high',
        isSample: override.isSample ?? false,
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      const nextList = [
        ...state.dayOrderOverrides.filter((o) => o.dateLocal !== normalized.dateLocal),
        normalized,
      ].sort((a, b) => a.dateLocal.localeCompare(b.dateLocal));
      ctx.applyPatch({ dayOrderOverrides: nextList });
      await ctx.persistDoc('dayOrderOverrides', normalized.dateLocal, normalized as unknown as Record<string, unknown>);
      return {
        result: normalized,
        undo: async () => {
          const latest = ctx.getState().dayOrderOverrides.filter((o) => o.dateLocal !== normalized.dateLocal);
          if (existing) {
            ctx.applyPatch({
              dayOrderOverrides: [...latest, existing].sort((a, b) => a.dateLocal.localeCompare(b.dateLocal)),
            });
            await ctx.persistDoc('dayOrderOverrides', existing.dateLocal, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ dayOrderOverrides: latest });
            await ctx.deleteDoc('dayOrderOverrides', normalized.dateLocal);
          }
        },
      };
    },
  },

  'dayOrderOverride.delete': {
    name: 'dayOrderOverride.delete',
    description: 'Remove a day-order override for a specific date.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { dateLocal: { type: 'string' } },
        required: ['dateLocal'],
      },
      validate: (input) =>
        validateRecordInput(input, 'dayOrderOverride.delete', (obj) =>
          typeof obj.dateLocal === 'string' && isValidCalendarDate(obj.dateLocal)
            ? null
            : 'dateLocal must be a valid YYYY-MM-DD calendar date.'
        ),
    },
    summarize: ({ dateLocal }) => `Remove day-order override on ${dateLocal}`,
    execute: async ({ dateLocal }, ctx) => {
      const state = ctx.getState();
      const existing = state.dayOrderOverrides.find((o) => o.dateLocal === dateLocal) ?? null;
      ctx.applyPatch({ dayOrderOverrides: state.dayOrderOverrides.filter((o) => o.dateLocal !== dateLocal) });
      await ctx.deleteDoc('dayOrderOverrides', dateLocal);
      return {
        result: { deletedDateLocal: dateLocal },
        undo: async () => {
          if (!existing) return;
          const next = [
            ...ctx.getState().dayOrderOverrides.filter((o) => o.dateLocal !== existing.dateLocal),
            existing,
          ].sort((a, b) => a.dateLocal.localeCompare(b.dateLocal));
          ctx.applyPatch({ dayOrderOverrides: next });
          await ctx.persistDoc('dayOrderOverrides', existing.dateLocal, existing as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'workoutLog.save': {
    name: 'workoutLog.save',
    description: 'Save or update a completed gym workout session log.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { log: { type: 'object' } },
        required: ['log'],
      },
      validate: (input) =>
        validateRecordInput(input, 'workoutLog.save', (obj) => {
          if (!isPlainObject(obj.log)) return 'log must be an object.';
          if (typeof obj.log.dateLocal !== 'string' || !isValidCalendarDate(obj.log.dateLocal)) {
            return 'log.dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          if (typeof obj.log.sessionIndex !== 'number' || obj.log.sessionIndex < 1) {
            return 'log.sessionIndex must be a positive integer.';
          }
          return null;
        }),
    },
    summarize: ({ log }) => `Log workout "${log.focusTitle}" on ${log.dateLocal}`,
    execute: async ({ log }, ctx) => {
      const state = ctx.getState();
      const docId = `${log.dateLocal}_${log.sessionIndex}`;
      const existing = state.workoutLogs.find((w) => w.id === docId) ?? null;
      const normalized: WorkoutLog = {
        ...log,
        ownerId: state.ownerId,
        id: docId,
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ workoutLogs: upsertById(state.workoutLogs, normalized, true) });
      await ctx.persistDoc('workoutLogs', normalized.id, normalized as unknown as Record<string, unknown>);
      return {
        result: normalized,
        undo: async () => {
          const latest = ctx.getState().workoutLogs;
          if (existing) {
            ctx.applyPatch({ workoutLogs: upsertById(latest, existing, true) });
            await ctx.persistDoc('workoutLogs', existing.id, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ workoutLogs: latest.filter((w) => w.id !== normalized.id) });
            await ctx.deleteDoc('workoutLogs', normalized.id);
          }
        },
      };
    },
  },

  'workoutLog.delete': {
    name: 'workoutLog.delete',
    description: 'Delete a workout session log.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { logId: { type: 'string' } },
        required: ['logId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'workoutLog.delete', (obj) =>
          isNonEmptyString(obj.logId) ? null : 'logId is required.'
        ),
    },
    summarize: ({ logId }, state) => {
      const existing = state.workoutLogs.find((w) => w.id === logId);
      return existing ? `Delete workout "${existing.focusTitle}" (${existing.dateLocal})` : `Delete workout ${logId}`;
    },
    execute: async ({ logId }, ctx) => {
      const state = ctx.getState();
      const existing = state.workoutLogs.find((w) => w.id === logId) ?? null;
      ctx.applyPatch({ workoutLogs: state.workoutLogs.filter((w) => w.id !== logId) });
      await ctx.deleteDoc('workoutLogs', logId);
      return {
        result: { deletedId: logId },
        undo: async () => {
          if (!existing) return;
          ctx.applyPatch({ workoutLogs: upsertById(ctx.getState().workoutLogs, existing, true) });
          await ctx.persistDoc('workoutLogs', existing.id, existing as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'messSchedule.save': {
    name: 'messSchedule.save',
    description: 'Save the hostel mess weekly meal schedule.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { mess: { type: 'object' } },
        required: ['mess'],
      },
      validate: (input) =>
        validateRecordInput(input, 'messSchedule.save', (obj) =>
          isPlainObject(obj.mess) ? null : 'mess must be an object.'
        ),
    },
    summarize: () => 'Update hostel mess menu schedule',
    execute: async ({ mess }, ctx) => {
      const state = ctx.getState();
      const prev = state.messSchedule;
      const normalized: MessSchedule = {
        ...mess,
        ownerId: state.ownerId,
        schemaVersion: SCHEMA_VERSION,
        updatedAtUtc: getNowIso(ctx),
      };
      ctx.applyPatch({ messSchedule: normalized });
      await ctx.persistDoc('settings', 'messSchedule', normalized as unknown as Record<string, unknown>);
      return {
        result: normalized,
        undo: async () => {
          ctx.applyPatch({ messSchedule: prev });
          await ctx.persistDoc('settings', 'messSchedule', prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'gymDay.save': {
    name: 'gymDay.save',
    description: 'Save exercises and schedule for a day of the gym split.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { day: { type: 'object' } },
        required: ['day'],
      },
      validate: (input) =>
        validateRecordInput(input, 'gymDay.save', (obj) => {
          if (!isPlainObject(obj.day)) return 'day must be an object.';
          if (typeof obj.day.dayOfWeek !== 'number' || obj.day.dayOfWeek < 0 || obj.day.dayOfWeek > 6) {
            return 'day.dayOfWeek must be 0..6.';
          }
          return null;
        }),
    },
    summarize: ({ day }) => `Update gym split "${day.focusTitle}"`,
    execute: async ({ day }, ctx) => {
      const state = ctx.getState();
      const existing = state.gymDays.find((g) => g.dayOfWeek === day.dayOfWeek) ?? null;
      const normalized: GymDay = {
        ...day,
        ownerId: state.ownerId,
        schemaVersion: SCHEMA_VERSION,
        updatedAtUtc: getNowIso(ctx),
      };
      const next = existing
        ? state.gymDays.map((g) => (g.dayOfWeek === normalized.dayOfWeek ? normalized : g))
        : [...state.gymDays, normalized];
      ctx.applyPatch({ gymDays: next });
      await ctx.persistDoc('gymDays', `day_${normalized.dayOfWeek}`, normalized as unknown as Record<string, unknown>);
      return {
        result: normalized,
        undo: async () => {
          const latest = ctx.getState().gymDays;
          if (existing) {
            ctx.applyPatch({
              gymDays: latest.map((g) => (g.dayOfWeek === existing.dayOfWeek ? existing : g)),
            });
            await ctx.persistDoc('gymDays', `day_${existing.dayOfWeek}`, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ gymDays: latest.filter((g) => g.dayOfWeek !== normalized.dayOfWeek) });
            await ctx.deleteDoc('gymDays', `day_${normalized.dayOfWeek}`);
          }
        },
      };
    },
  },

    'supplements.save': {
      name: 'supplements.save',
      description: 'Save the user supplement list.',
      riskLevel: 'low',
      schema: {
        jsonSchema: {
          type: 'object',
          properties: { supplements: { type: 'array' } },
          required: ['supplements'],
        },
        validate: (input) =>
          validateRecordInput(input, 'supplements.save', (obj) => {
            if (!Array.isArray(obj.supplements)) return 'supplements must be an array.';
            return null;
          }),
      },
      summarize: () => 'Update supplement list',
      execute: async ({ supplements }, ctx) => {
        const state = ctx.getState();
        const normalized = supplements.map((s) => ({
          ...s,
          ownerId: state.ownerId,
          updatedAtUtc: getNowIso(ctx),
        }));
        ctx.applyPatch({ supplements: normalized });
        await ctx.persistDoc('supplements', 'list', { items: normalized } as unknown as Record<string, unknown>);
        return {
          result: normalized,
          undo: async () => {
            ctx.applyPatch({ supplements: state.supplements });
            await ctx.persistDoc('supplements', 'list', { items: state.supplements } as unknown as Record<string, unknown>);
          },
        };
      },
    },

  'payment.save': {
    name: 'payment.save',
    description: 'Log or update an everyday spend payment entry.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { payment: { type: 'object' } },
        required: ['payment'],
      },
      validate: (input) =>
        validateRecordInput(input, 'payment.save', (obj) => {
          if (!isPlainObject(obj.payment)) return 'payment must be an object.';
          if (!isNonEmptyString(obj.payment.id)) return 'payment.id is required.';
          if (typeof obj.payment.amount !== 'number' || !Number.isFinite(obj.payment.amount) || obj.payment.amount < 0) {
            return 'payment.amount must be a non-negative number.';
          }
          if (!isNonEmptyString(obj.payment.merchant)) return 'payment.merchant is required.';
          return null;
        }),
    },
    summarize: ({ payment }) => `Log ₹${payment.amount} spend at ${payment.merchant}`,
    execute: async ({ payment }, ctx) => {
      const state = ctx.getState();
      const existing = state.payments.find((p) => p.id === payment.id) ?? null;
      const normalized: PaymentItem = {
        ...payment,
        ownerId: state.ownerId,
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ payments: upsertById(state.payments, normalized, true) });
      await ctx.persistDoc('payments', normalized.id, normalized as unknown as Record<string, unknown>);
      return {
        result: normalized,
        undo: async () => {
          const latest = ctx.getState().payments;
          if (existing) {
            ctx.applyPatch({ payments: upsertById(latest, existing, true) });
            await ctx.persistDoc('payments', existing.id, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ payments: latest.filter((p) => p.id !== normalized.id) });
            await ctx.deleteDoc('payments', normalized.id);
          }
        },
      };
    },
  },

  'payment.delete': {
    name: 'payment.delete',
    description: 'Delete a logged payment entry.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { paymentId: { type: 'string' } },
        required: ['paymentId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'payment.delete', (obj) =>
          isNonEmptyString(obj.paymentId) ? null : 'paymentId is required.'
        ),
    },
    summarize: ({ paymentId }, state) => {
      const existing = state.payments.find((p) => p.id === paymentId);
      return existing ? `Delete ₹${existing.amount} payment (${existing.merchant})` : `Delete payment ${paymentId}`;
    },
    execute: async ({ paymentId }, ctx) => {
      const state = ctx.getState();
      const existing = state.payments.find((p) => p.id === paymentId) ?? null;
      ctx.applyPatch({ payments: state.payments.filter((p) => p.id !== paymentId) });
      await ctx.deleteDoc('payments', paymentId);
      return {
        result: { deletedId: paymentId },
        undo: async () => {
          if (!existing) return;
          ctx.applyPatch({ payments: upsertById(ctx.getState().payments, existing, true) });
          await ctx.persistDoc('payments', existing.id, existing as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'paymentReview.add': {
    name: 'paymentReview.add',
    description: 'Queue a detected bank/UPI email alert for student review.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { item: { type: 'object' } },
        required: ['item'],
      },
      validate: (input) =>
        validateRecordInput(input, 'paymentReview.add', (obj) => {
          if (!isPlainObject(obj.item)) return 'item must be an object.';
          if (!isNonEmptyString(obj.item.id)) return 'item.id is required.';
          return null;
        }),
    },
    summarize: ({ item }) => `Queue ₹${item.amount} bank alert (${item.merchant})`,
    execute: async ({ item }, ctx) => {
      const state = ctx.getState();
      if (state.paymentReviewQueue.some((x) => x.emailId === item.emailId)) {
        return { result: null, undo: async () => {} };
      }
      const itemMs = Date.parse(item.timestampUtc);
      const dup = state.payments.find(
        (p) =>
          Math.abs(p.amount - item.amount) < 0.01 &&
          Math.abs(Date.parse(p.timestampUtc) - itemMs) < 12 * 3600 * 1000
      );
      const queued: PaymentReviewItem = { ...item, possibleDuplicateOfId: dup?.id };
      ctx.applyPatch({ paymentReviewQueue: [queued, ...state.paymentReviewQueue] });
      return {
        result: queued,
        undo: async () => {
          ctx.applyPatch({
            paymentReviewQueue: ctx.getState().paymentReviewQueue.filter((q) => q.id !== queued.id),
          });
        },
      };
    },
  },

  'paymentReview.approve': {
    name: 'paymentReview.approve',
    description: 'Approve a queued bank/UPI alert and post it to Everyday Spend.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      validate: (input) =>
        validateRecordInput(input, 'paymentReview.approve', (obj) =>
          isNonEmptyString(obj.id) ? null : 'id is required.'
        ),
    },
    summarize: ({ id }, state) => {
      const target = state.paymentReviewQueue.find((q) => q.id === id);
      return target ? `Post ₹${target.amount} (${target.merchant}) to Everyday Spend` : `Approve payment review ${id}`;
    },
    execute: async ({ id }, ctx) => {
      const state = ctx.getState();
      const target = state.paymentReviewQueue.find((q) => q.id === id) ?? null;
      if (!target) {
        return { result: null, undo: async () => {} };
      }
      const nowMs = (ctx.now ? ctx.now() : new Date()).getTime();
      const created: PaymentItem = {
        ownerId: state.ownerId,
        id: `pay_bank_${nowMs}`,
        amount: target.amount,
        currency: 'INR',
        merchant: target.merchant,
        category: target.category,
        paymentMethod: target.paymentMethod,
        source: 'bank_email',
        timestampUtc: target.timestampUtc,
        externalEmailId: target.emailId,
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({
        payments: upsertById(state.payments, created, true),
        paymentReviewQueue: state.paymentReviewQueue.filter((q) => q.id !== id),
      });
      await ctx.persistDoc('payments', created.id, created as unknown as Record<string, unknown>);
      return {
        result: created,
        undo: async () => {
          const latest = ctx.getState();
          ctx.applyPatch({
            payments: latest.payments.filter((p) => p.id !== created.id),
            paymentReviewQueue: [target, ...latest.paymentReviewQueue.filter((q) => q.id !== target.id)],
          });
          await ctx.deleteDoc('payments', created.id);
        },
      };
    },
  },

  'paymentReview.dismiss': {
    name: 'paymentReview.dismiss',
    description: 'Dismiss a queued bank/UPI alert without posting it.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      validate: (input) =>
        validateRecordInput(input, 'paymentReview.dismiss', (obj) =>
          isNonEmptyString(obj.id) ? null : 'id is required.'
        ),
    },
    summarize: ({ id }, state) => {
      const target = state.paymentReviewQueue.find((q) => q.id === id);
      return target ? `Dismiss ₹${target.amount} alert (${target.merchant})` : `Dismiss alert ${id}`;
    },
    execute: async ({ id }, ctx) => {
      const state = ctx.getState();
      const target = state.paymentReviewQueue.find((q) => q.id === id) ?? null;
      ctx.applyPatch({ paymentReviewQueue: state.paymentReviewQueue.filter((q) => q.id !== id) });
      return {
        result: { dismissedId: id },
        undo: async () => {
          if (!target) return;
          ctx.applyPatch({
            paymentReviewQueue: [target, ...ctx.getState().paymentReviewQueue.filter((q) => q.id !== target.id)],
          });
        },
      };
    },
  },

  'recurringDue.save': {
    name: 'recurringDue.save',
    description: 'Create or update a recurring fee or due (mess fee, rent, subscription).',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { due: { type: 'object' } },
        required: ['due'],
      },
      validate: (input) =>
        validateRecordInput(input, 'recurringDue.save', (obj) => {
          if (!isPlainObject(obj.due)) return 'due must be an object.';
          if (!isNonEmptyString(obj.due.id)) return 'due.id is required.';
          if (!isNonEmptyString(obj.due.title)) return 'due.title is required.';
          return null;
        }),
    },
    summarize: ({ due }, state) => {
      const exists = state.recurringDues.some((d) => d.id === due.id);
      return `${exists ? 'Update' : 'Add'} recurring due "${due.title}"`;
    },
    execute: async ({ due }, ctx) => {
      const state = ctx.getState();
      const existing = state.recurringDues.find((d) => d.id === due.id) ?? null;
      const normalized: RecurringDue = { ...due, ownerId: state.ownerId, schemaVersion: SCHEMA_VERSION };
      ctx.applyPatch({ recurringDues: upsertById(state.recurringDues, normalized) });
      await ctx.persistDoc('recurringDues', normalized.id, normalized as unknown as Record<string, unknown>);
      return {
        result: normalized,
        undo: async () => {
          const latest = ctx.getState().recurringDues;
          if (existing) {
            ctx.applyPatch({ recurringDues: upsertById(latest, existing) });
            await ctx.persistDoc('recurringDues', existing.id, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ recurringDues: latest.filter((d) => d.id !== normalized.id) });
            await ctx.deleteDoc('recurringDues', normalized.id);
          }
        },
      };
    },
  },

  'recurringDue.delete': {
    name: 'recurringDue.delete',
    description: 'Delete a recurring due.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { dueId: { type: 'string' } },
        required: ['dueId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'recurringDue.delete', (obj) =>
          isNonEmptyString(obj.dueId) ? null : 'dueId is required.'
        ),
    },
    summarize: ({ dueId }, state) => {
      const existing = state.recurringDues.find((d) => d.id === dueId);
      return existing ? `Delete recurring due "${existing.title}"` : `Delete recurring due ${dueId}`;
    },
    execute: async ({ dueId }, ctx) => {
      const state = ctx.getState();
      const existing = state.recurringDues.find((d) => d.id === dueId) ?? null;
      ctx.applyPatch({ recurringDues: state.recurringDues.filter((d) => d.id !== dueId) });
      await ctx.deleteDoc('recurringDues', dueId);
      return {
        result: { deletedId: dueId },
        undo: async () => {
          if (!existing) return;
          ctx.applyPatch({ recurringDues: upsertById(ctx.getState().recurringDues, existing) });
          await ctx.persistDoc('recurringDues', existing.id, existing as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'dailyMetric.save': {
    name: 'dailyMetric.save',
    description: 'Log or update daily health and screen-time metrics for a date.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { patch: { type: 'object' } },
        required: ['patch'],
      },
      validate: (input) =>
        validateRecordInput(input, 'dailyMetric.save', (obj) => {
          if (!isPlainObject(obj.patch)) return 'patch must be an object.';
          if (typeof obj.patch.dateLocal !== 'string' || !isValidCalendarDate(obj.patch.dateLocal)) {
            return 'patch.dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          return null;
        }),
    },
    summarize: ({ patch }) => `Update health metrics for ${patch.dateLocal}`,
    execute: async ({ patch }, ctx) => {
      const state = ctx.getState();
      const existing = state.dailyMetrics.find((m) => m.dateLocal === patch.dateLocal) ?? null;
      const nowIso = getNowIso(ctx);
      const cleanPatch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        if (v !== undefined) cleanPatch[k] = v;
      }
      const merged: DailyMetric = {
        ...(existing ?? { ownerId: state.ownerId, dateLocal: patch.dateLocal, schemaVersion: SCHEMA_VERSION }),
        ...(cleanPatch as Partial<DailyMetric>),
        ownerId: state.ownerId,
        dateLocal: patch.dateLocal,
        source: patch.source,
        updatedAtUtc: nowIso,
        ...(patch.source === 'ios_shortcut'
          ? { lastWebhookReceivedAtUtc: patch.lastWebhookReceivedAtUtc ?? nowIso }
          : existing?.lastWebhookReceivedAtUtc
            ? { lastWebhookReceivedAtUtc: existing.lastWebhookReceivedAtUtc }
            : {}),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({
        dailyMetrics: [...state.dailyMetrics.filter((m) => m.dateLocal !== merged.dateLocal), merged],
      });
      await ctx.persistDoc('dailyMetrics', merged.dateLocal, merged as unknown as Record<string, unknown>);
      return {
        result: merged,
        undo: async () => {
          const latest = ctx.getState().dailyMetrics.filter((m) => m.dateLocal !== merged.dateLocal);
          if (existing) {
            ctx.applyPatch({ dailyMetrics: [...latest, existing] });
            await ctx.persistDoc('dailyMetrics', existing.dateLocal, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ dailyMetrics: latest });
            await ctx.deleteDoc('dailyMetrics', merged.dateLocal);
          }
        },
      };
    },
  },

  'habit.save': {
    name: 'habit.save',
    description: 'Create or update a daily habit.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { habit: { type: 'object' } },
        required: ['habit'],
      },
      validate: (input) =>
        validateRecordInput(input, 'habit.save', (obj) => {
          if (!isPlainObject(obj.habit)) return 'habit must be an object.';
          if (!isNonEmptyString(obj.habit.id)) return 'habit.id is required.';
          if (!isNonEmptyString(obj.habit.title)) return 'habit.title is required.';
          return null;
        }),
    },
    summarize: ({ habit }, state) => {
      const exists = state.habits.some((h) => h.id === habit.id);
      return `${exists ? 'Update' : 'Add'} habit "${habit.title}"`;
    },
    execute: async ({ habit }, ctx) => {
      const state = ctx.getState();
      const existing = state.habits.find((h) => h.id === habit.id) ?? null;
      const next: DailyHabit = {
        ...habit,
        ownerId: state.ownerId,
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ habits: upsertById(state.habits, next) });
      await ctx.persistDoc('habits', next.id, next as unknown as Record<string, unknown>);
      return {
        result: next,
        undo: async () => {
          const latest = ctx.getState().habits;
          if (existing) {
            ctx.applyPatch({ habits: upsertById(latest, existing) });
            await ctx.persistDoc('habits', existing.id, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ habits: latest.filter((h) => h.id !== next.id) });
            await ctx.deleteDoc('habits', next.id);
          }
        },
      };
    },
  },

  'habit.toggle': {
    name: 'habit.toggle',
    description: 'Check or uncheck a daily habit for a given date.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          habitId: { type: 'string' },
          dateLocal: { type: 'string' },
        },
        required: ['habitId', 'dateLocal'],
      },
      validate: (input) =>
        validateRecordInput(input, 'habit.toggle', (obj) => {
          if (!isNonEmptyString(obj.habitId)) return 'habitId is required.';
          if (typeof obj.dateLocal !== 'string' || !isValidCalendarDate(obj.dateLocal)) {
            return 'dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          return null;
        }),
    },
    summarize: ({ habitId, dateLocal }, state) => {
      const target = state.habits.find((h) => h.id === habitId);
      if (!target) return `Toggle habit ${habitId} on ${dateLocal}`;
      const wasDone = target.completedDates.includes(dateLocal);
      return `${wasDone ? 'Uncheck' : 'Check off'} habit "${target.title}" (${dateLocal})`;
    },
    execute: async ({ habitId, dateLocal }, ctx) => {
      const state = ctx.getState();
      const target = state.habits.find((h) => h.id === habitId) ?? null;
      if (!target) {
        return { result: null, undo: async () => {} };
      }
      const updated = toggleHabitDate({ ...target, ownerId: state.ownerId }, dateLocal, getNowIso(ctx));
      ctx.applyPatch({ habits: state.habits.map((h) => (h.id === habitId ? updated : h)) });
      await ctx.persistDoc('habits', updated.id, updated as unknown as Record<string, unknown>);
      return {
        result: updated,
        undo: async () => {
          ctx.applyPatch({ habits: ctx.getState().habits.map((h) => (h.id === habitId ? target : h)) });
          await ctx.persistDoc('habits', target.id, target as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'habit.setAllForDate': {
    name: 'habit.setAllForDate',
    description: 'Check off or clear all daily habits for a given date.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          dateLocal: { type: 'string' },
          completed: { type: 'boolean' },
        },
        required: ['dateLocal', 'completed'],
      },
      validate: (input) =>
        validateRecordInput(input, 'habit.setAllForDate', (obj) => {
          if (typeof obj.dateLocal !== 'string' || !isValidCalendarDate(obj.dateLocal)) {
            return 'dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          if (typeof obj.completed !== 'boolean') return 'completed must be a boolean.';
          return null;
        }),
    },
    summarize: ({ dateLocal, completed }) =>
      `${completed ? 'Check off all' : 'Clear all'} daily habits on ${dateLocal}`,
    execute: async ({ dateLocal, completed }, ctx) => {
      const state = ctx.getState();
      const prevHabits = state.habits;
      const nowIso = getNowIso(ctx);
      const updatedList = prevHabits.map((h) =>
        setHabitDateCompletion({ ...h, ownerId: state.ownerId }, dateLocal, completed, nowIso)
      );
      ctx.applyPatch({ habits: updatedList });
      if (ctx.persistHabitsBatch) {
        await ctx.persistHabitsBatch(updatedList);
      } else {
        for (const h of updatedList) {
          await ctx.persistDoc('habits', h.id, h as unknown as Record<string, unknown>);
        }
      }
      return {
        result: updatedList,
        undo: async () => {
          ctx.applyPatch({ habits: prevHabits });
          if (ctx.persistHabitsBatch) {
            await ctx.persistHabitsBatch(prevHabits);
          } else {
            for (const h of prevHabits) {
              await ctx.persistDoc('habits', h.id, h as unknown as Record<string, unknown>);
            }
          }
        },
      };
    },
  },

  'habit.delete': {
    name: 'habit.delete',
    description: 'Delete a daily habit.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { habitId: { type: 'string' } },
        required: ['habitId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'habit.delete', (obj) =>
          isNonEmptyString(obj.habitId) ? null : 'habitId is required.'
        ),
    },
    summarize: ({ habitId }, state) => {
      const existing = state.habits.find((h) => h.id === habitId);
      return existing ? `Delete habit "${existing.title}"` : `Delete habit ${habitId}`;
    },
    execute: async ({ habitId }, ctx) => {
      const state = ctx.getState();
      const existing = state.habits.find((h) => h.id === habitId) ?? null;
      ctx.applyPatch({ habits: state.habits.filter((h) => h.id !== habitId) });
      await ctx.deleteDoc('habits', habitId);
      return {
        result: { deletedId: habitId },
        undo: async () => {
          if (!existing) return;
          ctx.applyPatch({ habits: upsertById(ctx.getState().habits, existing) });
          await ctx.persistDoc('habits', existing.id, existing as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'email.markOpened': {
    name: 'email.markOpened',
    description: 'Mark a college email digest item as opened.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { emailId: { type: 'string' } },
        required: ['emailId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'email.markOpened', (obj) =>
          isNonEmptyString(obj.emailId) ? null : 'emailId is required.'
        ),
    },
    summarize: ({ emailId }, state) => {
      const target = state.emailDigest.find((e) => e.id === emailId);
      return target ? `Mark email "${target.subject}" read` : `Mark email ${emailId} read`;
    },
    execute: async ({ emailId }, ctx) => {
      const state = ctx.getState();
      const existing = state.emailDigest.find((e) => e.id === emailId) ?? null;
      ctx.applyPatch({
        emailDigest: state.emailDigest.map((e) => (e.id === emailId ? { ...e, opened: true } : e)),
      });
      return {
        result: { emailId },
        undo: async () => {
          if (!existing) return;
          ctx.applyPatch({
            emailDigest: ctx.getState().emailDigest.map((e) => (e.id === emailId ? existing : e)),
          });
        },
      };
    },
  },

  'calendarEvent.linkCourse': {
    name: 'calendarEvent.linkCourse',
    description: 'Link a Google Calendar event to one of the student courses.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          eventId: { type: 'string' },
          courseId: { type: 'string' },
        },
        required: ['eventId', 'courseId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'calendarEvent.linkCourse', (obj) => {
          if (!isNonEmptyString(obj.eventId)) return 'eventId is required.';
          if (!isNonEmptyString(obj.courseId)) return 'courseId is required.';
          return null;
        }),
    },
    summarize: ({ eventId, courseId }, state) => {
      const c = state.courses.find((x) => x.id === courseId);
      return `Link calendar event ${eventId} to ${c ? c.code : courseId}`;
    },
    execute: async ({ eventId, courseId }, ctx) => {
      const state = ctx.getState();
      const existing = state.calendarEvents.find((ev) => ev.id === eventId) ?? null;
      ctx.applyPatch({
        calendarEvents: state.calendarEvents.map((ev) =>
          ev.id === eventId ? { ...ev, linkedCourseId: courseId } : ev
        ),
      });
      return {
        result: { eventId, courseId },
        undo: async () => {
          if (!existing) return;
          ctx.applyPatch({
            calendarEvents: ctx.getState().calendarEvents.map((ev) => (ev.id === eventId ? existing : ev)),
          });
        },
      };
    },
  },

  'sampleData.loadWeek': {
    name: 'sampleData.loadWeek',
    description: 'Load sample college week demo data (tagged isSample, never synced to Calendar).',
    riskLevel: 'high',
    schema: {
      jsonSchema: { type: 'object', properties: {} },
      validate: (input) => validateRecordInput(input ?? {}, 'sampleData.loadWeek'),
    },
    summarize: () => 'Load sample college week',
    execute: async (_input, ctx) => {
      const prev = ctx.getState();
      const prevSnapshot: Partial<CadenceStateSnapshot> = {
        courses: prev.courses,
        attendanceLogs: prev.attendanceLogs,
        tasks: prev.tasks,
        academicEvents: prev.academicEvents,
        dayOrderOverrides: prev.dayOrderOverrides,
        workoutLogs: prev.workoutLogs,
        payments: prev.payments,
        recurringDues: prev.recurringDues,
        dailyMetrics: prev.dailyMetrics,
        messSchedule: prev.messSchedule,
      };
      const sample = createSampleCampusData(prev.ownerId);
      ctx.applyPatch({
        courses: sample.courses,
        attendanceLogs: sample.attendanceLogs,
        tasks: sample.tasks,
        academicEvents: sample.academicEvents,
        dayOrderOverrides: sample.dayOrderOverrides,
        workoutLogs: sample.workoutLogs,
        payments: sample.payments,
        recurringDues: sample.recurringDues,
        dailyMetrics: sample.dailyMetrics,
        messSchedule: sample.messSchedule,
      });
      return {
        result: { loaded: true },
        undo: async () => {
          ctx.applyPatch(prevSnapshot);
        },
      };
    },
  },

  'sampleData.clear': {
    name: 'sampleData.clear',
    description: 'Remove all sample demo data while preserving real student entries.',
    riskLevel: 'high',
    schema: {
      jsonSchema: { type: 'object', properties: {} },
      validate: (input) => validateRecordInput(input ?? {}, 'sampleData.clear'),
    },
    summarize: () => 'Clear all sample demo data',
    execute: async (_input, ctx) => {
      const prev = ctx.getState();
      const prevSnapshot: Partial<CadenceStateSnapshot> = {
        courses: prev.courses,
        tasks: prev.tasks,
        academicEvents: prev.academicEvents,
        dayOrderOverrides: prev.dayOrderOverrides,
        workoutLogs: prev.workoutLogs,
        payments: prev.payments,
        messSchedule: prev.messSchedule,
      };
      const nextMess = prev.messSchedule.isSample
        ? {
            ownerId: prev.ownerId,
            cycleWeeks: 1,
            cycleStartDate: getLocalDateParts(ctx.now ? ctx.now() : new Date(), prev.profile.timeZone).dateLocal,
            offDates: [],
            days: {},
            isSample: false,
            schemaVersion: SCHEMA_VERSION,
          }
        : prev.messSchedule;
      ctx.applyPatch({
        courses: prev.courses.filter((c) => !c.isSample),
        tasks: prev.tasks.filter((t) => !t.isSample),
        academicEvents: prev.academicEvents.filter((e) => !e.isSample),
        dayOrderOverrides: prev.dayOrderOverrides.filter((o) => !o.isSample),
        workoutLogs: prev.workoutLogs.filter((w) => !w.isSample),
        payments: prev.payments.filter((p) => !p.isSample),
        messSchedule: nextMess,
      });
      return {
        result: { cleared: true },
        undo: async () => {
          ctx.applyPatch(prevSnapshot);
        },
      };
    },
  },

  navigateTo: {
    name: 'navigateTo',
    description: 'Navigate the app to a primary tab (today, timetable, tasks, gym_mess, life) and optional subtab.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          tab: { type: 'string', enum: ['today', 'timetable', 'tasks', 'gym_mess', 'life'] },
          subtab: { type: 'string', description: 'Optional subtab (e.g. calendar, mess, gym, habits, payments, health, email, settings).' },
        },
        required: ['tab'],
      },
      validate: (input) =>
        validateRecordInput(input, 'navigateTo', (obj) => {
          if (typeof obj.tab !== 'string' || !VALID_HUB_TABS.has(obj.tab)) {
            return 'tab must be one of today, timetable, tasks, gym_mess, life.';
          }
          if (obj.subtab !== undefined && typeof obj.subtab !== 'string') {
            return 'subtab must be a string when provided.';
          }
          return null;
        }),
    },
    summarize: ({ tab, subtab }) => (subtab ? `Open ${tab} (${subtab})` : `Open ${tab}`),
    execute: async ({ tab, subtab }, ctx) => {
      const prevTab = ctx.getState().activeTab ?? 'today';
      const prevSubtab = ctx.getState().subtabHint;
      ctx.applyPatch({ activeTab: tab, subtabHint: subtab });
      return {
        result: { tab, subtab },
        undo: async () => {
          ctx.applyPatch({ activeTab: prevTab, subtabHint: prevSubtab });
        },
      };
    },
  },

  setLayer: {
    name: 'setLayer',
    description: 'Enable or disable a calendar visibility layer (classes, deadlines, homework, exams, gym, meals, holidays, dues, googleEvents).',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          layer: {
            type: 'string',
            enum: ['classes', 'deadlines', 'homework', 'exams', 'gym', 'meals', 'holidays', 'dues', 'googleEvents', 'studyBlocks', 'reminders'],
          },
          enabled: { type: 'boolean' },
        },
        required: ['layer', 'enabled'],
      },
      validate: (input) =>
        validateRecordInput(input, 'setLayer', (obj) => {
          if (typeof obj.layer !== 'string' || !VALID_CALENDAR_LAYERS.has(obj.layer)) {
            return 'layer must be a valid calendar layer name.';
          }
          if (typeof obj.enabled !== 'boolean') {
            return 'enabled must be a boolean.';
          }
          return null;
        }),
    },
    summarize: ({ layer, enabled }) => `${enabled ? 'Show' : 'Hide'} ${layer} calendar layer`,
    execute: async ({ layer, enabled }, ctx) => {
      const state = ctx.getState();
      const prevProfile = state.profile;
      const nextLayers: CalendarLayerPrefs = {
        ...DEFAULT_CALENDAR_LAYER_PREFS,
        ...(prevProfile.calendarLayers ?? {}),
        [layer]: enabled,
      };
      const nextProfile: UserProfile = {
        ...prevProfile,
        calendarLayers: nextLayers,
        ownerId: state.ownerId,
        schemaVersion: SCHEMA_VERSION,
        updatedAtUtc: getNowIso(ctx),
      };
      ctx.applyPatch({ profile: nextProfile });
      await ctx.persistDoc('settings', 'profile', nextProfile as unknown as Record<string, unknown>);
      return {
        result: { layer, enabled, calendarLayers: nextLayers },
        undo: async () => {
          ctx.applyPatch({ profile: prevProfile });
          await ctx.persistDoc('settings', 'profile', prevProfile as unknown as Record<string, unknown>);
        },
      };
    },
  },

  startRestTimer: {
    name: 'startRestTimer',
    description: 'Start a gym rest countdown timer for a number of seconds (10 to 600).',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          seconds: { type: 'integer', description: 'Rest duration in seconds (10..600).' },
          label: { type: 'string', description: 'Optional label for the rest timer.' },
        },
        required: ['seconds'],
      },
      validate: (input) =>
        validateRecordInput(input, 'startRestTimer', (obj) => {
          if (typeof obj.seconds !== 'number' || !Number.isFinite(obj.seconds) || obj.seconds < 10 || obj.seconds > 600) {
            return 'seconds must be between 10 and 600.';
          }
          return null;
        }),
    },
    summarize: ({ seconds }) => `Start ${Math.round(seconds)}s rest timer`,
    execute: async ({ seconds, label }, ctx) => {
      const prev = ctx.getState().activeRestTimer ?? null;
      const nowDate = ctx.now ? ctx.now() : new Date();
      const secs = Math.round(seconds);
      const timer: ActiveRestTimer = {
        id: `rest_${nowDate.getTime()}`,
        durationSec: secs,
        startedAtUtc: nowDate.toISOString(),
        endsAtUtc: new Date(nowDate.getTime() + secs * 1000).toISOString(),
        label: label?.trim() || 'Rest Timer',
      };
      ctx.applyPatch({ activeRestTimer: timer });
      return {
        result: timer,
        undo: async () => {
          ctx.applyPatch({ activeRestTimer: prev });
        },
      };
    },
  },

  startFocusTimer: {
    name: 'startFocusTimer',
    description: 'Start a study focus countdown timer for a number of minutes (1 to 180).',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          minutes: { type: 'integer', description: 'Focus session length in minutes (1..180).' },
          label: { type: 'string', description: 'Optional study subject or task label.' },
        },
        required: ['minutes'],
      },
      validate: (input) =>
        validateRecordInput(input, 'startFocusTimer', (obj) => {
          if (typeof obj.minutes !== 'number' || !Number.isFinite(obj.minutes) || obj.minutes < 1 || obj.minutes > 180) {
            return 'minutes must be between 1 and 180.';
          }
          return null;
        }),
    },
    summarize: ({ minutes, label }) =>
      label ? `Start ${Math.round(minutes)}m focus timer (${label})` : `Start ${Math.round(minutes)}m focus timer`,
    execute: async ({ minutes, label }, ctx) => {
      const prev = ctx.getState().activeFocusTimer ?? null;
      const nowDate = ctx.now ? ctx.now() : new Date();
      const mins = Math.round(minutes);
      const timer: ActiveFocusTimer = {
        id: `focus_${nowDate.getTime()}`,
        durationMin: mins,
        startedAtUtc: nowDate.toISOString(),
        endsAtUtc: new Date(nowDate.getTime() + mins * 60_000).toISOString(),
        label: label?.trim() || 'Focus Session',
      };
      ctx.applyPatch({ activeFocusTimer: timer });
      return {
        result: timer,
        undo: async () => {
          ctx.applyPatch({ activeFocusTimer: prev });
        },
      };
    },
  },

  skipMeal: {
    name: 'skipMeal',
    description: 'Skip a specific hostel mess meal (Breakfast, Lunch, Snacks, Dinner) or mark the entire date off-mess.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          dateLocal: { type: 'string', description: 'YYYY-MM-DD local date.' },
          mealType: { type: 'string', enum: ['Breakfast', 'Lunch', 'Snacks', 'Dinner'], nullable: true },
        },
        required: ['dateLocal'],
      },
      validate: (input) =>
        validateRecordInput(input, 'skipMeal', (obj) => {
          if (typeof obj.dateLocal !== 'string' || !isValidCalendarDate(obj.dateLocal)) {
            return 'dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          if (obj.mealType !== undefined && obj.mealType !== null && (typeof obj.mealType !== 'string' || !VALID_MEAL_TYPES.has(obj.mealType))) {
            return 'mealType must be Breakfast, Lunch, Snacks, or Dinner.';
          }
          return null;
        }),
    },
    summarize: ({ dateLocal, mealType }) =>
      mealType ? `Skip ${mealType} on ${dateLocal}` : `Mark mess off on ${dateLocal}`,
    execute: async ({ dateLocal, mealType }, ctx) => {
      const state = ctx.getState();
      const prev = state.messSchedule;
      let next: MessSchedule;
      if (mealType) {
        const existingMap = prev.skippedMealsByDate ?? {};
        const prevMeals = existingMap[dateLocal] ?? [];
        const updatedMeals = prevMeals.includes(mealType) ? prevMeals : [...prevMeals, mealType];
        next = {
          ...prev,
          ownerId: state.ownerId,
          skippedMealsByDate: { ...existingMap, [dateLocal]: updatedMeals },
          updatedAtUtc: getNowIso(ctx),
          schemaVersion: SCHEMA_VERSION,
        };
      } else {
        const offDates = prev.offDates.includes(dateLocal) ? prev.offDates : [...prev.offDates, dateLocal].sort();
        next = {
          ...prev,
          ownerId: state.ownerId,
          offDates,
          updatedAtUtc: getNowIso(ctx),
          schemaVersion: SCHEMA_VERSION,
        };
      }
      ctx.applyPatch({ messSchedule: next });
      await ctx.persistDoc('settings', 'messSchedule', next as unknown as Record<string, unknown>);
      return {
        result: next,
        undo: async () => {
          ctx.applyPatch({ messSchedule: prev });
          await ctx.persistDoc('settings', 'messSchedule', prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  logWater: {
    name: 'logWater',
    description: 'Add water intake (in liters or ml) to the daily health metric for today or a specific date.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          liters: { type: 'number', description: 'Water amount in liters (e.g. 0.5).' },
          ml: { type: 'number', description: 'Water amount in milliliters (e.g. 500).' },
          dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today).' },
        },
      },
      validate: (input) =>
        validateRecordInput(input, 'logWater', (obj) => {
          const liters = typeof obj.liters === 'number' && Number.isFinite(obj.liters) ? obj.liters : 0;
          const ml = typeof obj.ml === 'number' && Number.isFinite(obj.ml) ? obj.ml : 0;
          const totalLiters = liters + ml / 1000;
          if (totalLiters <= 0 || totalLiters > 10) {
            return 'Provide a positive water amount (liters or ml, up to 10L per log).';
          }
          if (obj.dateLocal !== undefined && (typeof obj.dateLocal !== 'string' || !isValidCalendarDate(obj.dateLocal))) {
            return 'dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          return null;
        }),
    },
    summarize: ({ liters, ml }) => {
      const addL = (liters ?? 0) + (ml ?? 0) / 1000;
      return addL < 1 ? `Log ${Math.round(addL * 1000)}ml water` : `Log ${Number(addL.toFixed(2))}L water`;
    },
    execute: async ({ liters, ml, dateLocal }, ctx) => {
      const state = ctx.getState();
      const nowDate = ctx.now ? ctx.now() : new Date();
      const targetDate = dateLocal ?? getLocalDateParts(nowDate, state.profile.timeZone).dateLocal;
      const addLiters = (liters ?? 0) + (ml ?? 0) / 1000;
      const existing = state.dailyMetrics.find((m) => m.dateLocal === targetDate) ?? null;
      const nextLiters = Number(((existing?.waterLiters ?? 0) + addLiters).toFixed(2));
      const merged: DailyMetric = {
        ...(existing ?? {
          ownerId: state.ownerId,
          dateLocal: targetDate,
          source: 'manual',
          schemaVersion: SCHEMA_VERSION,
        }),
        waterLiters: nextLiters,
        ownerId: state.ownerId,
        updatedAtUtc: nowDate.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({
        dailyMetrics: [...state.dailyMetrics.filter((m) => m.dateLocal !== targetDate), merged],
      });
      await ctx.persistDoc('dailyMetrics', targetDate, merged as unknown as Record<string, unknown>);
      return {
        result: merged,
        undo: async () => {
          const latest = ctx.getState().dailyMetrics.filter((m) => m.dateLocal !== targetDate);
          if (existing) {
            ctx.applyPatch({ dailyMetrics: [...latest, existing] });
            await ctx.persistDoc('dailyMetrics', targetDate, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ dailyMetrics: latest });
            await ctx.deleteDoc('dailyMetrics', targetDate);
          }
        },
      };
    },
  },

  logProtein: {
    name: 'logProtein',
    description: 'Add protein intake (in grams) to the daily health metric for today or a specific date.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          grams: { type: 'number', description: 'Protein in grams (1..500).' },
          dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today).' },
        },
        required: ['grams'],
      },
      validate: (input) =>
        validateRecordInput(input, 'logProtein', (obj) => {
          if (typeof obj.grams !== 'number' || !Number.isFinite(obj.grams) || obj.grams <= 0 || obj.grams > 500) {
            return 'grams must be a positive number up to 500.';
          }
          if (obj.dateLocal !== undefined && (typeof obj.dateLocal !== 'string' || !isValidCalendarDate(obj.dateLocal))) {
            return 'dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          return null;
        }),
    },
    summarize: ({ grams }) => `Log ${Math.round(grams)}g protein`,
    execute: async ({ grams, dateLocal }, ctx) => {
      const state = ctx.getState();
      const nowDate = ctx.now ? ctx.now() : new Date();
      const targetDate = dateLocal ?? getLocalDateParts(nowDate, state.profile.timeZone).dateLocal;
      const existing = state.dailyMetrics.find((m) => m.dateLocal === targetDate) ?? null;
      const nextProtein = Math.round((existing?.proteinGrams ?? 0) + grams);
      const merged: DailyMetric = {
        ...(existing ?? {
          ownerId: state.ownerId,
          dateLocal: targetDate,
          source: 'manual',
          schemaVersion: SCHEMA_VERSION,
        }),
        proteinGrams: nextProtein,
        ownerId: state.ownerId,
        updatedAtUtc: nowDate.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({
        dailyMetrics: [...state.dailyMetrics.filter((m) => m.dateLocal !== targetDate), merged],
      });
      await ctx.persistDoc('dailyMetrics', targetDate, merged as unknown as Record<string, unknown>);
      return {
        result: merged,
        undo: async () => {
          const latest = ctx.getState().dailyMetrics.filter((m) => m.dateLocal !== targetDate);
          if (existing) {
            ctx.applyPatch({ dailyMetrics: [...latest, existing] });
            await ctx.persistDoc('dailyMetrics', targetDate, existing as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ dailyMetrics: latest });
            await ctx.deleteDoc('dailyMetrics', targetDate);
          }
        },
      };
    },
  },

  startWorkout: {
    name: 'startWorkout',
    description: 'Start an active gym workout session from today’s split (or a specified dayOfWeek / focusTitle).',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          dayOfWeek: { type: 'integer', description: 'Optional day of week 0..6 (defaults to today).' },
          focusTitle: { type: 'string', description: 'Optional custom focus title (e.g. Push Day).' },
        },
      },
      validate: (input) =>
        validateRecordInput(input ?? {}, 'startWorkout', (obj) => {
          if (obj.dayOfWeek !== undefined && (typeof obj.dayOfWeek !== 'number' || obj.dayOfWeek < 0 || obj.dayOfWeek > 6)) {
            return 'dayOfWeek must be an integer 0..6.';
          }
          return null;
        }),
    },
    summarize: ({ focusTitle }, state) => {
      if (focusTitle) return `Start workout (${focusTitle})`;
      return state.activeWorkout ? `Restart workout (${state.activeWorkout.focusTitle})` : 'Start today’s workout';
    },
    execute: async ({ dayOfWeek, focusTitle, exercises }, ctx) => {
      const state = ctx.getState();
      const prev = state.activeWorkout ?? null;
      const nowDate = ctx.now ? ctx.now() : new Date();
      const todayLocal = getLocalDateParts(nowDate, state.profile.timeZone).dateLocal;
      const targetDow = dayOfWeek ?? dayOfWeekForLocalDate(todayLocal);
      const splitDay = state.gymDays.find((g) => g.dayOfWeek === targetDow);
      const initialExercises: WorkoutLogExercise[] =
        Array.isArray(exercises) && exercises.length > 0
          ? exercises.map((ex) => ({
              ...ex,
              setLogs: ex.setLogs
                ? ex.setLogs.map((s) => ({ ...s }))
                : Array.from({ length: Math.max(1, ex.sets) }, () => ({
                    reps: ex.reps,
                    weightKg: ex.weightKg,
                    completed: false,
                  })),
            }))
          : (splitDay?.exercises ?? []).map((ex) => ({
              exerciseId: ex.exerciseId,
              sets: ex.sets,
              reps: ex.reps,
              weightKg: ex.weightKg,
              completedSets: 0,
              setLogs: Array.from({ length: Math.max(1, ex.sets) }, () => ({
                reps: ex.reps,
                weightKg: ex.weightKg,
                completed: false,
              })),
            }));
      const session: ActiveWorkoutSession = {
        dayOfWeek: targetDow,
        focusTitle: focusTitle?.trim() || splitDay?.focusTitle || 'Custom Workout',
        startedAtUtc: nowDate.toISOString(),
        exercises: initialExercises,
      };
      ctx.applyPatch({ activeWorkout: session });
      return {
        result: session,
        undo: async () => {
          ctx.applyPatch({ activeWorkout: prev });
        },
      };
    },
  },

  logWorkoutSet: {
    name: 'logWorkoutSet',
    description: 'Log one or more completed sets of an exercise (reps and weightKg) into the active workout session.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          exerciseId: { type: 'string', description: 'Curated exercise ID if known.' },
          exerciseName: { type: 'string', description: 'Exercise name (e.g. Bench Press, Squats).' },
          reps: { type: 'string', description: 'Reps performed (e.g. "8" or "10").' },
          weightKg: { type: 'number', description: 'Weight in kg (or lb if unit is "lb", 0 for bodyweight).' },
          unit: { type: 'string', enum: ['kg', 'lb'], description: 'Optional unit if spoken in lb (defaults to kg).' },
          sets: { type: 'integer', description: 'Number of sets completed (default 1).' },
        },
        required: ['reps', 'weightKg'],
      },
      validate: (input) =>
        validateRecordInput(input, 'logWorkoutSet', (obj) => {
          if (!isNonEmptyString(obj.exerciseId) && !isNonEmptyString(obj.exerciseName)) {
            return 'Provide exerciseId or exerciseName.';
          }
          if ((typeof obj.reps !== 'string' || !obj.reps.trim()) && (typeof obj.reps !== 'number' || obj.reps <= 0)) {
            return 'reps must be a positive number or non-empty string.';
          }
          if (obj.weightKg !== undefined && (typeof obj.weightKg !== 'number' || !Number.isFinite(obj.weightKg) || obj.weightKg < 0 || obj.weightKg > 1100)) {
            return 'weightKg must be between 0 and 1100.';
          }
          if (obj.unit !== undefined && obj.unit !== 'kg' && obj.unit !== 'lb') {
            return 'unit must be kg or lb.';
          }
          if (obj.sets !== undefined && (typeof obj.sets !== 'number' || obj.sets < 1 || obj.sets > 20)) {
            return 'sets must be between 1 and 20.';
          }
          return null;
        }),
    },
    summarize: ({ exerciseId, exerciseName, reps, weightKg = 0, unit, sets }) => {
      const label =
        exerciseName ||
        CURATED_EXERCISES.find((e) => e.id === exerciseId)?.name ||
        exerciseId ||
        'Exercise';
      const setCount = sets ?? 1;
      const u = unit === 'lb' ? 'lb' : 'kg';
      return weightKg > 0 ? `Log ${setCount}×${reps} ${label} @ ${weightKg}${u}` : `Log ${setCount}×${reps} ${label} (BW)`;
    },
    execute: async ({ exerciseId, exerciseName, reps, weightKg = 0, unit, sets = 1 }, ctx) => {
      const state = ctx.getState();
      const prev = state.activeWorkout ?? null;
      const nowDate = ctx.now ? ctx.now() : new Date();
      const todayLocal = getLocalDateParts(nowDate, state.profile.timeZone).dateLocal;
      const todayDow = dayOfWeekForLocalDate(todayLocal);
      const normalizedKg = unit === 'lb' ? lbToKg(weightKg) : weightKg;

      // Resolve exerciseId from curated catalog if only name was provided
      let resolvedId = exerciseId?.trim() || '';
      if (!resolvedId && exerciseName) {
        const needle = exerciseName.trim().toLowerCase();
        const exact = CURATED_EXERCISES.find((e) => e.name.toLowerCase() === needle);
        const partial = CURATED_EXERCISES.find(
          (e) => e.name.toLowerCase().includes(needle) || needle.includes(e.name.toLowerCase())
        );
        let bestTokenMatch: (typeof CURATED_EXERCISES)[number] | undefined;
        if (!exact && !partial) {
          const needleTokens = needle.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
          let bestScore = 0;
          for (const candidate of CURATED_EXERCISES) {
            const cTokens = candidate.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
            const overlap = needleTokens.filter((t) =>
              cTokens.some((ct) => ct === t || ct.startsWith(t) || t.startsWith(ct))
            ).length;
            if (overlap > bestScore && overlap >= Math.min(2, needleTokens.length)) {
              bestScore = overlap;
              bestTokenMatch = candidate;
            }
          }
        }
        resolvedId = (exact ?? partial ?? bestTokenMatch)?.id ?? `custom_${needle.replace(/[^a-z0-9]+/g, '_')}`;
      }

      const baseSession: ActiveWorkoutSession = prev
        ? {
            ...prev,
            exercises: prev.exercises.map((e) => ({
              ...e,
              setLogs: e.setLogs ? e.setLogs.map((s) => ({ ...s })) : undefined,
            })),
          }
        : {
            dayOfWeek: todayDow,
            focusTitle: state.gymDays.find((g) => g.dayOfWeek === todayDow)?.focusTitle ?? 'Workout Session',
            startedAtUtc: nowDate.toISOString(),
            exercises: [],
          };

      const repsStr = String(reps).trim();
      const setAdd = Math.max(1, Math.round(sets));
      const prCheck = detectExercisePR(resolvedId, normalizedKg, repsStr, state.workoutLogs);
      const existingIdx = baseSession.exercises.findIndex((e) => e.exerciseId === resolvedId);

      if (existingIdx >= 0) {
        const cur = baseSession.exercises[existingIdx];
        const nextSetLogs = cur.setLogs
          ? cur.setLogs.map((s) => ({ ...s }))
          : Array.from({ length: Math.max(cur.sets, cur.completedSets) }, (_, i) => ({
              reps: cur.reps,
              weightKg: cur.weightKg,
              completed: i < cur.completedSets,
            }));
        let remainingToMark = setAdd;
        for (let i = 0; i < nextSetLogs.length && remainingToMark > 0; i++) {
          if (!nextSetLogs[i].completed) {
            nextSetLogs[i] = { reps: repsStr, weightKg: normalizedKg, completed: true };
            remainingToMark -= 1;
          }
        }
        while (remainingToMark > 0) {
          nextSetLogs.push({ reps: repsStr, weightKg: normalizedKg, completed: true });
          remainingToMark -= 1;
        }
        const nextCompleted = nextSetLogs.filter((s) => s.completed).length;
        baseSession.exercises[existingIdx] = {
          ...cur,
          reps: repsStr,
          weightKg: normalizedKg,
          completedSets: nextCompleted,
          sets: Math.max(cur.sets, nextSetLogs.length),
          setLogs: nextSetLogs,
          prHit: Boolean(cur.prHit || prCheck.isPR),
        };
      } else {
        const nextSetLogs = Array.from({ length: setAdd }, () => ({
          reps: repsStr,
          weightKg: normalizedKg,
          completed: true,
        }));
        const nextEntry: WorkoutLogExercise = {
          exerciseId: resolvedId,
          sets: setAdd,
          reps: repsStr,
          weightKg: normalizedKg,
          completedSets: setAdd,
          setLogs: nextSetLogs,
          prHit: prCheck.isPR,
        };
        baseSession.exercises.push(nextEntry);
      }

      ctx.applyPatch({ activeWorkout: baseSession });
      return {
        result: baseSession,
        undo: async () => {
          ctx.applyPatch({ activeWorkout: prev });
        },
      };
    },
  },

  finishWorkout: {
    name: 'finishWorkout',
    description: 'Finish the active workout session, save it to workoutLogs, and clear the active session.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          durationMinutes: { type: 'integer', description: 'Optional duration in minutes (computed from start if omitted).' },
          notes: { type: 'string', description: 'Optional workout notes.' },
          dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today).' },
        },
      },
      validate: (input) =>
        validateRecordInput(input ?? {}, 'finishWorkout', (obj) => {
          if (
            obj.durationMinutes !== undefined &&
            (typeof obj.durationMinutes !== 'number' || obj.durationMinutes < 1 || obj.durationMinutes > 360)
          ) {
            return 'durationMinutes must be between 1 and 360.';
          }
          if (obj.dateLocal !== undefined && (typeof obj.dateLocal !== 'string' || !isValidCalendarDate(obj.dateLocal))) {
            return 'dateLocal must be a valid YYYY-MM-DD calendar date.';
          }
          return null;
        }),
    },
    summarize: (_input, state) =>
      state.activeWorkout ? `Finish workout "${state.activeWorkout.focusTitle}"` : 'Finish workout session',
    execute: async ({ durationMinutes, notes, dateLocal, exercises, focusTitle, dayOfWeek }, ctx) => {
      const state = ctx.getState();
      const prevActive = state.activeWorkout ?? null;
      const nowDate = ctx.now ? ctx.now() : new Date();
      const targetDate = dateLocal ?? getLocalDateParts(nowDate, state.profile.timeZone).dateLocal;
      const sessionIndex = getNextWorkoutSessionIndex(state.workoutLogs, targetDate);
      const docId = `${targetDate}_${sessionIndex}`;

      const computedDuration =
        durationMinutes ??
        (prevActive
          ? Math.max(1, Math.round((nowDate.getTime() - Date.parse(prevActive.startedAtUtc)) / 60_000))
          : 45);

      const fallbackDow = dayOfWeek ?? dayOfWeekForLocalDate(targetDate);
      const finalExercises = Array.isArray(exercises) ? exercises : prevActive?.exercises ?? [];
      const savedLog: WorkoutLog = {
        ownerId: state.ownerId,
        id: docId,
        dateLocal: targetDate,
        sessionIndex,
        dayOfWeek: prevActive?.dayOfWeek ?? fallbackDow,
        focusTitle:
          focusTitle?.trim() ||
          prevActive?.focusTitle ||
          state.gymDays.find((g) => g.dayOfWeek === fallbackDow)?.focusTitle ||
          'Workout',
        exercises: finalExercises,
        durationMinutes: computedDuration,
        notes: notes?.trim() || undefined,
        loggedAtUtc: nowDate.toISOString(),
        isSample: false,
        schemaVersion: SCHEMA_VERSION,
      };

      ctx.applyPatch({
        activeWorkout: null,
        workoutLogs: upsertById(state.workoutLogs, savedLog, true),
      });
      await ctx.persistDoc('workoutLogs', savedLog.id, savedLog as unknown as Record<string, unknown>);

      return {
        result: savedLog,
        undo: async () => {
          ctx.applyPatch({
            activeWorkout: prevActive,
            workoutLogs: ctx.getState().workoutLogs.filter((w) => w.id !== savedLog.id),
          });
          await ctx.deleteDoc('workoutLogs', savedLog.id);
        },
      };
    },
  },

  acceptEmailItem: {
    name: 'acceptEmailItem',
    description: 'Accept a pending college email review item (with optional edits) to create a task or calendar event.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Email review item id or spoken title query.' },
          edits: { type: 'object', description: 'Optional edits (title, category, dateLocal, timeLocal, location, linkedCourseId).' },
        },
        required: ['id'],
      },
      validate: (input) =>
        validateRecordInput(input, 'acceptEmailItem', (obj) => {
          if (!isNonEmptyString(obj.id)) return 'id is required.';
          if (obj.edits !== undefined && !isPlainObject(obj.edits)) {
            return 'edits must be an object when provided.';
          }
          return null;
        }),
    },
    summarize: ({ id, edits }, state) => {
      const target = (state.emailReviewQueue ?? []).find((e) => e.id === id);
      const title = edits?.title || target?.title || id;
      return `Accept email item "${title}"`;
    },
    execute: async ({ id, edits }, ctx) => {
      const state = ctx.getState();
      const prevQueue = [...(state.emailReviewQueue ?? [])];
      const prevProcessed = [...(state.processedEmailIds ?? [])];
      const target = prevQueue.find((e) => e.id === id);
      if (!target) {
        throw new Error(`Email review item "${id}" not found.`);
      }
      const nowIso = getNowIso(ctx);
      const built = buildAcceptedEntityFromEmail({
        item: target,
        edits,
        ownerId: state.ownerId,
        courses: state.courses,
        timeZone: state.profile.timeZone,
        nowIso,
      });
      const nextProcessed = prevProcessed.includes(target.messageId)
        ? prevProcessed
        : [...prevProcessed, target.messageId];

      if (built.kind === 'academicEvent') {
        const nextEvent = built.event;
        const prevEvent = state.academicEvents.find((e) => e.id === nextEvent.id) ?? null;
        const updatedItem: EmailReviewItem = {
          ...target,
          opened: true,
          status: 'accepted',
          createdEntityKind: 'academicEvent',
          createdEntityId: nextEvent.id,
        };
        ctx.applyPatch({
          academicEvents: upsertById(state.academicEvents, nextEvent, true),
          emailReviewQueue: prevQueue.map((q) => (q.id === id ? updatedItem : q)),
          processedEmailIds: nextProcessed,
        });
        await ctx.persistDoc('academicEvents', nextEvent.id, nextEvent as unknown as Record<string, unknown>);
        return {
          result: { kind: 'academicEvent' as const, event: nextEvent, reviewItem: updatedItem },
          undo: async () => {
            const latest = ctx.getState();
            const restoredEvents = prevEvent
              ? upsertById(latest.academicEvents, prevEvent)
              : latest.academicEvents.filter((e) => e.id !== nextEvent.id);
            ctx.applyPatch({
              academicEvents: restoredEvents,
              emailReviewQueue: (latest.emailReviewQueue ?? []).map((q) => (q.id === id ? target : q)),
              processedEmailIds: prevProcessed,
            });
            if (prevEvent) {
              await ctx.persistDoc('academicEvents', prevEvent.id, prevEvent as unknown as Record<string, unknown>);
            } else {
              await ctx.deleteDoc('academicEvents', nextEvent.id);
            }
          },
        };
      }

      const nextTask = built.task;
      const prevTask = state.tasks.find((t) => t.id === nextTask.id) ?? null;
      const updatedItem: EmailReviewItem = {
        ...target,
        opened: true,
        status: 'accepted',
        createdEntityKind: 'task',
        createdEntityId: nextTask.id,
      };
      ctx.applyPatch({
        tasks: upsertById(state.tasks, nextTask, true),
        emailReviewQueue: prevQueue.map((q) => (q.id === id ? updatedItem : q)),
        processedEmailIds: nextProcessed,
      });
      await ctx.persistDoc('tasks', nextTask.id, nextTask as unknown as Record<string, unknown>);
      return {
        result: { kind: 'task' as const, task: nextTask, reviewItem: updatedItem },
        undo: async () => {
          const latest = ctx.getState();
          const restoredTasks = prevTask
            ? upsertById(latest.tasks, prevTask)
            : latest.tasks.filter((t) => t.id !== nextTask.id);
          ctx.applyPatch({
            tasks: restoredTasks,
            emailReviewQueue: (latest.emailReviewQueue ?? []).map((q) => (q.id === id ? target : q)),
            processedEmailIds: prevProcessed,
          });
          if (prevTask) {
            await ctx.persistDoc('tasks', prevTask.id, prevTask as unknown as Record<string, unknown>);
          } else {
            await ctx.deleteDoc('tasks', nextTask.id);
          }
        },
      };
    },
  },

  dismissEmailItem: {
    name: 'dismissEmailItem',
    description: 'Dismiss a pending college email review item without creating a task or calendar event.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Email review item id or spoken title query.' },
        },
        required: ['id'],
      },
      validate: (input) =>
        validateRecordInput(input, 'dismissEmailItem', (obj) => {
          if (!isNonEmptyString(obj.id)) return 'id is required.';
          return null;
        }),
    },
    summarize: ({ id }, state) => {
      const target = (state.emailReviewQueue ?? []).find((e) => e.id === id);
      return `Dismiss email item "${target?.title ?? id}"`;
    },
    execute: async ({ id }, ctx) => {
      const state = ctx.getState();
      const prevQueue = [...(state.emailReviewQueue ?? [])];
      const prevProcessed = [...(state.processedEmailIds ?? [])];
      const target = prevQueue.find((e) => e.id === id);
      if (!target) {
        throw new Error(`Email review item "${id}" not found.`);
      }
      const nextProcessed = prevProcessed.includes(target.messageId)
        ? prevProcessed
        : [...prevProcessed, target.messageId];
      const updatedItem: EmailReviewItem = {
        ...target,
        opened: true,
        status: 'dismissed',
      };
      ctx.applyPatch({
        emailReviewQueue: prevQueue.map((q) => (q.id === id ? updatedItem : q)),
        processedEmailIds: nextProcessed,
      });
      return {
        result: updatedItem,
        undo: async () => {
          const latest = ctx.getState();
          ctx.applyPatch({
            emailReviewQueue: (latest.emailReviewQueue ?? []).map((q) => (q.id === id ? target : q)),
            processedEmailIds: prevProcessed,
          });
        },
      };
    },
  },

  acceptTransaction: {
    name: 'acceptTransaction',
    description: 'Accept a pending detected bank-alert transaction (with optional edits), record it into payments, and remember its merchant category.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Pending bank-alert transaction id or spoken merchant query.' },
          edits: {
            type: 'object',
            description: 'Optional overrides for amount, merchant, category, or paymentMethod.',
          },
        },
        required: ['id'],
      },
      validate: (input) =>
        validateRecordInput(input, 'acceptTransaction', (obj) => {
          if (!isNonEmptyString(obj.id)) return 'id is required.';
          if (obj.edits !== undefined && !isPlainObject(obj.edits)) {
            return 'edits must be an object when provided.';
          }
          return null;
        }),
    },
    summarize: ({ id, edits }, state) => {
      const target = state.paymentReviewQueue.find((p) => p.id === id);
      const merchant = edits?.merchant || target?.merchant || id;
      const amount = edits?.amount ?? target?.amount;
      return amount
        ? `Accept ₹${amount} transaction at ${merchant}`
        : `Accept bank transaction "${merchant}"`;
    },
    execute: async ({ id, edits }, ctx) => {
      const state = ctx.getState();
      const target = state.paymentReviewQueue.find((p) => p.id === id);
      if (!target) {
        throw new Error(`Pending bank transaction "${id}" not found.`);
      }
      const prevQueue = [...state.paymentReviewQueue];
      const prevProcessed = [...(state.processedPaymentEmailIds ?? [])];
      const prevProfile = state.profile;
      const nextPayment = buildPaymentFromReviewItem({
        review: target,
        ownerId: state.ownerId,
        edits,
      });
      const prevPayment = state.payments.find((p) => p.id === nextPayment.id) ?? null;
      const nextMemory = learnMerchantCategory(
        prevProfile.merchantCategoryMemory,
        nextPayment.merchant,
        nextPayment.category
      );
      const nextProfile: UserProfile = {
        ...prevProfile,
        merchantCategoryMemory: nextMemory,
        updatedAtUtc: getNowIso(ctx),
      };
      const nextProcessed = prevProcessed.includes(target.emailId)
        ? prevProcessed
        : [...prevProcessed, target.emailId];

      ctx.applyPatch({
        payments: upsertById(state.payments, nextPayment, true),
        paymentReviewQueue: prevQueue.filter((q) => q.id !== id),
        processedPaymentEmailIds: nextProcessed,
        profile: nextProfile,
      });
      await ctx.persistDoc('payments', nextPayment.id, nextPayment as unknown as Record<string, unknown>);
      await ctx.persistDoc('settings', 'profile', nextProfile as unknown as Record<string, unknown>);

      return {
        result: { payment: nextPayment, learnedCategory: nextPayment.category },
        undo: async () => {
          const latest = ctx.getState();
          const restoredPayments = prevPayment
            ? upsertById(latest.payments, prevPayment)
            : latest.payments.filter((p) => p.id !== nextPayment.id);
          ctx.applyPatch({
            payments: restoredPayments,
            paymentReviewQueue: prevQueue,
            processedPaymentEmailIds: prevProcessed,
            profile: prevProfile,
          });
          if (prevPayment) {
            await ctx.persistDoc('payments', prevPayment.id, prevPayment as unknown as Record<string, unknown>);
          } else {
            await ctx.deleteDoc('payments', nextPayment.id);
          }
          await ctx.persistDoc('settings', 'profile', prevProfile as unknown as Record<string, unknown>);
        },
      };
    },
  },

  dismissTransaction: {
    name: 'dismissTransaction',
    description: 'Dismiss a pending detected bank-alert transaction without recording a payment.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Pending bank-alert transaction id or spoken merchant query.' },
        },
        required: ['id'],
      },
      validate: (input) =>
        validateRecordInput(input, 'dismissTransaction', (obj) => {
          if (!isNonEmptyString(obj.id)) return 'id is required.';
          return null;
        }),
    },
    summarize: ({ id }, state) => {
      const target = state.paymentReviewQueue.find((p) => p.id === id);
      return `Dismiss detected transaction "${target?.merchant ?? id}"`;
    },
    execute: async ({ id }, ctx) => {
      const state = ctx.getState();
      const target = state.paymentReviewQueue.find((p) => p.id === id);
      if (!target) {
        throw new Error(`Pending bank transaction "${id}" not found.`);
      }
      const prevQueue = [...state.paymentReviewQueue];
      const prevProcessed = [...(state.processedPaymentEmailIds ?? [])];
      const nextProcessed = prevProcessed.includes(target.emailId)
        ? prevProcessed
        : [...prevProcessed, target.emailId];
      ctx.applyPatch({
        paymentReviewQueue: prevQueue.filter((q) => q.id !== id),
        processedPaymentEmailIds: nextProcessed,
      });
      return {
        result: { dismissedId: id, emailId: target.emailId },
        undo: async () => {
          ctx.applyPatch({
            paymentReviewQueue: prevQueue,
            processedPaymentEmailIds: prevProcessed,
          });
        },
      };
    },
  },

  // ---------------- S6a Actions (X1–X6) ----------------

  'studyBlock.save': {
    name: 'studyBlock.save',
    description: 'Save or update an accepted study block.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          block: { type: 'object', description: 'StudyBlock document.' },
        },
        required: ['block'],
      },
      validate: (input) =>
        validateRecordInput(input, 'studyBlock.save', (obj) => {
          if (!isPlainObject(obj.block)) return 'block object is required.';
          if (!isNonEmptyString(obj.block.id)) return 'block.id is required.';
          if (!isNonEmptyString(obj.block.title)) return 'block.title is required.';
          if (typeof obj.block.dateLocal !== 'string' || !isValidCalendarDate(obj.block.dateLocal)) {
            return 'block.dateLocal must be YYYY-MM-DD.';
          }
          if (typeof obj.block.startLocal !== 'string' || !/^\d{2}:\d{2}$/.test(obj.block.startLocal)) {
            return 'block.startLocal must be HH:mm.';
          }
          if (typeof obj.block.endLocal !== 'string' || !/^\d{2}:\d{2}$/.test(obj.block.endLocal)) {
            return 'block.endLocal must be HH:mm.';
          }
          return null;
        }),
    },
    summarize: ({ block }) => `Save study block "${block.title}" (${block.dateLocal} ${block.startLocal})`,
    execute: async ({ block }, ctx) => {
      const state = ctx.getState();
      const current = state.studyBlocks ?? [];
      const prev = current.find((b) => b.id === block.id) ?? null;
      const saved: StudyBlock = {
        ...block,
        ownerId: state.ownerId,
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ studyBlocks: upsertById(current, saved) });
      await ctx.persistDoc('studyBlocks', saved.id, saved as unknown as Record<string, unknown>);
      return {
        result: saved,
        undo: async () => {
          const latest = ctx.getState().studyBlocks ?? [];
          if (prev) {
            ctx.applyPatch({ studyBlocks: upsertById(latest, prev) });
            await ctx.persistDoc('studyBlocks', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ studyBlocks: latest.filter((b) => b.id !== saved.id) });
            await ctx.deleteDoc('studyBlocks', saved.id);
          }
        },
      };
    },
  },

  'studyBlock.delete': {
    name: 'studyBlock.delete',
    description: 'Delete a saved study block.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          blockId: { type: 'string', description: 'Study block ID.' },
        },
        required: ['blockId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'studyBlock.delete', (obj) =>
          isNonEmptyString(obj.blockId) ? null : 'blockId is required.'
        ),
    },
    summarize: ({ blockId }, state) => {
      const target = (state.studyBlocks ?? []).find((b) => b.id === blockId);
      return `Delete study block "${target?.title ?? blockId}"`;
    },
    execute: async ({ blockId }, ctx) => {
      const current = ctx.getState().studyBlocks ?? [];
      const prev = current.find((b) => b.id === blockId) ?? null;
      if (!prev) throw new Error(`Study block "${blockId}" not found.`);
      ctx.applyPatch({ studyBlocks: current.filter((b) => b.id !== blockId) });
      await ctx.deleteDoc('studyBlocks', blockId);
      return {
        result: { deletedId: blockId },
        undo: async () => {
          const latest = ctx.getState().studyBlocks ?? [];
          ctx.applyPatch({ studyBlocks: upsertById(latest, prev) });
          await ctx.persistDoc('studyBlocks', prev.id, prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'focusSession.log': {
    name: 'focusSession.log',
    description: 'Log a completed study focus session.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          session: { type: 'object', description: 'FocusSession document.' },
        },
        required: ['session'],
      },
      validate: (input) =>
        validateRecordInput(input, 'focusSession.log', (obj) => {
          if (!isPlainObject(obj.session)) return 'session object is required.';
          if (!isNonEmptyString(obj.session.id)) return 'session.id is required.';
          if (!isNonEmptyString(obj.session.title)) return 'session.title is required.';
          if (typeof obj.session.actualMinutes !== 'number' || obj.session.actualMinutes < 1 || obj.session.actualMinutes > 480) {
            return 'session.actualMinutes must be between 1 and 480.';
          }
          if (typeof obj.session.dateLocal !== 'string' || !isValidCalendarDate(obj.session.dateLocal)) {
            return 'session.dateLocal must be YYYY-MM-DD.';
          }
          return null;
        }),
    },
    summarize: ({ session }) => `Log ${session.actualMinutes}m focus session (${session.title})`,
    execute: async ({ session }, ctx) => {
      const state = ctx.getState();
      const current = state.focusSessions ?? [];
      const prev = current.find((s) => s.id === session.id) ?? null;
      const saved: FocusSession = {
        ...session,
        ownerId: state.ownerId,
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ focusSessions: upsertById(current, saved, true) });
      await ctx.persistDoc('focusSessions', saved.id, saved as unknown as Record<string, unknown>);
      return {
        result: saved,
        undo: async () => {
          const latest = ctx.getState().focusSessions ?? [];
          if (prev) {
            ctx.applyPatch({ focusSessions: upsertById(latest, prev) });
            await ctx.persistDoc('focusSessions', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ focusSessions: latest.filter((s) => s.id !== saved.id) });
            await ctx.deleteDoc('focusSessions', saved.id);
          }
        },
      };
    },
  },

  'focusSession.delete': {
    name: 'focusSession.delete',
    description: 'Delete a logged focus session.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Focus session ID.' },
        },
        required: ['sessionId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'focusSession.delete', (obj) =>
          isNonEmptyString(obj.sessionId) ? null : 'sessionId is required.'
        ),
    },
    summarize: ({ sessionId }, state) => {
      const target = (state.focusSessions ?? []).find((s) => s.id === sessionId);
      return `Delete focus session "${target?.title ?? sessionId}"`;
    },
    execute: async ({ sessionId }, ctx) => {
      const current = ctx.getState().focusSessions ?? [];
      const prev = current.find((s) => s.id === sessionId) ?? null;
      if (!prev) throw new Error(`Focus session "${sessionId}" not found.`);
      ctx.applyPatch({ focusSessions: current.filter((s) => s.id !== sessionId) });
      await ctx.deleteDoc('focusSessions', sessionId);
      return {
        result: { deletedId: sessionId },
        undo: async () => {
          const latest = ctx.getState().focusSessions ?? [];
          ctx.applyPatch({ focusSessions: upsertById(latest, prev, true) });
          await ctx.persistDoc('focusSessions', prev.id, prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'examPrep.save': {
    name: 'examPrep.save',
    description: 'Save or update an exam preparation topic checklist.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          plan: { type: 'object', description: 'ExamPrepPlan document.' },
        },
        required: ['plan'],
      },
      validate: (input) =>
        validateRecordInput(input, 'examPrep.save', (obj) => {
          if (!isPlainObject(obj.plan)) return 'plan object is required.';
          if (!isNonEmptyString(obj.plan.examEventId)) return 'plan.examEventId is required.';
          if (!Array.isArray(obj.plan.topics)) return 'plan.topics array is required.';
          return null;
        }),
    },
    summarize: ({ plan }, state) => {
      const ev = state.academicEvents.find((e) => e.id === plan.examEventId);
      return `Update exam prep for "${ev?.title ?? plan.examEventId}" (${plan.topics.length} topics)`;
    },
    execute: async ({ plan }, ctx) => {
      const state = ctx.getState();
      const current = state.examPrepPlans ?? [];
      const docId = plan.id || plan.examEventId;
      const prev = current.find((p) => p.id === docId || p.examEventId === plan.examEventId) ?? null;
      const saved: ExamPrepPlan = {
        ...plan,
        id: docId,
        ownerId: state.ownerId,
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ examPrepPlans: upsertById(current, saved) });
      await ctx.persistDoc('examPrepPlans', saved.id, saved as unknown as Record<string, unknown>);
      return {
        result: saved,
        undo: async () => {
          const latest = ctx.getState().examPrepPlans ?? [];
          if (prev) {
            ctx.applyPatch({ examPrepPlans: upsertById(latest, prev) });
            await ctx.persistDoc('examPrepPlans', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ examPrepPlans: latest.filter((p) => p.id !== saved.id) });
            await ctx.deleteDoc('examPrepPlans', saved.id);
          }
        },
      };
    },
  },

  'courseGrade.save': {
    name: 'courseGrade.save',
    description: 'Save or update grade components and scores for a course.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          record: { type: 'object', description: 'CourseGradeRecord document.' },
        },
        required: ['record'],
      },
      validate: (input) =>
        validateRecordInput(input, 'courseGrade.save', (obj) => {
          if (!isPlainObject(obj.record)) return 'record object is required.';
          if (!isNonEmptyString(obj.record.courseId)) return 'record.courseId is required.';
          if (!Array.isArray(obj.record.components)) return 'record.components array is required.';
          return null;
        }),
    },
    summarize: ({ record }, state) => {
      const course = state.courses.find((c) => c.id === record.courseId);
      return `Update grades for ${course?.code ?? record.courseId}`;
    },
    execute: async ({ record }, ctx) => {
      const state = ctx.getState();
      const current = state.courseGrades ?? [];
      const docId = record.id || record.courseId;
      const prev = current.find((r) => r.id === docId || r.courseId === record.courseId) ?? null;
      const saved: CourseGradeRecord = {
        ...record,
        id: docId,
        ownerId: state.ownerId,
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ courseGrades: upsertById(current, saved) });
      await ctx.persistDoc('courseGrades', saved.id, saved as unknown as Record<string, unknown>);
      return {
        result: saved,
        undo: async () => {
          const latest = ctx.getState().courseGrades ?? [];
          if (prev) {
            ctx.applyPatch({ courseGrades: upsertById(latest, prev) });
            await ctx.persistDoc('courseGrades', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ courseGrades: latest.filter((r) => r.id !== saved.id) });
            await ctx.deleteDoc('courseGrades', saved.id);
          }
        },
      };
    },
  },

  'personalReminder.save': {
    name: 'personalReminder.save',
    description: 'Create or update a personal recurring reminder.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          reminder: { type: 'object', description: 'PersonalReminder document.' },
        },
        required: ['reminder'],
      },
      validate: (input) =>
        validateRecordInput(input, 'personalReminder.save', (obj) => {
          if (!isPlainObject(obj.reminder)) return 'reminder object is required.';
          if (!isNonEmptyString(obj.reminder.id)) return 'reminder.id is required.';
          if (!isNonEmptyString(obj.reminder.title)) return 'reminder.title is required.';
          if (
            typeof obj.reminder.nextDueDateLocal !== 'string' ||
            !isValidCalendarDate(obj.reminder.nextDueDateLocal)
          ) {
            return 'reminder.nextDueDateLocal must be YYYY-MM-DD.';
          }
          return null;
        }),
    },
    summarize: ({ reminder }) => `Save reminder "${reminder.title}" (${reminder.timeLocal})`,
    execute: async ({ reminder }, ctx) => {
      const state = ctx.getState();
      const current = state.personalReminders ?? [];
      const prev = current.find((r) => r.id === reminder.id) ?? null;
      const saved: PersonalReminder = {
        ...reminder,
        ownerId: state.ownerId,
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ personalReminders: upsertById(current, saved) });
      await ctx.persistDoc('personalReminders', saved.id, saved as unknown as Record<string, unknown>);
      return {
        result: saved,
        undo: async () => {
          const latest = ctx.getState().personalReminders ?? [];
          if (prev) {
            ctx.applyPatch({ personalReminders: upsertById(latest, prev) });
            await ctx.persistDoc('personalReminders', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ personalReminders: latest.filter((r) => r.id !== saved.id) });
            await ctx.deleteDoc('personalReminders', saved.id);
          }
        },
      };
    },
  },

  'personalReminder.complete': {
    name: 'personalReminder.complete',
    description: 'Mark a personal recurring reminder done and advance it to its next due date.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          reminderId: { type: 'string', description: 'Reminder ID or title query.' },
          dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD completion date.' },
        },
        required: ['reminderId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'personalReminder.complete', (obj) => {
          if (!isNonEmptyString(obj.reminderId)) return 'reminderId is required.';
          if (obj.dateLocal !== undefined && (typeof obj.dateLocal !== 'string' || !isValidCalendarDate(obj.dateLocal))) {
            return 'dateLocal must be YYYY-MM-DD.';
          }
          return null;
        }),
    },
    summarize: ({ reminderId }, state) => {
      const r = (state.personalReminders ?? []).find((x) => x.id === reminderId);
      return `Complete reminder "${r?.title ?? reminderId}"`;
    },
    execute: async ({ reminderId, dateLocal }, ctx) => {
      const state = ctx.getState();
      const current = state.personalReminders ?? [];
      const prev = current.find((r) => r.id === reminderId) ?? null;
      if (!prev) throw new Error(`Personal reminder "${reminderId}" not found.`);
      const nowDate = ctx.now ? ctx.now() : new Date();
      const todayLocal = dateLocal ?? getLocalDateParts(nowDate, state.profile.timeZone).dateLocal;
      const baseDate = todayLocal >= prev.nextDueDateLocal ? todayLocal : prev.nextDueDateLocal;
      const nextDueDateLocal = computeNextReminderDateLocal(prev, baseDate);
      const completedDates = prev.completedDates.includes(todayLocal)
        ? prev.completedDates
        : [...prev.completedDates, todayLocal].sort();
      const updated: PersonalReminder = {
        ...prev,
        nextDueDateLocal,
        snoozedUntilLocal: null,
        lastCompletedDateLocal: todayLocal,
        completedDates,
        updatedAtUtc: nowDate.toISOString(),
      };
      ctx.applyPatch({ personalReminders: upsertById(current, updated) });
      await ctx.persistDoc('personalReminders', updated.id, updated as unknown as Record<string, unknown>);
      return {
        result: updated,
        undo: async () => {
          const latest = ctx.getState().personalReminders ?? [];
          ctx.applyPatch({ personalReminders: upsertById(latest, prev) });
          await ctx.persistDoc('personalReminders', prev.id, prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'personalReminder.snooze': {
    name: 'personalReminder.snooze',
    description: 'Snooze a personal reminder by N days (default 1) or until a date.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          reminderId: { type: 'string', description: 'Reminder ID or title query.' },
          days: { type: 'integer', description: 'Days to snooze (1..30, default 1).' },
          untilDateLocal: { type: 'string', description: 'Optional YYYY-MM-DD snooze target.' },
        },
        required: ['reminderId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'personalReminder.snooze', (obj) => {
          if (!isNonEmptyString(obj.reminderId)) return 'reminderId is required.';
          if (obj.days !== undefined && (typeof obj.days !== 'number' || obj.days < 1 || obj.days > 30)) {
            return 'days must be 1..30.';
          }
          if (obj.untilDateLocal !== undefined && (typeof obj.untilDateLocal !== 'string' || !isValidCalendarDate(obj.untilDateLocal))) {
            return 'untilDateLocal must be YYYY-MM-DD.';
          }
          return null;
        }),
    },
    summarize: ({ reminderId, days, untilDateLocal }, state) => {
      const r = (state.personalReminders ?? []).find((x) => x.id === reminderId);
      return `Snooze "${r?.title ?? reminderId}" ${untilDateLocal ? `until ${untilDateLocal}` : `by ${days ?? 1}d`}`;
    },
    execute: async ({ reminderId, days = 1, untilDateLocal }, ctx) => {
      const state = ctx.getState();
      const current = state.personalReminders ?? [];
      const prev = current.find((r) => r.id === reminderId) ?? null;
      if (!prev) throw new Error(`Personal reminder "${reminderId}" not found.`);
      const nowDate = ctx.now ? ctx.now() : new Date();
      const todayLocal = getLocalDateParts(nowDate, state.profile.timeZone).dateLocal;
      const base = prev.snoozedUntilLocal && prev.snoozedUntilLocal > todayLocal
        ? prev.snoozedUntilLocal
        : todayLocal > prev.nextDueDateLocal
          ? todayLocal
          : prev.nextDueDateLocal;
      const targetSnooze = untilDateLocal ?? addDaysToLocalDate(base, Math.max(1, Math.round(days)));
      const updated: PersonalReminder = {
        ...prev,
        snoozedUntilLocal: targetSnooze,
        updatedAtUtc: nowDate.toISOString(),
      };
      ctx.applyPatch({ personalReminders: upsertById(current, updated) });
      await ctx.persistDoc('personalReminders', updated.id, updated as unknown as Record<string, unknown>);
      return {
        result: updated,
        undo: async () => {
          const latest = ctx.getState().personalReminders ?? [];
          ctx.applyPatch({ personalReminders: upsertById(latest, prev) });
          await ctx.persistDoc('personalReminders', prev.id, prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'personalReminder.delete': {
    name: 'personalReminder.delete',
    description: 'Delete a personal recurring reminder.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          reminderId: { type: 'string', description: 'Reminder ID or title query.' },
        },
        required: ['reminderId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'personalReminder.delete', (obj) =>
          isNonEmptyString(obj.reminderId) ? null : 'reminderId is required.'
        ),
    },
    summarize: ({ reminderId }, state) => {
      const r = (state.personalReminders ?? []).find((x) => x.id === reminderId);
      return `Delete reminder "${r?.title ?? reminderId}"`;
    },
    execute: async ({ reminderId }, ctx) => {
      const current = ctx.getState().personalReminders ?? [];
      const prev = current.find((r) => r.id === reminderId) ?? null;
      if (!prev) throw new Error(`Personal reminder "${reminderId}" not found.`);
      ctx.applyPatch({ personalReminders: current.filter((r) => r.id !== reminderId) });
      await ctx.deleteDoc('personalReminders', reminderId);
      return {
        result: { deletedId: reminderId },
        undo: async () => {
          const latest = ctx.getState().personalReminders ?? [];
          ctx.applyPatch({ personalReminders: upsertById(latest, prev) });
          await ctx.persistDoc('personalReminders', prev.id, prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'course.updateContact': {
    name: 'course.updateContact',
    description: 'Update professor contact info, office hours, or email subject template for a course.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          courseId: { type: 'string', description: 'Course ID.' },
          professor: { type: 'string', description: 'Professor name.' },
          professorEmail: { type: 'string', description: 'Professor email.' },
          professorPhone: { type: 'string', description: 'Optional phone.' },
          emailSubjectTemplate: { type: 'string', description: 'Subject template e.g. "[CODE] ".' },
          officeHours: { type: 'array', description: 'Office hours array.' },
        },
        required: ['courseId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'course.updateContact', (obj) => {
          if (!isNonEmptyString(obj.courseId)) return 'courseId is required.';
          if (obj.officeHours !== undefined && !Array.isArray(obj.officeHours)) {
            return 'officeHours must be an array.';
          }
          return null;
        }),
    },
    summarize: ({ courseId }, state) => {
      const c = state.courses.find((x) => x.id === courseId);
      return `Update contact info for ${c?.code ?? courseId}`;
    },
    execute: async ({ courseId, professor, professorEmail, professorPhone, emailSubjectTemplate, officeHours }, ctx) => {
      const state = ctx.getState();
      const prev = state.courses.find((c) => c.id === courseId) ?? null;
      if (!prev) throw new Error(`Course "${courseId}" not found.`);
      const updated: Course = {
        ...prev,
        ...(professor !== undefined ? { professor: professor.trim() } : {}),
        ...(professorEmail !== undefined ? { professorEmail: professorEmail.trim() || undefined } : {}),
        ...(professorPhone !== undefined ? { professorPhone: professorPhone.trim() || undefined } : {}),
        ...(emailSubjectTemplate !== undefined ? { emailSubjectTemplate: emailSubjectTemplate.trim() || undefined } : {}),
        ...(officeHours !== undefined ? { officeHours } : {}),
        updatedAtUtc: getNowIso(ctx),
      };
      ctx.applyPatch({ courses: upsertById(state.courses, updated) });
      await ctx.persistDoc('courses', updated.id, updated as unknown as Record<string, unknown>);
      return {
        result: updated,
        undo: async () => {
          const latest = ctx.getState().courses;
          ctx.applyPatch({ courses: upsertById(latest, prev) });
          await ctx.persistDoc('courses', prev.id, prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  // ---------------- S6b Actions (X10, Customization Pack, X9, X8, X7) ----------------

  'driveBackup.recordMeta': {
    name: 'driveBackup.recordMeta',
    description: 'Update Google Drive backup metadata and preferences.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { meta: { type: 'object', description: 'Partial DriveBackupMeta.' } },
        required: ['meta'],
      },
      validate: (input) =>
        validateRecordInput(input, 'driveBackup.recordMeta', (obj) =>
          isPlainObject(obj.meta) ? null : 'meta object is required.'
        ),
    },
    summarize: ({ meta }) =>
      meta.lastBackupFileName
        ? `Record Drive backup (${meta.lastBackupFileName})`
        : 'Update Drive backup settings',
    execute: async ({ meta }, ctx) => {
      const state = ctx.getState();
      const prev: DriveBackupMeta = state.driveBackupMeta ?? {
        autoBackupEnabled: true,
        includeWhiteboardImagesInBackup: false,
        recentBackups: [],
      };
      const next: DriveBackupMeta = {
        ...prev,
        ...meta,
        recentBackups: Array.isArray(meta.recentBackups) ? meta.recentBackups.slice(0, 14) : prev.recentBackups,
      };
      ctx.applyPatch({ driveBackupMeta: next });
      await ctx.persistDoc('settings', 'driveBackupMeta', {
        ...next,
        ownerId: state.ownerId,
        schemaVersion: SCHEMA_VERSION,
      });
      return {
        result: next,
        undo: async () => {
          ctx.applyPatch({ driveBackupMeta: prev });
          await ctx.persistDoc('settings', 'driveBackupMeta', {
            ...prev,
            ownerId: state.ownerId,
            schemaVersion: SCHEMA_VERSION,
          });
        },
      };
    },
  },

  'uiPrefs.update': {
    name: 'uiPrefs.update',
    description: 'Update appearance, layout, time format, Today cards, or priority preset preferences.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          patch: { type: 'object', description: 'Partial UiPrefs fields.' },
        },
        required: ['patch'],
      },
      validate: (input) =>
        validateRecordInput(input, 'uiPrefs.update', (obj) =>
          isPlainObject(obj.patch) ? null : 'patch object is required.'
        ),
    },
    summarize: ({ patch }) => {
      const keys = Object.keys(patch).slice(0, 3).join(', ');
      return keys ? `Update UI preferences (${keys})` : 'Update UI preferences';
    },
    execute: async ({ patch }, ctx) => {
      const state = ctx.getState();
      const prev = validateUiPrefs(state.uiPrefs, state.ownerId);
      const next = validateUiPrefs(
        {
          ...prev,
          ...patch,
          updatedAtUtc: getNowIso(ctx),
        },
        state.ownerId
      );
      ctx.applyPatch({ uiPrefs: next });
      await ctx.persistDoc('settings', 'uiPrefs', next as unknown as Record<string, unknown>);
      return {
        result: next,
        undo: async () => {
          ctx.applyPatch({ uiPrefs: prev });
          await ctx.persistDoc('settings', 'uiPrefs', prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'uiPrefs.reset': {
    name: 'uiPrefs.reset',
    description: 'Reset appearance, Today card layout, and priority preset back to defaults.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: { type: 'object', properties: {} },
      validate: (input) => validateRecordInput(input ?? {}, 'uiPrefs.reset'),
    },
    summarize: () => 'Reset appearance and layout to defaults',
    execute: async (_input, ctx) => {
      const state = ctx.getState();
      const prev = validateUiPrefs(state.uiPrefs, state.ownerId);
      const next: UiPrefs = {
        ...createDefaultUiPrefs(state.ownerId),
        updatedAtUtc: getNowIso(ctx),
      };
      ctx.applyPatch({ uiPrefs: next });
      await ctx.persistDoc('settings', 'uiPrefs', next as unknown as Record<string, unknown>);
      return {
        result: next,
        undo: async () => {
          ctx.applyPatch({ uiPrefs: prev });
          await ctx.persistDoc('settings', 'uiPrefs', prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'billSplit.savePerson': {
    name: 'billSplit.savePerson',
    description: 'Add or update a friend/roommate in the bill-splitting ledger.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { person: { type: 'object', description: 'SplitPerson document.' } },
        required: ['person'],
      },
      validate: (input) =>
        validateRecordInput(input, 'billSplit.savePerson', (obj) => {
          if (!isPlainObject(obj.person)) return 'person object is required.';
          if (!isNonEmptyString(obj.person.id)) return 'person.id is required.';
          if (!isNonEmptyString(obj.person.name)) return 'person.name is required.';
          return null;
        }),
    },
    summarize: ({ person }) => `Save split person "${person.name}"`,
    execute: async ({ person }, ctx) => {
      const state = ctx.getState();
      const current = state.splitPeople ?? [];
      const prev = current.find((p) => p.id === person.id) ?? null;
      const saved: SplitPerson = {
        ...person,
        ownerId: state.ownerId,
        name: person.name.trim().slice(0, 80),
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ splitPeople: upsertById(current, saved) });
      await ctx.persistDoc('splitPeople', saved.id, saved as unknown as Record<string, unknown>);
      return {
        result: saved,
        undo: async () => {
          const latest = ctx.getState().splitPeople ?? [];
          if (prev) {
            ctx.applyPatch({ splitPeople: upsertById(latest, prev) });
            await ctx.persistDoc('splitPeople', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ splitPeople: latest.filter((p) => p.id !== saved.id) });
            await ctx.deleteDoc('splitPeople', saved.id);
          }
        },
      };
    },
  },

  'billSplit.saveExpense': {
    name: 'billSplit.saveExpense',
    description: 'Save a shared bill-splitting expense with exact integer-paise shares.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { expense: { type: 'object', description: 'SplitExpense document.' } },
        required: ['expense'],
      },
      validate: (input) =>
        validateRecordInput(input, 'billSplit.saveExpense', (obj) => {
          if (!isPlainObject(obj.expense)) return 'expense object is required.';
          if (!isNonEmptyString(obj.expense.id)) return 'expense.id is required.';
          if (!isNonEmptyString(obj.expense.title)) return 'expense.title is required.';
          if (typeof obj.expense.totalPaise !== 'number' || !Number.isInteger(obj.expense.totalPaise) || obj.expense.totalPaise <= 0) {
            return 'expense.totalPaise must be a positive integer.';
          }
          if (!isNonEmptyString(obj.expense.paidByPersonId)) return 'expense.paidByPersonId is required.';
          if (!Array.isArray(obj.expense.shares) || obj.expense.shares.length === 0) {
            return 'expense.shares must be a non-empty array.';
          }
          const shareSum = (obj.expense.shares as Array<{ amountPaise?: number }>).reduce(
            (acc, s) => acc + (typeof s?.amountPaise === 'number' ? s.amountPaise : 0),
            0
          );
          if (shareSum !== obj.expense.totalPaise) {
            return 'expense.shares must sum exactly to expense.totalPaise.';
          }
          return null;
        }),
    },
    summarize: ({ expense }) => `Split ₹${(expense.totalPaise / 100).toFixed(2)} for "${expense.title}"`,
    execute: async ({ expense }, ctx) => {
      const state = ctx.getState();
      const current = state.splitExpenses ?? [];
      const prev = current.find((e) => e.id === expense.id) ?? null;
      const saved: SplitExpense = {
        ...expense,
        ownerId: state.ownerId,
        title: expense.title.trim().slice(0, 120),
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ splitExpenses: upsertById(current, saved, true) });
      await ctx.persistDoc('splitExpenses', saved.id, saved as unknown as Record<string, unknown>);
      return {
        result: saved,
        undo: async () => {
          const latest = ctx.getState().splitExpenses ?? [];
          if (prev) {
            ctx.applyPatch({ splitExpenses: upsertById(latest, prev) });
            await ctx.persistDoc('splitExpenses', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ splitExpenses: latest.filter((e) => e.id !== saved.id) });
            await ctx.deleteDoc('splitExpenses', saved.id);
          }
        },
      };
    },
  },

  'billSplit.deleteExpense': {
    name: 'billSplit.deleteExpense',
    description: 'Delete a shared bill-splitting expense.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { expenseId: { type: 'string', description: 'Split expense ID.' } },
        required: ['expenseId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'billSplit.deleteExpense', (obj) =>
          isNonEmptyString(obj.expenseId) ? null : 'expenseId is required.'
        ),
    },
    summarize: ({ expenseId }, state) => {
      const target = (state.splitExpenses ?? []).find((e) => e.id === expenseId);
      return `Delete split expense "${target?.title ?? expenseId}"`;
    },
    execute: async ({ expenseId }, ctx) => {
      const current = ctx.getState().splitExpenses ?? [];
      const prev = current.find((e) => e.id === expenseId) ?? null;
      if (!prev) throw new Error(`Split expense "${expenseId}" not found.`);
      ctx.applyPatch({ splitExpenses: current.filter((e) => e.id !== expenseId) });
      await ctx.deleteDoc('splitExpenses', expenseId);
      return {
        result: { deletedId: expenseId },
        undo: async () => {
          const latest = ctx.getState().splitExpenses ?? [];
          ctx.applyPatch({ splitExpenses: upsertById(latest, prev, true) });
          await ctx.persistDoc('splitExpenses', prev.id, prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'billSplit.recordSettlement': {
    name: 'billSplit.recordSettlement',
    description: 'Record a settle-up transfer between two people in integer paise.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { settlement: { type: 'object', description: 'SplitSettlement document.' } },
        required: ['settlement'],
      },
      validate: (input) =>
        validateRecordInput(input, 'billSplit.recordSettlement', (obj) => {
          if (!isPlainObject(obj.settlement)) return 'settlement object is required.';
          if (!isNonEmptyString(obj.settlement.id)) return 'settlement.id is required.';
          if (!isNonEmptyString(obj.settlement.fromPersonId) || !isNonEmptyString(obj.settlement.toPersonId)) {
            return 'fromPersonId and toPersonId are required.';
          }
          if (obj.settlement.fromPersonId === obj.settlement.toPersonId) {
            return 'fromPersonId and toPersonId must differ.';
          }
          if (typeof obj.settlement.amountPaise !== 'number' || !Number.isInteger(obj.settlement.amountPaise) || obj.settlement.amountPaise <= 0) {
            return 'settlement.amountPaise must be a positive integer.';
          }
          return null;
        }),
    },
    summarize: ({ settlement }) => `Record ₹${(settlement.amountPaise / 100).toFixed(2)} settlement`,
    execute: async ({ settlement }, ctx) => {
      const state = ctx.getState();
      const current = state.splitSettlements ?? [];
      const prev = current.find((s) => s.id === settlement.id) ?? null;
      const saved: SplitSettlement = {
        ...settlement,
        ownerId: state.ownerId,
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ splitSettlements: upsertById(current, saved, true) });
      await ctx.persistDoc('splitSettlements', saved.id, saved as unknown as Record<string, unknown>);
      return {
        result: saved,
        undo: async () => {
          const latest = ctx.getState().splitSettlements ?? [];
          if (prev) {
            ctx.applyPatch({ splitSettlements: upsertById(latest, prev) });
            await ctx.persistDoc('splitSettlements', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ splitSettlements: latest.filter((s) => s.id !== saved.id) });
            await ctx.deleteDoc('splitSettlements', saved.id);
          }
        },
      };
    },
  },

  'whiteboardNote.save': {
    name: 'whiteboardNote.save',
    description: 'Save a whiteboard or notebook photo note with extracted text.',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { note: { type: 'object', description: 'WhiteboardNote document.' } },
        required: ['note'],
      },
      validate: (input) =>
        validateRecordInput(input, 'whiteboardNote.save', (obj) => {
          if (!isPlainObject(obj.note)) return 'note object is required.';
          if (!isNonEmptyString(obj.note.id)) return 'note.id is required.';
          if (!isNonEmptyString(obj.note.title)) return 'note.title is required.';
          return null;
        }),
    },
    summarize: ({ note }) => `Save whiteboard note "${note.title}"`,
    execute: async ({ note }, ctx) => {
      const state = ctx.getState();
      const current = state.whiteboardNotes ?? [];
      const prev = current.find((n) => n.id === note.id) ?? null;
      const saved: WhiteboardNote = {
        ...note,
        ownerId: state.ownerId,
        title: note.title.trim().slice(0, 160),
        updatedAtUtc: getNowIso(ctx),
        schemaVersion: SCHEMA_VERSION,
      };
      ctx.applyPatch({ whiteboardNotes: upsertById(current, saved, true) });
      await ctx.persistDoc('whiteboardNotes', saved.id, saved as unknown as Record<string, unknown>);
      return {
        result: saved,
        undo: async () => {
          const latest = ctx.getState().whiteboardNotes ?? [];
          if (prev) {
            ctx.applyPatch({ whiteboardNotes: upsertById(latest, prev) });
            await ctx.persistDoc('whiteboardNotes', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ whiteboardNotes: latest.filter((n) => n.id !== saved.id) });
            await ctx.deleteDoc('whiteboardNotes', saved.id);
          }
        },
      };
    },
  },

  'whiteboardNote.delete': {
    name: 'whiteboardNote.delete',
    description: 'Delete a saved whiteboard or notebook photo note.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { noteId: { type: 'string', description: 'Whiteboard note ID.' } },
        required: ['noteId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'whiteboardNote.delete', (obj) =>
          isNonEmptyString(obj.noteId) ? null : 'noteId is required.'
        ),
    },
    summarize: ({ noteId }, state) => {
      const target = (state.whiteboardNotes ?? []).find((n) => n.id === noteId);
      return `Delete whiteboard note "${target?.title ?? noteId}"`;
    },
    execute: async ({ noteId }, ctx) => {
      const current = ctx.getState().whiteboardNotes ?? [];
      const prev = current.find((n) => n.id === noteId) ?? null;
      if (!prev) throw new Error(`Whiteboard note "${noteId}" not found.`);
      ctx.applyPatch({ whiteboardNotes: current.filter((n) => n.id !== noteId) });
      await ctx.deleteDoc('whiteboardNotes', noteId);
      return {
        result: { deletedId: noteId },
        undo: async () => {
          const latest = ctx.getState().whiteboardNotes ?? [];
          ctx.applyPatch({ whiteboardNotes: upsertById(latest, prev, true) });
          await ctx.persistDoc('whiteboardNotes', prev.id, prev as unknown as Record<string, unknown>);
        },
      };
    },
  },

  'lectureRecap.save': {
    name: 'lectureRecap.save',
    description: 'Save a reviewed lecture recap (audio is deleted unless keepAudio is true).',
    riskLevel: 'low',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: {
          recap: { type: 'object', description: 'LectureRecap document.' },
          keepAudio: { type: 'boolean', description: 'Keep audio clip (default false).' },
        },
        required: ['recap'],
      },
      validate: (input) =>
        validateRecordInput(input, 'lectureRecap.save', (obj) => {
          if (!isPlainObject(obj.recap)) return 'recap object is required.';
          if (!isNonEmptyString(obj.recap.id)) return 'recap.id is required.';
          if (!isNonEmptyString(obj.recap.title)) return 'recap.title is required.';
          return null;
        }),
    },
    summarize: ({ recap }) => `Save lecture recap "${recap.title}"`,
    execute: async ({ recap, keepAudio = false }, ctx) => {
      const state = ctx.getState();
      const current = state.lectureRecaps ?? [];
      const prev = current.find((r) => r.id === recap.id) ?? null;
      const prepared = prepareLectureRecapForSave(
        {
          ...recap,
          ownerId: state.ownerId,
          title: recap.title.trim().slice(0, 160),
          updatedAtUtc: getNowIso(ctx),
          schemaVersion: SCHEMA_VERSION,
        },
        Boolean(keepAudio || recap.audioKept)
      );
      ctx.applyPatch({ lectureRecaps: upsertById(current, prepared, true) });
      await ctx.persistDoc('lectureRecaps', prepared.id, prepared as unknown as Record<string, unknown>);
      return {
        result: prepared,
        undo: async () => {
          const latest = ctx.getState().lectureRecaps ?? [];
          if (prev) {
            ctx.applyPatch({ lectureRecaps: upsertById(latest, prev) });
            await ctx.persistDoc('lectureRecaps', prev.id, prev as unknown as Record<string, unknown>);
          } else {
            ctx.applyPatch({ lectureRecaps: latest.filter((r) => r.id !== prepared.id) });
            await ctx.deleteDoc('lectureRecaps', prepared.id);
          }
        },
      };
    },
  },

  'lectureRecap.delete': {
    name: 'lectureRecap.delete',
    description: 'Delete a saved lecture recap.',
    riskLevel: 'medium',
    schema: {
      jsonSchema: {
        type: 'object',
        properties: { recapId: { type: 'string', description: 'Lecture recap ID.' } },
        required: ['recapId'],
      },
      validate: (input) =>
        validateRecordInput(input, 'lectureRecap.delete', (obj) =>
          isNonEmptyString(obj.recapId) ? null : 'recapId is required.'
        ),
    },
    summarize: ({ recapId }, state) => {
      const target = (state.lectureRecaps ?? []).find((r) => r.id === recapId);
      return `Delete lecture recap "${target?.title ?? recapId}"`;
    },
    execute: async ({ recapId }, ctx) => {
      const current = ctx.getState().lectureRecaps ?? [];
      const prev = current.find((r) => r.id === recapId) ?? null;
      if (!prev) throw new Error(`Lecture recap "${recapId}" not found.`);
      ctx.applyPatch({ lectureRecaps: current.filter((r) => r.id !== recapId) });
      await ctx.deleteDoc('lectureRecaps', recapId);
      return {
        result: { deletedId: recapId },
        undo: async () => {
          const latest = ctx.getState().lectureRecaps ?? [];
          ctx.applyPatch({ lectureRecaps: upsertById(latest, prev, true) });
          await ctx.persistDoc('lectureRecaps', prev.id, prev as unknown as Record<string, unknown>);
        },
      };
    },
  },
};

export function listRegisteredActions(): ActionMetadata[] {
  return (Object.values(ACTION_REGISTRY) as Array<ActionDefinition<ActionName, unknown, unknown>>).map(
    (def) => ({
      name: def.name,
      description: def.description,
      riskLevel: def.riskLevel,
      jsonSchema: def.schema.jsonSchema,
    })
  );
}

export function createActionDispatcher(
  ctx: ActionExecutionContext,
  undoStack: ActionUndoStack = new ActionUndoStack(),
  onUndoStackChange?: () => void
) {
  let seq = 0;

  async function dispatch<K extends ActionName>(
    actionName: K,
    rawInput: ActionInputMap[K]
  ): Promise<ActionDispatchResult> {
    const def = ACTION_REGISTRY[actionName] as ActionDefinition<K, ActionInputMap[K], unknown> | undefined;
    if (!def) {
      return { ok: false, actionName, error: `Unknown action: ${String(actionName)}` };
    }

    const validation = def.schema.validate(rawInput);
    if (validation.ok === false) {
      return { ok: false, actionName, error: validation.error };
    }

    const stateBefore = ctx.getState();
    const summary = def.summarize(validation.data, stateBefore);
    const { result, undo } = await def.execute(validation.data, ctx);

    seq += 1;
    const executedAtUtc = getNowIso(ctx);
    const undoEntryId = `undo_${seq}_${Date.now()}`;
    undoStack.push({
      id: undoEntryId,
      actionName,
      summary,
      riskLevel: def.riskLevel,
      executedAtUtc,
      undo,
    });
    onUndoStackChange?.();

    return {
      ok: true,
      actionName,
      summary,
      riskLevel: def.riskLevel,
      result,
      undoEntryId,
    };
  }

  async function undoLast(): Promise<UndoResult> {
    const entry = undoStack.pop();
    if (!entry) {
      return { ok: false, error: 'Nothing to undo.' };
    }
    await entry.undo();
    onUndoStackChange?.();
    return {
      ok: true,
      actionName: entry.actionName,
      summary: entry.summary,
    };
  }

  async function undoById(undoEntryId: string): Promise<UndoResult> {
    const entry = undoStack.removeById(undoEntryId);
    if (!entry) {
      return { ok: false, error: 'Undo entry no longer available (expired from 20-item stack or already undone).' };
    }
    await entry.undo();
    onUndoStackChange?.();
    return {
      ok: true,
      actionName: entry.actionName,
      summary: entry.summary,
    };
  }

  return {
    dispatch,
    undoLast,
    undoById,
    undoStack,
    listActions: listRegisteredActions,
  };
}
