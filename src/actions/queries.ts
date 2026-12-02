import { computeCourseAttendance, type AttendanceSummary } from '../lib/attendance';
import { addDaysToLocalDate, dayOfWeekForLocalDate, getLocalDateParts, timeLocalToMinutes } from '../lib/dates';
import {
  selectBestExercisesForDay,
  type DailyWorkoutSelection,
} from '../lib/gymEngine';
import { computeHabitStreak } from '../lib/habits';
import { partitionAndRankTasks } from '../lib/priority';
import {
  computeDayWorkload,
  detectMergedCrunchRanges,
  expandClassesForVisibleRange,
  type CrunchBannerRange,
  type DayWorkloadSummary,
} from '../lib/semesterCalendar';
import type {
  AcademicEvent,
  Course,
  PaymentItem,
  TaskItem,
  WorkoutLog,
} from '../types/cadence';
import type { ActionJsonSchema, CadenceStateSnapshot } from './types';

export interface ScheduledClassSummary {
  courseId: string;
  code: string;
  name: string;
  blockId: string;
  startLocal: string;
  endLocal: string;
  location?: string;
  attendanceStatus: 'attended' | 'missed' | 'cancelled' | null;
}

export interface TodayScheduleQueryResult {
  dateLocal: string;
  effectiveDayOfWeek: number;
  dayOrderNote?: string;
  isHolidayOrBreak: boolean;
  classes: ScheduledClassSummary[];
  events: AcademicEvent[];
}

/**
 * Pure deterministic read-only query for a date's classes (respecting holidays & day-order overrides).
 */
export function queryTodaySchedule(
  state: CadenceStateSnapshot,
  dateLocal?: string,
  now: Date = new Date()
): TodayScheduleQueryResult {
  const targetDate = dateLocal ?? getLocalDateParts(now, state.profile.timeZone).dateLocal;
  const override = state.dayOrderOverrides.find((o) => o.dateLocal === targetDate);
  const effectiveDayOfWeek = override ? override.followsDayOfWeek : dayOfWeekForLocalDate(targetDate);
  const eventsForDay = state.academicEvents.filter(
    (e) => e.startDate <= targetDate && e.endDate >= targetDate
  );
  const isHolidayOrBreak = eventsForDay.some((e) => e.type === 'holiday' || e.type === 'break');

  const expandedMap = expandClassesForVisibleRange({
    courses: state.courses,
    term: state.academicTerm,
    academicEvents: state.academicEvents,
    dayOrderOverrides: state.dayOrderOverrides,
    attendanceLogs: state.attendanceLogs,
    rangeStart: targetDate,
    rangeEnd: targetDate,
  });
  const occurrences = isHolidayOrBreak ? [] : (expandedMap.get(targetDate) ?? []);

  return {
    dateLocal: targetDate,
    effectiveDayOfWeek,
    dayOrderNote: override?.label,
    isHolidayOrBreak,
    classes: occurrences.map((cls) => ({
      courseId: cls.course.id,
      code: cls.course.code,
      name: cls.course.name,
      blockId: cls.block.blockId,
      startLocal: cls.block.startLocal,
      endLocal: cls.block.endLocal,
      location: cls.course.location,
      attendanceStatus: cls.attendanceStatus ?? null,
    })),
    events: eventsForDay,
  };
}

/**
 * Finds the next upcoming (or currently active) class today.
 */
export function queryNextClass(
  state: CadenceStateSnapshot,
  now: Date = new Date()
): { status: 'in_progress' | 'upcoming' | 'done_for_today'; classItem: ScheduledClassSummary | null } {
  const parts = getLocalDateParts(now, state.profile.timeZone);
  const schedule = queryTodaySchedule(state, parts.dateLocal, now);
  const nowMin = parts.hour * 60 + parts.minute;

  for (const cls of schedule.classes) {
    const startMin = timeLocalToMinutes(cls.startLocal);
    const endMin = timeLocalToMinutes(cls.endLocal);
    if (nowMin >= startMin && nowMin < endMin) {
      return { status: 'in_progress', classItem: cls };
    }
    if (startMin > nowMin) {
      return { status: 'upcoming', classItem: cls };
    }
  }
  return { status: 'done_for_today', classItem: null };
}

