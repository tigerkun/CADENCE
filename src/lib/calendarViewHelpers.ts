import {
  addDaysToLocalDate,
  dayOfWeekForLocalDate,
  DEFAULT_TIMEZONE,
  getLocalDateParts,
} from './dates';
import {
  computeDayWorkload,
  deriveLoggedWorkoutDates,
  detectMergedCrunchRanges,
  expandClassesForVisibleRange,
  getAcademicEventsForDate,
  type CrunchBannerRange,
  type DayWorkloadSummary,
  type ExpandedClassOccurrence,
} from './semesterCalendar';
import { getMessMealsForDate } from './timeline';
import type {
  AcademicEvent,
  AcademicTerm,
  AttendanceLog,
  CalendarLayerPrefs,
  Course,
  DayOrderOverride,
  GoogleCalendarEvent,
  GymDay,
  MessMeal,
  MessSchedule,
  TaskItem,
  WorkoutLog,
} from '../types/cadence';

export interface CalendarGridCell {
  dateLocal: string;
  year: number;
  month: number; // 1..12
  day: number;
  dayOfWeek: number; // 0..6
  inCurrentMonth: boolean;
}

export interface TermMonthDescriptor {
  year: number;
  month: number; // 1..12
  label: string; // e.g. "November 2026"
  shortLabel: string; // e.g. "Nov 2026"
  firstDate: string; // YYYY-MM-01
  lastDate: string; // YYYY-MM-DD
}

const MONTH_FULL_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function formatIsoYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseYearMonth(dateLocal: string): { year: number; month: number } {
  const [y, m] = dateLocal.split('-').map(Number);
  return {
    year: Number.isFinite(y) && y >= 1970 ? y : new Date().getFullYear(),
    month: Number.isFinite(m) && m >= 1 && m <= 12 ? m : new Date().getMonth() + 1,
  };
}

export function shiftYearMonth(
  year: number,
  month: number,
  deltaMonths: number
): { year: number; month: number } {
  const total = year * 12 + (month - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
}

export function getMonthLabel(year: number, month: number, short = false): string {
  const name = (short ? MONTH_SHORT_NAMES : MONTH_FULL_NAMES)[month - 1] ?? 'Month';
  return `${name} ${year}`;
}

/**
 * Build a complete calendar grid for `(year, month)` (1-indexed month).
 * Supports `weekStartsOn: 0` (Sunday, default) or `1` (Monday).
 * Always returns full weeks (35 or 42 cells) with exact local YYYY-MM-DD strings.
 */
export function buildMonthGridDays(
  year: number,
  month: number,
  weekStartsOn: 0 | 1 = 0
): CalendarGridCell[] {
  const firstOfMonth = formatIsoYmd(year, month, 1);
  const totalDays = daysInMonth(year, month);
  const firstDow = dayOfWeekForLocalDate(firstOfMonth);
  const leadingOffset = (firstDow - weekStartsOn + 7) % 7;

  const gridStart = addDaysToLocalDate(firstOfMonth, -leadingOffset);
  const totalCells = leadingOffset + totalDays <= 35 ? 35 : 42;

  const cells: CalendarGridCell[] = [];
  let cursor = gridStart;
  for (let i = 0; i < totalCells; i++) {
    const [cy, cm, cd] = cursor.split('-').map(Number);
    cells.push({
      dateLocal: cursor,
      year: cy,
      month: cm,
      day: cd,
      dayOfWeek: dayOfWeekForLocalDate(cursor),
      inCurrentMonth: cy === year && cm === month,
    });
    cursor = addDaysToLocalDate(cursor, 1);
  }
  return cells;
}

/**
 * Enumerate every month overlapping `[semesterStartDate, semesterEndDate]` (capped at 12 months).
 */
export function listTermMonths(
  semesterStartDate: string,
  semesterEndDate: string
): TermMonthDescriptor[] {
  const start = parseYearMonth(semesterStartDate);
  const end = parseYearMonth(semesterEndDate < semesterStartDate ? semesterStartDate : semesterEndDate);

  const months: TermMonthDescriptor[] = [];
  let curY = start.year;
  let curM = start.month;

  for (let i = 0; i < 12; i++) {
    const lastDay = daysInMonth(curY, curM);
    months.push({
      year: curY,
      month: curM,
      label: getMonthLabel(curY, curM, false),
      shortLabel: getMonthLabel(curY, curM, true),
      firstDate: formatIsoYmd(curY, curM, 1),
      lastDate: formatIsoYmd(curY, curM, lastDay),
    });
    if (curY === end.year && curM === end.month) break;
    const next = shiftYearMonth(curY, curM, 1);
    curY = next.year;
    curM = next.month;
    if (curY > end.year || (curY === end.year && curM > end.month)) break;
  }

  return months;
}

export interface DayCalendarBundle {
  dateLocal: string;
  dayOfWeek: number;
  inTerm: boolean;
  isHoliday: boolean;
  holidayEvents: AcademicEvent[];
  examEvents: AcademicEvent[];
  examWeekEvents: AcademicEvent[];
  adminAndCollegeEvents: AcademicEvent[];
  dayOrderOverride: DayOrderOverride | null;
  classes: ExpandedClassOccurrence[];
  tasksDue: TaskItem[];
  gymDay: GymDay | null;
  loggedWorkouts: WorkoutLog[];
  messMeals: MessMeal[];
  isMessOffDate: boolean;
  googleEvents: GoogleCalendarEvent[];
  workload: DayWorkloadSummary;
  crunchRange: CrunchBannerRange | null;
}

export function getGoogleEventsForLocalDate(
  events: GoogleCalendarEvent[],
  dateLocal: string,
  timeZone: string = DEFAULT_TIMEZONE
): GoogleCalendarEvent[] {
  return events.filter((ev) => {
    if (ev.startDateLocal && ev.endDateLocal) {
      return ev.startDateLocal <= dateLocal && dateLocal <= ev.endDateLocal;
    }
    const startMs = Date.parse(ev.startIso);
    if (Number.isNaN(startMs)) return false;
    const startLocal = getLocalDateParts(new Date(startMs), timeZone).dateLocal;
    return startLocal === dateLocal;
  });
}

export function indexTasksByDateLocal(
  tasks: TaskItem[],
  timeZone: string = DEFAULT_TIMEZONE
): Map<string, TaskItem[]> {
  const byDate = new Map<string, TaskItem[]>();
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (t.archived === true || !t.dueAtUtc) continue;
    const ms = Date.parse(t.dueAtUtc);
    if (Number.isNaN(ms)) continue;
    const dateLocal = getLocalDateParts(new Date(ms), timeZone).dateLocal;
    let bucket = byDate.get(dateLocal);
    if (!bucket) {
      bucket = [];
      byDate.set(dateLocal, bucket);
    }
    bucket.push(t);
  }
  for (const bucket of byDate.values()) {
    if (bucket.length > 1) {
      bucket.sort((a, b) => {
        if (a.completed !== b.completed) return a.completed ? 1 : -1;
        return (a.dueAtUtc ?? '').localeCompare(b.dueAtUtc ?? '');
      });
    }
  }
  return byDate;
}

