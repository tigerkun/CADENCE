import { CURATED_EXERCISES } from '../data/exercises';
import { createSampleCampusData } from '../data/sampleCampus';
import { buildAttendanceLogId } from '../lib/attendance';
import { dayOfWeekForLocalDate, getLocalDateParts, isValidCalendarDate } from '../lib/dates';
import { detectExercisePR, lbToKg } from '../lib/gymEngine';
import { setHabitDateCompletion, toggleHabitDate } from '../lib/habits';
import { getNextWorkoutSessionIndex } from '../lib/semesterCalendar';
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
  type DailyHabit,
  type DailyMetric,
  type DayOrderOverride,
  type GymDay,
  type HubTab,
  type MealType,
  type MessSchedule,
  type PaymentItem,
  type PaymentReviewItem,
  type RecurringDue,
  type TaskItem,
  type UserProfile,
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
      ctx.applyPatch({ tasks: state.tasks.filter((t) => t.id !== taskId) });
      await ctx.deleteDoc('tasks', taskId);
      return {
        result: { deletedId: taskId },
        undo: async () => {
          if (!existing) return;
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
            enum: ['classes', 'deadlines', 'homework', 'exams', 'gym', 'meals', 'holidays', 'dues', 'googleEvents'],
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