/**
 * Deterministic ranked pending tasks query (optional courseId or limit filter).
 */
export function queryPendingTasks(
  state: CadenceStateSnapshot,
  opts?: { courseId?: string; includeStale?: boolean; limit?: number; now?: Date }
): Array<{ task: TaskItem; priorityScore: number }> {
  const now = opts?.now ?? new Date();
  const { activeRanked, staleOverdue } = partitionAndRankTasks(state.tasks, now);
  const combined = opts?.includeStale ? [...activeRanked, ...staleOverdue] : activeRanked;
  const filtered = opts?.courseId
    ? combined.filter((x) => x.task.courseId === opts.courseId)
    : combined;
  const mapped = filtered.map((x) => ({ task: x.task, priorityScore: x.priority.total }));
  return typeof opts?.limit === 'number' ? mapped.slice(0, Math.max(0, opts.limit)) : mapped;
}

/**
 * Deterministic upcoming deadlines across both tasks and exam academicEvents within `withinDays`.
 */
export function queryUpcomingDeadlines(
  state: CadenceStateSnapshot,
  opts?: { withinDays?: number; now?: Date }
): Array<{
  kind: 'task' | 'exam';
  id: string;
  title: string;
  courseId?: string;
  dateLocal: string;
  dueAtUtc?: string | null;
}> {
  const now = opts?.now ?? new Date();
  const withinDays = opts?.withinDays ?? 7;
  const tz = state.profile.timeZone;
  const todayLocal = getLocalDateParts(now, tz).dateLocal;
  const cutoffLocal = addDaysToLocalDate(todayLocal, withinDays);

  const results: Array<{
    kind: 'task' | 'exam';
    id: string;
    title: string;
    courseId?: string;
    dateLocal: string;
    dueAtUtc?: string | null;
  }> = [];

  for (const task of state.tasks) {
    if (task.completed || task.archived || task.classroomSubmissionState === 'TURNED_IN' || !task.dueAtUtc) {
      continue;
    }
    const dLocal = getLocalDateParts(new Date(task.dueAtUtc), tz).dateLocal;
    if (dLocal >= todayLocal && dLocal <= cutoffLocal) {
      results.push({
        kind: 'task',
        id: task.id,
        title: task.title,
        courseId: task.courseId,
        dateLocal: dLocal,
        dueAtUtc: task.dueAtUtc,
      });
    }
  }

  for (const ev of state.academicEvents) {
    if (ev.type !== 'exam' && ev.type !== 'exam_week') continue;
    if (ev.startDate >= todayLocal && ev.startDate <= cutoffLocal) {
      results.push({
        kind: 'exam',
        id: ev.id,
        title: ev.title,
        courseId: ev.courseId,
        dateLocal: ev.startDate,
      });
    }
  }

  return results.sort((a, b) => a.dateLocal.localeCompare(b.dateLocal));
}

/**
 * Deterministic attendance metrics for all courses (or a single courseId).
 */
export function queryAttendanceSummary(
  state: CadenceStateSnapshot,
  courseId?: string
): Array<{ course: Course; summary: AttendanceSummary }> {
  const targetCourses = courseId ? state.courses.filter((c) => c.id === courseId) : state.courses;
  return targetCourses.map((course) => ({
    course,
    summary: computeCourseAttendance(
      course,
      state.academicTerm,
      state.attendanceLogs,
      state.profile.attendanceMode,
      state.profile.defaultTargetAttendancePct,
      state.academicEvents,
      state.dayOrderOverrides
    ),
  }));
}

/**
 * Finds courses currently below the target attendance percentage or with 0 skips left.
 */
export function queryCourseAttendanceRisk(
  state: CadenceStateSnapshot
): Array<{ course: Course; summary: AttendanceSummary }> {
  return queryAttendanceSummary(state).filter(
    ({ summary }) => summary.mustAttendNext > 0 || summary.canSkip === 0
  );
}

/**
 * Deterministic spending summary over the last N days (default 30 days) or a specific YYYY-MM month.
 */