export function indexAcademicEventsByDateLocal(
  events: AcademicEvent[],
  rangeStart: string,
  rangeEnd: string
): Map<string, AcademicEvent[]> {
  const byDate = new Map<string, AcademicEvent[]>();
  if (rangeStart > rangeEnd) return byDate;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.endDate < rangeStart || ev.startDate > rangeEnd) continue;
    let cur = ev.startDate > rangeStart ? ev.startDate : rangeStart;
    const end = ev.endDate < rangeEnd ? ev.endDate : rangeEnd;
    while (cur <= end) {
      let bucket = byDate.get(cur);
      if (!bucket) {
        bucket = [];
        byDate.set(cur, bucket);
      }
      bucket.push(ev);
      cur = addDaysToLocalDate(cur, 1);
    }
  }
  return byDate;
}

export function indexGoogleEventsByDateLocal(
  events: GoogleCalendarEvent[],
  rangeStart: string,
  rangeEnd: string,
  timeZone: string = DEFAULT_TIMEZONE
): Map<string, GoogleCalendarEvent[]> {
  const byDate = new Map<string, GoogleCalendarEvent[]>();
  if (rangeStart > rangeEnd) return byDate;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.startDateLocal && ev.endDateLocal) {
      if (ev.endDateLocal < rangeStart || ev.startDateLocal > rangeEnd) continue;
      let cur = ev.startDateLocal > rangeStart ? ev.startDateLocal : rangeStart;
      const end = ev.endDateLocal < rangeEnd ? ev.endDateLocal : rangeEnd;
      while (cur <= end) {
        let bucket = byDate.get(cur);
        if (!bucket) {
          bucket = [];
          byDate.set(cur, bucket);
        }
        bucket.push(ev);
        cur = addDaysToLocalDate(cur, 1);
      }
    } else {
      const startMs = Date.parse(ev.startIso);
      if (Number.isNaN(startMs)) continue;
      const startLocal = getLocalDateParts(new Date(startMs), timeZone).dateLocal;
      if (startLocal < rangeStart || startLocal > rangeEnd) continue;
      let bucket = byDate.get(startLocal);
      if (!bucket) {
        bucket = [];
        byDate.set(startLocal, bucket);
      }
      bucket.push(ev);
    }
  }
  return byDate;
}

export function getTasksDueOnLocalDate(
  tasks: TaskItem[],
  dateLocal: string,
  timeZone: string = DEFAULT_TIMEZONE
): TaskItem[] {
  return tasks
    .filter((t) => {
      if (t.archived === true || !t.dueAtUtc) return false;
      const ms = Date.parse(t.dueAtUtc);
      if (Number.isNaN(ms)) return false;
      return getLocalDateParts(new Date(ms), timeZone).dateLocal === dateLocal;
    })
    .sort((a, b) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      return (a.dueAtUtc ?? '').localeCompare(b.dueAtUtc ?? '');
    });
}

