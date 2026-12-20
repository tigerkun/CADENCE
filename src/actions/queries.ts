import { computeCourseAttendance, type AttendanceSummary } from '../lib/attendance';
import { courseLabelText } from '../lib/courseLabels';
import {
  DEFAULT_TIMEZONE,
  addDaysToLocalDate,
  dayOfWeekForLocalDate,
  getLocalDateParts,
  timeLocalToMinutes,
} from '../lib/dates';
import {
  selectBestExercisesForDay,
  type DailyWorkoutSelection,
} from '../lib/gymEngine';
import { computeHabitStreak } from '../lib/habits';
import { getTodayMessStatus, type TodayMessStatus } from '../lib/mess';
import { computeBudgetStatus, type BudgetStatusSummary } from '../lib/payments';
import { partitionAndRankTasks } from '../lib/priority';
import {
  computeDayWorkload,
  detectMergedCrunchRanges,
  expandClassesForVisibleRange,
  type CrunchBannerRange,
  type DayWorkloadSummary,
} from '../lib/semesterCalendar';
import {
  findStudyFreeGapsForDate,
  proposeDayStudyBlocks,
  type StudyFreeGap,
  type ProposedStudyBlock,
} from '../lib/studyPlanner';
import {
  computeEffortSuggestions,
  computeWeeklyStudyByCourse,
  type CourseWeeklyStudyBar,
  type EffortAdjustmentSuggestion,
} from '../lib/focusSessions';
import { computeExamPrepProgress, type ExamPrepProgressSummary } from '../lib/examPrep';
import {
  computeCgpaEstimate,
  computeCourseStanding,
  computeFinalNeededForTarget,
  type CgpaEstimateResult,
  type CourseStandingSummary,
  type FinalNeededResult,
} from '../lib/grades';
import { listRemindersDueOnDate } from '../lib/personalReminders';
import {
  buildCourseMailtoUrl,
  formatOfficeHourSlot,
  getOfficeHoursForDay,
} from '../lib/courseContacts';
import {
  computeMinimalTransfers,
  computeNetBalancesPaise,
  type PersonBalance,
  type SettleUpTransfer,
} from '../lib/billSplits';
import { shouldRunAutoDriveBackup } from '../lib/driveBackup';
import { validateUiPrefs } from '../lib/uiPrefs';
import {
  computeWhiteboardStorageStats,
  type WhiteboardStorageStats,
} from '../lib/whiteboardNotes';
import type {
  AcademicEvent,
  Course,
  DriveBackupMeta,
  LectureRecap,
  PaymentItem,
  PersonalReminder,
  StudyBlock,
  TaskItem,
  UiPrefs,
  WhiteboardNote,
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
      rawBusy.push({
        start: s,
        end: e,
        label: courseLabelText(cls.code, cls.name),
      });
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

export interface NewEmailsQueryResult {
  pendingCount: number;
  newCount: number;
  digestCount: number;
  items: Array<{
    id: string;
    messageId: string;
    category: string;
    title: string;
    from: string;
    dateLocal: string | null;
    summary: string;
    isNew: boolean;
  }>;
}

export function queryNewEmails(
  state: CadenceStateSnapshot,
  limit = 6
): NewEmailsQueryResult {
  const safeLimit = Math.max(1, Math.min(20, Math.floor(limit || 6)));
  const lastOpenedMs = state.profile.emailLastOpenedAtUtc
    ? Date.parse(state.profile.emailLastOpenedAtUtc)
    : 0;
  const pending = (state.emailReviewQueue ?? [])
    .filter((item) => item.status === 'pending')
    .sort((a, b) => Date.parse(b.receivedAtUtc) - Date.parse(a.receivedAtUtc));

  const mapped = pending.map((item) => ({
    id: item.id,
    messageId: item.messageId,
    category: item.category,
    title: item.title,
    from: item.from,
    dateLocal: item.dateLocal ?? null,
    summary: item.summary,
    isNew: !item.opened && (lastOpenedMs === 0 || Date.parse(item.firstSeenAt) >= lastOpenedMs),
  }));

  const newReviewCount = mapped.filter((m) => m.isNew).length;
  const unreadDigestCount = state.emailDigest.filter((e) => !e.opened).length;

  return {
    pendingCount: pending.length,
    newCount: pending.length > 0 ? newReviewCount : unreadDigestCount,
    digestCount: state.emailDigest.length,
    items: mapped.slice(0, safeLimit),
  };
}

export interface MealsTodayQueryResult {
  dateLocal: string;
  weekLabel: string;
  isMessOff: boolean;
  countdownLabel: string;
  dietaryFilter: string;
  meals: Array<{
    type: string;
    startLocal: string;
    endLocal: string;
    items: string[];
    favoriteItems: string[];
    skipped: boolean;
    status: TodayMessStatus['meals'][number]['status'];
  }>;
}

export function queryMealsToday(
  state: CadenceStateSnapshot,
  dateLocal?: string,
  now: Date = new Date()
): MealsTodayQueryResult {
  const tz = state.profile.timeZone || DEFAULT_TIMEZONE;
  const status = getTodayMessStatus({
    messSchedule: state.messSchedule,
    dateLocal,
    now,
    timeZone: tz,
    dietaryFilter: state.profile.messDietaryFilter ?? 'all',
    favoriteDishes: state.profile.messFavoriteDishes ?? [],
  });
  return {
    dateLocal: status.dateLocal,
    weekLabel: status.weekLabel,
    isMessOff: status.isMessOff,
    countdownLabel: status.countdownLabel,
    dietaryFilter: state.profile.messDietaryFilter ?? 'all',
    meals: status.meals.map((m) => ({
      type: m.meal.type,
      startLocal: m.meal.startLocal,
      endLocal: m.meal.endLocal,
      items: m.visibleItems,
      favoriteItems: m.favoriteItems,
      skipped: m.skipped,
      status: m.status,
    })),
  };
}

export interface BudgetStatusQueryResult {
  cycleStart: string;
  cycleEnd: string;
  cycleDay: number;
  daysRemaining: number;
  totalSpent: number;
  monthlyBudget: number;
  remaining: number;
  isOverBudget: boolean;
  overBudgetAmount: number;
  percentUsed: number;
  pendingTransactionsCount: number;
  topCategories: BudgetStatusSummary['topCategories'];
}

export function queryBudgetStatus(
  state: CadenceStateSnapshot,
  now: Date = new Date()
): BudgetStatusQueryResult {
  const tz = state.profile.timeZone || DEFAULT_TIMEZONE;
  const summary = computeBudgetStatus({
    payments: state.payments,
    monthlyBudgetInr: state.profile.monthlyBudget,
    budgetCycleStartDay: state.profile.budgetCycleDay,
    categoryBudgets: state.profile.categoryBudgets,
    now,
    timeZone: tz,
  });
  return {
    cycleStart: summary.cycle.startDateLocal,
    cycleEnd: summary.cycle.endDateLocal,
    cycleDay: summary.cycle.cycleDay,
    daysRemaining: summary.cycle.daysRemaining,
    totalSpent: summary.totalSpent,
    monthlyBudget: summary.monthlyBudget,
    remaining: summary.remaining,
    isOverBudget: summary.isOverBudget,
    overBudgetAmount: summary.overBudgetAmount,
    percentUsed: summary.percentUsed,
    pendingTransactionsCount: state.paymentReviewQueue.length,
    topCategories: summary.topCategories.slice(0, 5),
  };
}

// ---------------- S6a Read-Only Queries (X1–X6) ----------------

export interface StudyPlanQueryResult {
  dateLocal: string;
  acceptedBlocks: StudyBlock[];
  freeGaps: StudyFreeGap[];
  proposedBlocks: ProposedStudyBlock[];
}

export function queryStudyPlan(
  state: CadenceStateSnapshot,
  dateLocal?: string,
  now: Date = new Date()
): StudyPlanQueryResult {
  const tz = state.profile.timeZone || DEFAULT_TIMEZONE;
  const targetDate = dateLocal ?? getLocalDateParts(now, tz).dateLocal;
  const acceptedBlocks = (state.studyBlocks ?? [])
    .filter((b) => b.dateLocal === targetDate)
    .sort((a, b) => a.startLocal.localeCompare(b.startLocal));

  const freeGaps = findStudyFreeGapsForDate({
    dateLocal: targetDate,
    courses: state.courses,
    term: state.academicTerm,
    academicEvents: state.academicEvents,
    dayOrderOverrides: state.dayOrderOverrides,
    attendanceLogs: state.attendanceLogs,
    messSchedule: state.messSchedule,
    gymDays: state.gymDays,
    calendarEvents: state.calendarEvents,
    acceptedStudyBlocks: state.studyBlocks ?? [],
    wakeTimeLocal: state.profile.wakeTimeLocal,
    sleepTimeLocal: state.profile.sleepTimeLocal,
    timeZone: tz,
    now,
  });

  const proposedBlocks = proposeDayStudyBlocks({
    dateLocal: targetDate,
    tasks: state.tasks,
    courses: state.courses,
    term: state.academicTerm,
    academicEvents: state.academicEvents,
    dayOrderOverrides: state.dayOrderOverrides,
    attendanceLogs: state.attendanceLogs,
    messSchedule: state.messSchedule,
    gymDays: state.gymDays,
    calendarEvents: state.calendarEvents,
    acceptedStudyBlocks: state.studyBlocks ?? [],
    wakeTimeLocal: state.profile.wakeTimeLocal,
    sleepTimeLocal: state.profile.sleepTimeLocal,
    timeZone: tz,
    now,
  });

  return { dateLocal: targetDate, acceptedBlocks, freeGaps, proposedBlocks };
}

export interface FocusSummaryQueryResult {
  totalMinutes: number;
  sessionCount: number;
  byCourse: CourseWeeklyStudyBar[];
  effortSuggestions: EffortAdjustmentSuggestion[];
}

export function queryFocusSummary(
  state: CadenceStateSnapshot,
  days = 7,
  now: Date = new Date()
): FocusSummaryQueryResult {
  const tz = state.profile.timeZone || DEFAULT_TIMEZONE;
  const todayLocal = getLocalDateParts(now, tz).dateLocal;
  const sessions = state.focusSessions ?? [];
  const weekly = computeWeeklyStudyByCourse(sessions, state.courses, todayLocal, days);
  const effortSuggestions = computeEffortSuggestions(state.tasks, sessions);
  return {
    totalMinutes: weekly.totalMinutes,
    sessionCount: weekly.sessionCount,
    byCourse: weekly.bars,
    effortSuggestions,
  };
}

export interface ExamPrepStatusQueryResult {
  exams: Array<{
    examId: string;
    title: string;
    examDateLocal: string;
    courseCode?: string;
    progress: ExamPrepProgressSummary;
  }>;
}

export function queryExamPrepStatus(
  state: CadenceStateSnapshot,
  courseId?: string,
  now: Date = new Date()
): ExamPrepStatusQueryResult {
  const tz = state.profile.timeZone || DEFAULT_TIMEZONE;
  const todayLocal = getLocalDateParts(now, tz).dateLocal;
  const courseMap = new Map(state.courses.map((c) => [c.id, c]));
  const plansByExam = new Map((state.examPrepPlans ?? []).map((p) => [p.examEventId, p]));

  const exams = state.academicEvents
    .filter((e) => e.type === 'exam' && (!courseId || e.courseId === courseId))
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map((exam) => {
      const plan = plansByExam.get(exam.id);
      const progress = computeExamPrepProgress(plan, exam.startDate, todayLocal);
      const course = exam.courseId ? courseMap.get(exam.courseId) : undefined;
      return {
        examId: exam.id,
        title: exam.title,
        examDateLocal: exam.startDate,
        courseCode: course?.code,
        progress,
      };
    });

  return { exams };
}

export interface GradeStandingQueryResult {
  scaleConfirmed: boolean;
  cgpa: CgpaEstimateResult;
  courses: Array<{
    courseId: string;
    code: string;
    name: string;
    standing: CourseStandingSummary;
    finalNeeded: FinalNeededResult | null;
  }>;
}

export function queryGradeStanding(
  state: CadenceStateSnapshot,
  opts?: { courseId?: string; targetPct?: number }
): GradeStandingQueryResult {
  const scale = state.profile.gradeScale;
  const records = state.courseGrades ?? [];
  const filtered = opts?.courseId ? records.filter((r) => r.courseId === opts.courseId) : records;
  const courseMap = new Map(state.courses.map((c) => [c.id, c]));

  const courses = filtered.map((record) => {
    const c = courseMap.get(record.courseId);
    const standing = computeCourseStanding(record, scale);
    const target = opts?.targetPct ?? record.targetPct;
    const finalNeeded =
      typeof target === 'number' ? computeFinalNeededForTarget(record, target) : null;
    return {
      courseId: record.courseId,
      code: c?.code ?? record.courseId,
      name: c?.name ?? record.courseId,
      standing,
      finalNeeded,
    };
  });

  return {
    scaleConfirmed: Boolean(state.profile.gradeScaleConfirmed),
    cgpa: computeCgpaEstimate(records, state.courses, scale),
    courses,
  };
}

export interface PersonalRemindersQueryResult {
  dateLocal: string;
  dueOnDate: PersonalReminder[];
  allActiveCount: number;
}

export function queryPersonalReminders(
  state: CadenceStateSnapshot,
  dateLocal?: string,
  now: Date = new Date()
): PersonalRemindersQueryResult {
  const tz = state.profile.timeZone || DEFAULT_TIMEZONE;
  const todayLocal = getLocalDateParts(now, tz).dateLocal;
  const targetDate = dateLocal ?? todayLocal;
  const reminders = state.personalReminders ?? [];
  return {
    dateLocal: targetDate,
    dueOnDate: listRemindersDueOnDate(reminders, targetDate, todayLocal),
    allActiveCount: reminders.filter((r) => r.active).length,
  };
}

export interface CourseContactQueryResult {
  dateLocal: string;
  contacts: Array<{
    courseId: string;
    code: string;
    name: string;
    professor: string;
    professorEmail?: string;
    professorPhone?: string;
    officeHoursToday: string[];
    allOfficeHours: string[];
    mailtoUrl: string | null;
  }>;
}

export function queryCourseContact(
  state: CadenceStateSnapshot,
  courseId?: string,
  now: Date = new Date()
): CourseContactQueryResult {
  const tz = state.profile.timeZone || DEFAULT_TIMEZONE;
  const todayLocal = getLocalDateParts(now, tz).dateLocal;
  const dow = dayOfWeekForLocalDate(todayLocal);
  const targets = courseId ? state.courses.filter((c) => c.id === courseId) : state.courses;

  return {
    dateLocal: todayLocal,
    contacts: targets.map((c) => ({
      courseId: c.id,
      code: c.code,
      name: c.name,
      professor: c.professor || 'Not set',
      professorEmail: c.professorEmail,
      professorPhone: c.professorPhone,
      officeHoursToday: getOfficeHoursForDay(c, dow).map(formatOfficeHourSlot),
      allOfficeHours: (c.officeHours ?? []).map(formatOfficeHourSlot),
      mailtoUrl: buildCourseMailtoUrl(c),
    })),
  };
}

export interface DriveBackupStatusQueryResult {
  autoBackupEnabled: boolean;
  lastBackupAtUtc: string | null;
  lastBackupFileName: string | null;
  backupCount: number;
  autoBackupDue: boolean;
  includeWhiteboardImages: boolean;
}

export function queryDriveBackupStatus(
  state: CadenceStateSnapshot,
  now: Date = new Date()
): DriveBackupStatusQueryResult {
  const meta: DriveBackupMeta = state.driveBackupMeta ?? {
    autoBackupEnabled: true,
    includeWhiteboardImagesInBackup: false,
    recentBackups: [],
  };
  return {
    autoBackupEnabled: meta.autoBackupEnabled,
    lastBackupAtUtc: meta.lastBackupAtUtc ?? null,
    lastBackupFileName: meta.lastBackupFileName ?? null,
    backupCount: meta.recentBackups.length,
    autoBackupDue: shouldRunAutoDriveBackup(meta.lastBackupAtUtc, now, meta.autoBackupEnabled),
    includeWhiteboardImages: meta.includeWhiteboardImagesInBackup,
  };
}

export interface UiPrefsQueryResult {
  prefs: UiPrefs;
}

export function queryUiPrefs(state: CadenceStateSnapshot): UiPrefsQueryResult {
  return { prefs: validateUiPrefs(state.uiPrefs, state.ownerId) };
}

export interface BillBalancesQueryResult {
  peopleCount: number;
  expenseCount: number;
  settlementCount: number;
  balances: PersonBalance[];
  transfers: SettleUpTransfer[];
}

export function queryBillBalances(state: CadenceStateSnapshot): BillBalancesQueryResult {
  const people = state.splitPeople ?? [];
  const expenses = state.splitExpenses ?? [];
  const settlements = state.splitSettlements ?? [];
  const balances = computeNetBalancesPaise(people, expenses, settlements);
  const transfers = computeMinimalTransfers(balances);
  return {
    peopleCount: people.length,
    expenseCount: expenses.length,
    settlementCount: settlements.length,
    balances,
    transfers,
  };
}

export interface WhiteboardNotesQueryResult {
  storage: WhiteboardStorageStats;
  notes: Array<Pick<WhiteboardNote, 'id' | 'title' | 'courseId' | 'dateLocal' | 'keyPoints' | 'extractedByAi'>>;
}

export function queryWhiteboardNotes(
  state: CadenceStateSnapshot,
  opts?: { courseId?: string; queryText?: string }
): WhiteboardNotesQueryResult {
  const all = state.whiteboardNotes ?? [];
  const q = opts?.queryText?.trim().toLowerCase() ?? '';
  const filtered = all.filter((n) => {
    if (opts?.courseId && n.courseId !== opts.courseId) return false;
    if (q) {
      return `${n.title} ${n.extractedText} ${n.keyPoints.join(' ')}`.toLowerCase().includes(q);
    }
    return true;
  });
  return {
    storage: computeWhiteboardStorageStats(all),
    notes: filtered.slice(0, 15).map((n) => ({
      id: n.id,
      title: n.title,
      courseId: n.courseId,
      dateLocal: n.dateLocal,
      keyPoints: n.keyPoints,
      extractedByAi: n.extractedByAi,
    })),
  };
}

export interface LectureRecapsQueryResult {
  totalCount: number;
  recaps: Array<
    Pick<LectureRecap, 'id' | 'title' | 'courseId' | 'dateLocal' | 'durationSeconds' | 'summaryBullets' | 'examHints'> & {
      extractedTaskCount: number;
    }
  >;
}

export function queryLectureRecaps(
  state: CadenceStateSnapshot,
  opts?: { courseId?: string; queryText?: string }
): LectureRecapsQueryResult {
  const all = state.lectureRecaps ?? [];
  const q = opts?.queryText?.trim().toLowerCase() ?? '';
  const filtered = all.filter((r) => {
    if (opts?.courseId && r.courseId !== opts.courseId) return false;
    if (q) {
      return `${r.title} ${r.summaryBullets.join(' ')} ${r.keyTerms.join(' ')} ${r.examHints.join(' ')}`
        .toLowerCase()
        .includes(q);
    }
    return true;
  });
  return {
    totalCount: all.length,
    recaps: filtered.slice(0, 15).map((r) => ({
      id: r.id,
      title: r.title,
      courseId: r.courseId,
      dateLocal: r.dateLocal,
      durationSeconds: r.durationSeconds,
      summaryBullets: r.summaryBullets,
      examHints: r.examHints,
      extractedTaskCount: r.extractedTasks.length,
    })),
  };
}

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
  | 'queryWeekWorkload'
  | 'queryNewEmails'
  | 'queryMealsToday'
  | 'queryBudgetStatus'
  // S6a (X1–X6)
  | 'queryStudyPlan'
  | 'queryFocusSummary'
  | 'queryExamPrepStatus'
  | 'queryGradeStanding'
  | 'queryPersonalReminders'
  | 'queryCourseContact'
  // S6b (X10, Customization, X9, X8, X7)
  | 'queryDriveBackupStatus'
  | 'queryUiPrefs'
  | 'queryBillBalances'
  | 'queryWhiteboardNotes'
  | 'queryLectureRecaps';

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
  queryNewEmails: {
    name: 'queryNewEmails',
    description: 'List pending college email review items and count of new unread whitelisted emails.',
    jsonSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Maximum items to return (default 6).' },
      },
    },
    execute: (state, args) =>
      queryNewEmails(state, typeof args.limit === 'number' ? args.limit : 6),
  },
  queryMealsToday: {
    name: 'queryMealsToday',
    description: 'Read today’s hostel mess menu with rotation week, dietary filter, favorite dishes, skipped meals, and next meal countdown.',
    jsonSchema: {
      type: 'object',
      properties: {
        dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today).' },
      },
    },
    execute: (state, args, now) =>
      queryMealsToday(
        state,
        typeof args.dateLocal === 'string' && args.dateLocal ? args.dateLocal : undefined,
        now
      ),
  },
  queryBudgetStatus: {
    name: 'queryBudgetStatus',
    description: 'Read current budget cycle spending, remaining budget, over-budget warning, top categories, and pending bank-alert count.',
    jsonSchema: {
      type: 'object',
      properties: {},
    },
    execute: (state, _args, now) => queryBudgetStatus(state, now),
  },
  queryStudyPlan: {
    name: 'queryStudyPlan',
    description: 'Show accepted study blocks, free gaps (>=45m), and proposed study blocks for a date.',
    jsonSchema: {
      type: 'object',
      properties: {
        dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD date.' },
      },
    },
    execute: (state, args, now) =>
      queryStudyPlan(
        state,
        typeof args.dateLocal === 'string' && args.dateLocal ? args.dateLocal : undefined,
        now
      ),
  },
  queryFocusSummary: {
    name: 'queryFocusSummary',
    description: 'Show weekly focus minutes by course and effort-estimate adjustment suggestions.',
    jsonSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', description: 'Trailing days window (default 7).' },
      },
    },
    execute: (state, args, now) =>
      queryFocusSummary(state, typeof args.days === 'number' ? args.days : 7, now),
  },
  queryExamPrepStatus: {
    name: 'queryExamPrepStatus',
    description: 'Show exam countdown, topic checklist progress, and weak topics.',
    jsonSchema: {
      type: 'object',
      properties: {
        courseId: { type: 'string', description: 'Optional courseId filter.' },
      },
    },
    execute: (state, args, now) =>
      queryExamPrepStatus(
        state,
        typeof args.courseId === 'string' && args.courseId ? args.courseId : undefined,
        now
      ),
  },
  queryGradeStanding: {
    name: 'queryGradeStanding',
    description: 'Show weighted grade standing, final score needed for targetPct, and CGPA estimate.',
    jsonSchema: {
      type: 'object',
      properties: {
        courseId: { type: 'string', description: 'Optional courseId.' },
        targetPct: { type: 'number', description: 'Optional target % (0..100) for final calculator.' },
      },
    },
    execute: (state, args) =>
      queryGradeStanding(state, {
        courseId: typeof args.courseId === 'string' && args.courseId ? args.courseId : undefined,
        targetPct: typeof args.targetPct === 'number' ? args.targetPct : undefined,
      }),
  },
  queryPersonalReminders: {
    name: 'queryPersonalReminders',
    description: 'List personal recurring reminders due today or on a date.',
    jsonSchema: {
      type: 'object',
      properties: {
        dateLocal: { type: 'string', description: 'Optional YYYY-MM-DD date.' },
      },
    },
    execute: (state, args, now) =>
      queryPersonalReminders(
        state,
        typeof args.dateLocal === 'string' && args.dateLocal ? args.dateLocal : undefined,
        now
      ),
  },
  queryCourseContact: {
    name: 'queryCourseContact',
    description: 'Get professor email, phone, office hours (and today’s hours), and mailto link.',
    jsonSchema: {
      type: 'object',
      properties: {
        courseId: { type: 'string', description: 'Optional courseId.' },
      },
    },
    execute: (state, args, now) =>
      queryCourseContact(
        state,
        typeof args.courseId === 'string' && args.courseId ? args.courseId : undefined,
        now
      ),
  },
  queryDriveBackupStatus: {
    name: 'queryDriveBackupStatus',
    description: 'Check Google Drive backup status, last backup time, and count.',
    jsonSchema: { type: 'object', properties: {} },
    execute: (state, _args, now) => queryDriveBackupStatus(state, now),
  },
  queryUiPrefs: {
    name: 'queryUiPrefs',
    description: 'Read current accent, text size, density, time format, and priority preset.',
    jsonSchema: { type: 'object', properties: {} },
    execute: (state) => queryUiPrefs(state),
  },
  queryBillBalances: {
    name: 'queryBillBalances',
    description: 'Check bill-splitting balances and minimal settle-up transfers.',
    jsonSchema: { type: 'object', properties: {} },
    execute: (state) => queryBillBalances(state),
  },
  queryWhiteboardNotes: {
    name: 'queryWhiteboardNotes',
    description: 'List saved whiteboard/note photos and storage usage.',
    jsonSchema: {
      type: 'object',
      properties: {
        courseId: { type: 'string', description: 'Optional courseId.' },
        queryText: { type: 'string', description: 'Optional keyword.' },
      },
    },
    execute: (state, args) =>
      queryWhiteboardNotes(state, {
        courseId: typeof args.courseId === 'string' && args.courseId ? args.courseId : undefined,
        queryText: typeof args.queryText === 'string' && args.queryText ? args.queryText : undefined,
      }),
  },
  queryLectureRecaps: {
    name: 'queryLectureRecaps',
    description: 'List saved lecture recaps, exam hints, and summary bullets.',
    jsonSchema: {
      type: 'object',
      properties: {
        courseId: { type: 'string', description: 'Optional courseId.' },
        queryText: { type: 'string', description: 'Optional keyword.' },
      },
    },
    execute: (state, args) =>
      queryLectureRecaps(state, {
        courseId: typeof args.courseId === 'string' && args.courseId ? args.courseId : undefined,
        queryText: typeof args.queryText === 'string' && args.queryText ? args.queryText : undefined,
      }),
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