export function querySpendingSummary(
  state: CadenceStateSnapshot,
  opts?: { monthPrefix?: string; lastDays?: number; now?: Date }
): {
  totalInr: number;
  count: number;
  byCategory: Record<string, number>;
  payments: PaymentItem[];
} {
  const now = opts?.now ?? new Date();
  const tz = state.profile.timeZone;
  const todayLocal = getLocalDateParts(now, tz).dateLocal;
  const cutoffLocal = opts?.lastDays ? addDaysToLocalDate(todayLocal, -Math.max(1, opts.lastDays)) : null;

  const matched = state.payments.filter((p) => {
    const pDate = getLocalDateParts(new Date(p.timestampUtc), tz).dateLocal;
    if (opts?.monthPrefix) return pDate.startsWith(opts.monthPrefix);
    if (cutoffLocal) return pDate >= cutoffLocal && pDate <= todayLocal;
    return true;
  });

  const byCategory: Record<string, number> = {};
  let totalInr = 0;
  for (const p of matched) {
    totalInr += p.amount;
    byCategory[p.category] = (byCategory[p.category] ?? 0) + p.amount;
  }

  return { totalInr, count: matched.length, byCategory, payments: matched };
}

/**
 * Deterministic daily habits progress and streak status for a local date.
 */
export function queryDailyHabitsStatus(
  state: CadenceStateSnapshot,
  dateLocal?: string,
  now: Date = new Date()
): {
  dateLocal: string;
  completedCount: number;
  totalCount: number;
  pendingTitles: string[];
  habits: Array<{ id: string; title: string; completedToday: boolean; currentStreak: number }>;
} {
  const targetDate = dateLocal ?? getLocalDateParts(now, state.profile.timeZone).dateLocal;
  const items = state.habits.map((h) => ({
    id: h.id,
    title: h.title,
    completedToday: h.completedDates.includes(targetDate),
    currentStreak: computeHabitStreak(h.completedDates, targetDate).currentStreak,
  }));
  return {
    dateLocal: targetDate,
    completedCount: items.filter((i) => i.completedToday).length,
    totalCount: items.length,
    pendingTitles: items.filter((i) => !i.completedToday).map((i) => i.title),
    habits: items,
  };
}

/**
 * Deterministic gym workout summary over the last N days (default 7 days).
 */
export function queryWorkoutSummary(
  state: CadenceStateSnapshot,
  opts?: { lastDays?: number; now?: Date }
): {
  totalSessions: number;
  totalDurationMin: number;
  logs: WorkoutLog[];
} {
  const now = opts?.now ?? new Date();
  const days = opts?.lastDays ?? 7;
  const todayLocal = getLocalDateParts(now, state.profile.timeZone).dateLocal;
  const cutoffLocal = addDaysToLocalDate(todayLocal, -Math.max(1, days));
  const logs = state.workoutLogs.filter((w) => w.dateLocal >= cutoffLocal && w.dateLocal <= todayLocal);
  const totalDurationMin = logs.reduce((acc, w) => acc + (w.durationMinutes ?? 0), 0);
  return { totalSessions: logs.length, totalDurationMin, logs };
}

/**
 * Deterministic "What's today's workout?" query applying equipment filter, weekly rotation,
 * and 48h/sleep recovery awareness from src/lib/gymEngine.ts.
 */
export function queryTodayWorkout(
  state: CadenceStateSnapshot,
  dateLocal?: string,
  now: Date = new Date()
): DailyWorkoutSelection {
  const tz = state.profile.timeZone || 'Asia/Kolkata';
  const targetDate = dateLocal ?? getLocalDateParts(now, tz).dateLocal;
  const dow = dayOfWeekForLocalDate(targetDate);
  const gymDay = state.gymDays.find((g) => g.dayOfWeek === dow);
  return selectBestExercisesForDay({
    gymDay,
    dateLocal: targetDate,
    availableEquipment: state.profile.gymEquipment,
    workoutLogs: state.workoutLogs,
    dailyMetrics: state.dailyMetrics,
    recoverySuggestionsEnabled: state.profile.recoverySuggestionsEnabled ?? true,
    defaultRestSeconds: state.profile.defaultRestSeconds ?? 90,
  });
}