/**
 * Build a unified, layer-aware bundle of everything happening on `dateLocal` for the Day Sheet.
 * When `applyLayerFilter` is false, returns ALL items so the Day Sheet can reveal hidden layers on demand.
 */
export function buildDayBundle(params: {
  dateLocal: string;
  courses: Course[];
  term: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  attendanceLogs: AttendanceLog[];
  tasks: TaskItem[];
  gymDays: GymDay[];
  workoutLogs: WorkoutLog[];
  messSchedule: MessSchedule;
  googleCalendarEvents: GoogleCalendarEvent[];
  layers: CalendarLayerPrefs;
  applyLayerFilter?: boolean;
  crunchRanges?: CrunchBannerRange[];
  timeZone?: string;
  now?: Date;
}): DayCalendarBundle {
  const tz = params.timeZone ?? DEFAULT_TIMEZONE;
  const applyFilter = params.applyLayerFilter ?? true;
  const { dateLocal, layers } = params;
  const dow = dayOfWeekForLocalDate(dateLocal);
  const inTerm =
    dateLocal >= params.term.semesterStartDate && dateLocal <= params.term.semesterEndDate;

  const dayAcademicEvents = getAcademicEventsForDate(params.academicEvents, dateLocal);
  const allHolidayEvents = dayAcademicEvents.filter(
    (e) => e.type === 'holiday' || e.type === 'break'
  );
  const holidayEvents = !applyFilter || layers.holidays ? allHolidayEvents : [];
  const examEvents =
    !applyFilter || layers.exams
      ? dayAcademicEvents.filter((e) => e.type === 'exam')
      : [];
  const examWeekEvents =
    !applyFilter || layers.exams
      ? dayAcademicEvents.filter((e) => e.type === 'exam_week')
      : [];
  const adminAndCollegeEvents =
    !applyFilter || layers.dues
      ? dayAcademicEvents.filter((e) => e.type === 'admin_deadline' || e.type === 'event')
      : [];

  const dayOrderOverride =
    params.dayOrderOverrides.find((o) => o.dateLocal === dateLocal) ?? null;

  const expandedMap = expandClassesForVisibleRange({
    courses: params.courses,
    term: params.term,
    academicEvents: params.academicEvents,
    dayOrderOverrides: params.dayOrderOverrides,
    attendanceLogs: params.attendanceLogs,
    rangeStart: dateLocal,
    rangeEnd: dateLocal,
  });
  const classes = !applyFilter || layers.classes ? expandedMap.get(dateLocal) ?? [] : [];

  const allTasksDue = getTasksDueOnLocalDate(params.tasks, dateLocal, tz);
  const tasksDue = !applyFilter
    ? allTasksDue
    : allTasksDue.filter((t) =>
        t.source === 'voice' ? layers.homework || layers.deadlines : layers.deadlines
      );

  const workoutsByDate = deriveLoggedWorkoutDates(params.workoutLogs);
  const loggedWorkouts = !applyFilter || layers.gym ? workoutsByDate.get(dateLocal) ?? [] : [];
  const scheduledGym = params.gymDays.find((g) => g.dayOfWeek === dow) ?? null;
  const gymDay =
    !applyFilter || layers.gym
      ? scheduledGym && scheduledGym.exercises.length > 0
        ? scheduledGym
        : null
      : null;

  const messInfo = getMessMealsForDate(params.messSchedule, dateLocal);
  const messMeals = !applyFilter || layers.meals ? messInfo.meals : [];

  const googleEvents =
    !applyFilter || layers.googleEvents
      ? getGoogleEventsForLocalDate(params.googleCalendarEvents, dateLocal, tz)
      : [];

  const workload = computeDayWorkload({
    dateLocal,
    tasks: params.tasks,
    academicEvents: params.academicEvents,
    timeZone: tz,
    now: params.now,
  });

  const crunchList =
    params.crunchRanges ??
    detectMergedCrunchRanges({
      rangeStart: addDaysToLocalDate(dateLocal, -3),
      rangeEnd: addDaysToLocalDate(dateLocal, 3),
      tasks: params.tasks,
      academicEvents: params.academicEvents,
      timeZone: tz,
    });
  const crunchRange =
    crunchList.find((r) => r.startDate <= dateLocal && dateLocal <= r.endDate) ?? null;

  return {
    dateLocal,
    dayOfWeek: dow,
    inTerm,
    isHoliday: allHolidayEvents.length > 0,
    holidayEvents,
    examEvents,
    examWeekEvents,
    adminAndCollegeEvents,
    dayOrderOverride,
    classes,
    tasksDue,
    gymDay,
    loggedWorkouts,
    messMeals,
    isMessOffDate: messInfo.isOffDate,
    googleEvents,
    workload,
    crunchRange,
  };
}