/**
 * Deterministic local text search across courses, tasks, academic events, and payments.
 */
export function queryLocalSearch(
  state: CadenceStateSnapshot,
  queryText: string
): {
  courses: Course[];
  tasks: TaskItem[];
  events: AcademicEvent[];
  payments: PaymentItem[];
} {
  const q = queryText.trim().toLowerCase();
  if (!q) {
    return { courses: [], tasks: [], events: [], payments: [] };
  }
  return {
    courses: state.courses.filter(
      (c) =>
        c.code.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        (c.professor || '').toLowerCase().includes(q)
    ),
    tasks: state.tasks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        (t.subjectLabel || '').toLowerCase().includes(q) ||
        (t.notes || '').toLowerCase().includes(q)
    ),
    events: state.academicEvents.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        (e.room || '').toLowerCase().includes(q) ||
        (e.notes || '').toLowerCase().includes(q)
    ),
    payments: state.payments.filter(
      (p) =>
        p.merchant.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.notes || '').toLowerCase().includes(q)
    ),
  };
}

function minutesToTimeLocal(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export interface FreeSlotWindow {
  startLocal: string;
  endLocal: string;
  durationMinutes: number;
}

export interface FreeSlotsQueryResult {
  dateLocal: string;
  minMinutes: number;
  windowStartLocal: string;
  windowEndLocal: string;
  busyBlocks: Array<{ startLocal: string; endLocal: string; label: string }>;
  freeSlots: FreeSlotWindow[];
}

/**
 * Deterministic free-slot finder for a local date between 07:00 and 23:00.
 * Subtracts non-cancelled scheduled classes (honoring holidays & day-order overrides),
 * timed academic events/exams, gym sessions, and timed Google Calendar events.
 */
export function queryFreeSlots(
  state: CadenceStateSnapshot,
  dateLocal?: string,
  minMinutes = 30,
  now: Date = new Date()
): FreeSlotsQueryResult {
  const tz = state.profile.timeZone;
  const targetDate = dateLocal ?? getLocalDateParts(now, tz).dateLocal;
  const safeMin = Math.max(5, Math.min(480, Math.floor(minMinutes || 30)));
  const DAY_START = 7 * 60; // 07:00
  const DAY_END = 23 * 60; // 23:00

  const schedule = queryTodaySchedule(state, targetDate, now);
  const rawBusy: Array<{ start: number; end: number; label: string }> = [];

  for (const cls of schedule.classes) {
    if (cls.attendanceStatus === 'cancelled') continue;
    const s = timeLocalToMinutes(cls.startLocal);
    const e = timeLocalToMinutes(cls.endLocal);
    if (e > s) {
      rawBusy.push({ start: s, end: e, label: `${cls.code} ${cls.name}` });
    }
  }

  for (const ev of schedule.events) {
    if (ev.allDay || !ev.startTimeLocal) continue;
    const s = timeLocalToMinutes(ev.startTimeLocal);
    const e = ev.endTimeLocal ? timeLocalToMinutes(ev.endTimeLocal) : s + 60;
    if (e > s) {
      rawBusy.push({ start: s, end: e, label: ev.title });
    }
  }

  const dow = dayOfWeekForLocalDate(targetDate);
  const gymDay = state.gymDays.find((g) => g.dayOfWeek === dow);
  if (gymDay && gymDay.exercises.length > 0 && gymDay.startLocal && gymDay.endLocal) {
    const s = timeLocalToMinutes(gymDay.startLocal);
    const e = timeLocalToMinutes(gymDay.endLocal);
    if (e > s) {
      rawBusy.push({ start: s, end: e, label: `Gym: ${gymDay.focusTitle}` });
    }
  }

  for (const gev of state.calendarEvents) {
    if (gev.allDay) continue;
    const startMs = Date.parse(gev.startIso);
    const endMs = Date.parse(gev.endIso);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) continue;
    const sp = getLocalDateParts(new Date(startMs), tz);
    const ep = getLocalDateParts(new Date(endMs - 1), tz);
    if (sp.dateLocal > targetDate || ep.dateLocal < targetDate) continue;
    const s = sp.dateLocal === targetDate ? sp.hour * 60 + sp.minute : DAY_START;
    const e = ep.dateLocal === targetDate ? ep.hour * 60 + ep.minute + 1 : DAY_END;
    if (e > s) {
      rawBusy.push({ start: s, end: e, label: gev.summary });
    }
  }

  // Clamp to [DAY_START, DAY_END] and merge overlapping intervals
  const clamped = rawBusy
    .map((b) => ({
      start: Math.max(DAY_START, b.start),
      end: Math.min(DAY_END, b.end),
      label: b.label,
    }))
    .filter((b) => b.end > b.start)
    .sort((a, b) => a.start - b.start);

  const merged: Array<{ start: number; end: number }> = [];
  for (const b of clamped) {
    const prev = merged[merged.length - 1];
    if (!prev || b.start > prev.end) {
      merged.push({ start: b.start, end: b.end });
    } else {
      prev.end = Math.max(prev.end, b.end);
    }
  }

  const freeSlots: FreeSlotWindow[] = [];
  let cursor = DAY_START;
  for (const b of merged) {
    if (b.start - cursor >= safeMin) {
      freeSlots.push({
        startLocal: minutesToTimeLocal(cursor),
        endLocal: minutesToTimeLocal(b.start),
        durationMinutes: b.start - cursor,
      });
    }
    cursor = Math.max(cursor, b.end);
  }
  if (DAY_END - cursor >= safeMin) {
    freeSlots.push({
      startLocal: minutesToTimeLocal(cursor),
      endLocal: minutesToTimeLocal(DAY_END),
      durationMinutes: DAY_END - cursor,
    });
  }

  return {
    dateLocal: targetDate,
    minMinutes: safeMin,
    windowStartLocal: minutesToTimeLocal(DAY_START),
    windowEndLocal: minutesToTimeLocal(DAY_END),
    busyBlocks: clamped.map((b) => ({
      startLocal: minutesToTimeLocal(b.start),
      endLocal: minutesToTimeLocal(b.end),
      label: b.label,
    })),
    freeSlots,
  };
}

export interface WeekWorkloadQueryResult {
  startDate: string;
  endDate: string;
  totalGradedTasks: number;
  totalExams: number;
  totalClasses: number;
  heaviestDay: DayWorkloadSummary | null;
  crunchRanges: CrunchBannerRange[];
  days: Array<DayWorkloadSummary & { classCount: number }>;
}

/**
 * Deterministic 7-day workload query combining task intensity, exams, crunch ranges, and class counts.
 */
export function queryWeekWorkload(
  state: CadenceStateSnapshot,
  startDateLocal?: string,
  now: Date = new Date()
): WeekWorkloadQueryResult {
  const tz = state.profile.timeZone;
  const startDate = startDateLocal ?? getLocalDateParts(now, tz).dateLocal;
  const endDate = addDaysToLocalDate(startDate, 6);

  const expandedClasses = expandClassesForVisibleRange({
    courses: state.courses,
    term: state.academicTerm,
    academicEvents: state.academicEvents,
    dayOrderOverrides: state.dayOrderOverrides,
    attendanceLogs: state.attendanceLogs,
    rangeStart: startDate,
    rangeEnd: endDate,
  });

  const days: Array<DayWorkloadSummary & { classCount: number }> = [];
  let totalGradedTasks = 0;
  let totalExams = 0;
  let totalClasses = 0;
  let heaviestDay: DayWorkloadSummary | null = null;

  for (let i = 0; i < 7; i++) {
    const d = addDaysToLocalDate(startDate, i);
    const w = computeDayWorkload({
      dateLocal: d,
      tasks: state.tasks,
      academicEvents: state.academicEvents,
      timeZone: tz,
      now,
    });
    const clsForDay = (expandedClasses.get(d) ?? []).filter(
      (occ) => !occ.isHoliday && occ.attendanceStatus !== 'cancelled'
    );
    days.push({ ...w, classCount: clsForDay.length });
    totalGradedTasks += Math.max(0, w.gradedCount - w.examCount);
    totalExams += w.examCount;
    totalClasses += clsForDay.length;
    if (!heaviestDay || w.totalIntensity > heaviestDay.totalIntensity) {
      heaviestDay = w;
    }
  }

  const crunchRanges = detectMergedCrunchRanges({
    rangeStart: startDate,
    rangeEnd: endDate,
    tasks: state.tasks,
    academicEvents: state.academicEvents,
    timeZone: tz,
  });

  return {
    startDate,
    endDate,
    totalGradedTasks,
    totalExams,
    totalClasses,
    heaviestDay,
    crunchRanges,
    days,
  };
}

// ---------------- Single-Source-of-Truth Read-Only Query Registry (13 Queries) ----------------

export type QueryName =
  | 'queryTodaySchedule'
  | 'queryNextClass'
  | 'queryPendingTasks'
  | 'queryUpcomingDeadlines'
  | 'queryAttendanceSummary'
  | 'queryCourseAttendanceRisk'
  | 'querySpendingSummary'
  | 'queryDailyHabitsStatus'
  | 'queryWorkoutSummary'
  | 'queryTodayWorkout'
  | 'queryLocalSearch'
  | 'queryFreeSlots'
  | 'queryWeekWorkload';

export interface QueryDefinition {
  name: QueryName;
  description: string;
  jsonSchema: ActionJsonSchema;
  execute: (state: CadenceStateSnapshot, args: Record<string, unknown>, now?: Date) => unknown;
}

export const QUERY_REGISTRY: Record<QueryName, QueryDefinition> = {
  queryTodaySchedule: {
    name: 'queryTodaySchedule',
    description: 'Read classes and academic events scheduled for today or a specific YYYY-MM-DD local date.',
    jsonSchema: {
      type: 'object',
      properties: {
        dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today).' },
      },
    },
    execute: (state, args, now) =>
      queryTodaySchedule(
        state,
        typeof args.dateLocal === 'string' && args.dateLocal ? args.dateLocal : undefined,
        now
      ),
  },
  queryNextClass: {
    name: 'queryNextClass',
    description: 'Find the student’s currently in-progress or next upcoming class today.',
    jsonSchema: { type: 'object', properties: {} },
    execute: (state, _args, now) => queryNextClass(state, now),
  },
  queryPendingTasks: {
    name: 'queryPendingTasks',
    description: 'List ranked pending homework tasks, optionally filtered by courseId or limit.',
    jsonSchema: {
      type: 'object',
      properties: {
        courseId: { type: 'string', description: 'Optional courseId filter.' },
        courseQuery: { type: 'string', description: 'Optional course code/name/acronym if courseId is unknown.' },
        limit: { type: 'integer', description: 'Optional maximum number of tasks to return.' },
      },
    },
    execute: (state, args, now) =>
      queryPendingTasks(state, {
        courseId: typeof args.courseId === 'string' && args.courseId ? args.courseId : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        now,
      }),
  },
  queryUpcomingDeadlines: {
    name: 'queryUpcomingDeadlines',
    description: 'List upcoming task deadlines and exams within N days (default 7).',
    jsonSchema: {
      type: 'object',
      properties: {
        withinDays: { type: 'integer', description: 'Number of days ahead to check (default 7).' },
      },
    },
    execute: (state, args, now) =>
      queryUpcomingDeadlines(state, {
        withinDays: typeof args.withinDays === 'number' ? args.withinDays : 7,
        now,
      }),
  },
  queryAttendanceSummary: {
    name: 'queryAttendanceSummary',
    description: 'Get attendance percentage, skips left, and required classes for all courses or one course.',
    jsonSchema: {
      type: 'object',
      properties: {
        courseId: { type: 'string', description: 'Optional courseId to inspect.' },
        courseQuery: { type: 'string', description: 'Optional course code/name/acronym if courseId is unknown.' },
      },
    },
    execute: (state, args) =>
      queryAttendanceSummary(
        state,
        typeof args.courseId === 'string' && args.courseId ? args.courseId : undefined
      ),
  },
  queryCourseAttendanceRisk: {
    name: 'queryCourseAttendanceRisk',
    description: 'List courses that are below target attendance or have zero skips remaining.',
    jsonSchema: { type: 'object', properties: {} },
    execute: (state) => queryCourseAttendanceRisk(state),
  },
  querySpendingSummary: {
    name: 'querySpendingSummary',
    description: 'Compute total INR spending and category breakdown for a month (YYYY-MM) or last N days.',
    jsonSchema: {
      type: 'object',
      properties: {
        monthPrefix: { type: 'string', description: 'Optional YYYY-MM prefix.' },
        lastDays: { type: 'integer', description: 'Optional trailing day count (e.g. 7 or 30).' },
      },
    },
    execute: (state, args, now) =>
      querySpendingSummary(state, {
        monthPrefix: typeof args.monthPrefix === 'string' && args.monthPrefix ? args.monthPrefix : undefined,
        lastDays: typeof args.lastDays === 'number' ? args.lastDays : undefined,
        now,
      }),
  },
  queryDailyHabitsStatus: {
    name: 'queryDailyHabitsStatus',
    description: 'Check which daily habits are completed or still pending today (or on a given YYYY-MM-DD date).',
    jsonSchema: {
      type: 'object',
      properties: {
        dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today).' },
      },
    },
    execute: (state, args, now) =>
      queryDailyHabitsStatus(
        state,
        typeof args.dateLocal === 'string' && args.dateLocal ? args.dateLocal : undefined,
        now
      ),
  },
  queryWorkoutSummary: {
    name: 'queryWorkoutSummary',
    description: 'Summarize completed gym workouts over the last N days (default 7).',
    jsonSchema: {
      type: 'object',
      properties: {
        lastDays: { type: 'integer', description: 'Number of past days to summarize (default 7).' },
      },
    },
    execute: (state, args, now) =>
      queryWorkoutSummary(state, {
        lastDays: typeof args.lastDays === 'number' ? args.lastDays : 7,
        now,
      }),
  },
  queryTodayWorkout: {
    name: 'queryTodayWorkout',
    description: 'Read today’s planned gym workout focus and best curated exercises adjusted for equipment, rotation, and recovery.',
    jsonSchema: {
      type: 'object',
      properties: {
        dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today).' },
      },
    },
    execute: (state, args, now) =>
      queryTodayWorkout(
        state,
        typeof args.dateLocal === 'string' && args.dateLocal ? args.dateLocal : undefined,
        now
      ),
  },
  queryLocalSearch: {
    name: 'queryLocalSearch',
    description: 'Search across local courses, tasks, academic events, and payments by keyword.',
    jsonSchema: {
      type: 'object',
      properties: {
        queryText: { type: 'string', description: 'Keyword to search for.' },
      },
      required: ['queryText'],
    },
    execute: (state, args) => queryLocalSearch(state, String(args.queryText ?? '')),
  },
  queryFreeSlots: {
    name: 'queryFreeSlots',
    description: 'Find free time windows on a local date (YYYY-MM-DD) of at least minMinutes duration.',
    jsonSchema: {
      type: 'object',
      properties: {
        dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today).' },
        minMinutes: { type: 'integer', description: 'Minimum slot duration in minutes (default 30).' },
      },
    },
    execute: (state, args, now) =>
      queryFreeSlots(
        state,
        typeof args.dateLocal === 'string' && args.dateLocal ? args.dateLocal : undefined,
        typeof args.minMinutes === 'number' ? args.minMinutes : 30,
        now
      ),
  },
  queryWeekWorkload: {
    name: 'queryWeekWorkload',
    description: 'Compute how heavy the next 7 days are (graded tasks, exams, classes, heaviest day, crunch ranges).',
    jsonSchema: {
      type: 'object',
      properties: {
        startDateLocal: { type: 'string', description: 'Optional YYYY-MM-DD start date (defaults to today).' },
      },
    },
    execute: (state, args, now) =>
      queryWeekWorkload(
        state,
        typeof args.startDateLocal === 'string' && args.startDateLocal ? args.startDateLocal : undefined,
        now
      ),
  },
};

export function listRegisteredQueries(): Array<{
  name: QueryName;
  description: string;
  jsonSchema: ActionJsonSchema;
}> {
  return Object.values(QUERY_REGISTRY).map((q) => ({
    name: q.name,
    description: q.description,
    jsonSchema: q.jsonSchema,
  }));
}
