import type {
  AcademicEvent,
  AcademicTerm,
  AttendanceLog,
  AttendanceMode,
  Course,
  DayOrderOverride,
} from '../types/cadence';
import { addDaysToLocalDate, dayOfWeekForLocalDate } from '../lib/dates';

export interface AttendanceSummary {
  attended: number;
  missed: number;
  cancelled: number;
  totalTermOccurrences: number; // T (holidays, breaks & cancellations excluded; day-order overrides honored)
  currentPct: number; // A / (A + M) * 100 (100 if A + M === 0)
  targetPct: number;
  canSkip: number; // >= 0 when safe; 0 when below target
  mustAttendNext: number; // > 0 when A / (A + M) < p
  status: 'safe' | 'borderline' | 'below';
}

export function buildAttendanceLogId(courseId: string, blockId: string, dateLocal: string): string {
  return `${courseId}_${blockId}_${dateLocal}`;
}

function parseIsoDateUtc(dateLocal: string): Date {
  const [y, m, d] = dateLocal.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

function formatDateUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * D4: Build the set of non-instructional local dates (YYYY-MM-DD) exclusively
 * from unified `academicEvents` (`type === 'holiday' | 'break'`).
 */
export function buildHolidayDateSet(
  _term: AcademicTerm,
  academicEvents: AcademicEvent[] = []
): Set<string> {
  const set = new Set<string>();
  for (const ev of academicEvents) {
    if (ev.type !== 'holiday' && ev.type !== 'break') continue;
    const start = parseIsoDateUtc(ev.startDate);
    const end = parseIsoDateUtc(ev.endDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) continue;
    const cur = new Date(start.getTime());
    while (cur <= end) {
      set.add(formatDateUtc(cur));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  }
  return set;
}

/**
 * Count scheduled occurrences across the academic term for a course,
 * excluding all holidays/breaks and cancelled logs (B6), and honoring
 * `dayOrderOverrides` (e.g. a working Saturday following Wednesday's timetable, A11).
 */
export function countTermOccurrences(
  course: Course,
  term: AcademicTerm,
  logs: AttendanceLog[],
  academicEvents: AcademicEvent[] = [],
  dayOrderOverrides: DayOrderOverride[] = []
): number {
  const start = parseIsoDateUtc(term.semesterStartDate);
  const end = parseIsoDateUtc(term.semesterEndDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return 0;
  }

  const holidaySet = buildHolidayDateSet(term, academicEvents);
  const overrideMap = new Map<string, number>();
  for (const ov of dayOrderOverrides) {
    overrideMap.set(ov.dateLocal, ov.followsDayOfWeek);
  }

  const cancelledSet = new Set(
    logs
      .filter((l) => l.courseId === course.id && l.status === 'cancelled')
      .map((l) => buildAttendanceLogId(l.courseId, l.blockId, l.dateLocal))
  );

  const blocks = Object.values(course.scheduleBlocksById);
  if (blocks.length === 0) return 0;

  let total = 0;
  const cursor = new Date(start.getTime());
  while (cursor <= end) {
    const dateStr = formatDateUtc(cursor);
    if (!holidaySet.has(dateStr)) {
      const effectiveDow = overrideMap.has(dateStr)
        ? overrideMap.get(dateStr)!
        : cursor.getUTCDay();
      for (const blk of blocks) {
        if (blk.dayOfWeek === effectiveDow) {
          const logId = buildAttendanceLogId(course.id, blk.blockId, dateStr);
          if (!cancelledSet.has(logId)) {
            total += 1;
          }
        }
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return total;
}

/**
 * Pure formula helper (B6) directly testable against worked examples:
 * - Semester-total: maxMisses = T - ceil(p * T); canSkip = maxMisses - M
 * - To-date: canSkip = floor(A / p - A - M)
 * - Must attend next n (when A / (A + M) < p): ceil((p * (A + M) - A) / (1 - p))
 */
export function computeAttendanceMetrics(params: {
  attended: number;
  missed: number;
  cancelled: number;
  totalTermOccurrences: number;
  targetPct: number;
  mode: AttendanceMode;
}): AttendanceSummary {
  const { attended: A, missed: M, cancelled, totalTermOccurrences: T, targetPct, mode } = params;
  const p = Math.min(0.99, Math.max(0.01, targetPct / 100));
  const held = A + M;
  const currentPct = held === 0 ? 100 : (A / held) * 100;

  let canSkip = 0;
  let mustAttendNext = 0;

  if (mode === 'semester_total' && T > 0) {
    const required = Math.ceil(p * T);
    const maxMisses = Math.max(0, T - required);
    canSkip = Math.max(0, maxMisses - M);
  } else {
    // to_date mode
    if (held === 0) {
      canSkip = 0;
    } else {
      canSkip = Math.max(0, Math.floor(A / p - A - M + 1e-9));
    }
  }

  if (held > 0 && A / held < p - 1e-9) {
    mustAttendNext = Math.ceil((p * held - A) / (1 - p) - 1e-9);
    if (mode === 'to_date') {
      canSkip = 0;
    }
  }

  let status: 'safe' | 'borderline' | 'below' = 'safe';
  if (mustAttendNext > 0) {
    status = 'below';
  } else if (canSkip <= 1 && held > 0) {
    status = 'borderline';
  }

  return {
    attended: A,
    missed: M,
    cancelled,
    totalTermOccurrences: T,
    currentPct: Math.round(currentPct * 10) / 10,
    targetPct,
    canSkip,
    mustAttendNext,
    status,
  };
}

export function computeCourseAttendance(
  course: Course,
  term: AcademicTerm,
  logs: AttendanceLog[],
  mode: AttendanceMode,
  defaultTargetPct: number,
  academicEvents: AcademicEvent[] = [],
  dayOrderOverrides: DayOrderOverride[] = []
): AttendanceSummary {
  const holidaySet = buildHolidayDateSet(term, academicEvents);
  const inTermRange = (dateLocal: string) =>
    (!term.semesterStartDate || dateLocal >= term.semesterStartDate) &&
    (!term.semesterEndDate || dateLocal <= term.semesterEndDate);
  const courseLogs = logs.filter(
    (l) => l.courseId === course.id && inTermRange(l.dateLocal) && !holidaySet.has(l.dateLocal)
  );
  const attended = courseLogs.filter((l) => l.status === 'attended').length;
  const missed = courseLogs.filter((l) => l.status === 'missed').length;
  const cancelled = courseLogs.filter((l) => l.status === 'cancelled').length;
  const totalTermOccurrences = countTermOccurrences(course, term, logs, academicEvents, dayOrderOverrides);
  const targetPct = course.targetAttendancePct ?? defaultTargetPct;

  return computeAttendanceMetrics({
    attended,
    missed,
    cancelled,
    totalTermOccurrences,
    targetPct,
    mode,
  });
}

export function computeOverallAttendance(
  courses: Course[],
  term: AcademicTerm,
  logs: AttendanceLog[],
  mode: AttendanceMode,
  defaultTargetPct: number,
  academicEvents: AcademicEvent[] = [],
  dayOrderOverrides: DayOrderOverride[] = []
): AttendanceSummary {
  const holidaySet = buildHolidayDateSet(term, academicEvents);
  const validCourseIds = new Set(courses.map((c) => c.id));
  const inTermRange = (dateLocal: string) =>
    (!term.semesterStartDate || dateLocal >= term.semesterStartDate) &&
    (!term.semesterEndDate || dateLocal <= term.semesterEndDate);
  const validLogs = logs.filter(
    (l) => validCourseIds.has(l.courseId) && inTermRange(l.dateLocal) && !holidaySet.has(l.dateLocal)
  );
  const attended = validLogs.filter((l) => l.status === 'attended').length;
  const missed = validLogs.filter((l) => l.status === 'missed').length;
  const cancelled = validLogs.filter((l) => l.status === 'cancelled').length;
  const totalTermOccurrences = courses.reduce(
    (acc, course) => acc + countTermOccurrences(course, term, logs, academicEvents, dayOrderOverrides),
    0
  );

  return computeAttendanceMetrics({
    attended,
    missed,
    cancelled,
    totalTermOccurrences,
    targetPct: defaultTargetPct,
    mode,
  });
}

export interface CourseAttendanceStreak {
  currentStreak: number; // consecutive class-days attended ending at the most recent class day
  bestStreak: number; // historical max consecutive attended class days
  lastClassDate: string | null;
  lastStatus: 'attended' | 'missed' | 'cancelled' | 'unmarked' | null;
}

/**
 * Consecutive class-days attended for a single course.
 * 'attended' extends, 'missed' resets to 0, 'cancelled' and non-class days
 * are neutral (don't break, don't extend). Mirrors the habit streak anchor:
 * count from today if attended, else from the most recent class day.
 */
export function computeCourseAttendanceStreak(params: {
  course: Course;
  logs: AttendanceLog[];
  todayLocal: string;
  academicEvents?: AcademicEvent[];
  term?: AcademicTerm;
}): CourseAttendanceStreak {
  const { course, logs, todayLocal, academicEvents = [], term } = params;
  const holidaySet = buildHolidayDateSet(term ?? ({} as AcademicTerm), academicEvents);
  const courseLogs = logs.filter((l) => l.courseId === course.id);
  const blocks = Object.values(course.scheduleBlocksById);

  // Best rank per date: attended > missed > cancelled > unmarked.
  const rank: Record<string, number> = { attended: 3, missed: 2, cancelled: 1, unmarked: 0 };
  const statusByDate = new Map<string, 'attended' | 'missed' | 'cancelled' | 'unmarked'>();
  for (const l of courseLogs) {
    const prev = statusByDate.get(l.dateLocal);
    if (prev === undefined || rank[l.status] > rank[prev]) {
      statusByDate.set(l.dateLocal, l.status);
    }
  }

  let currentStreak = 0;
  let bestStreak = 0;
  let running = 0;
  let bestRunning = 0;
  let started = false;
  let currentStopped = false;
  let lastClassDate: string | null = null;
  let lastStatus: 'attended' | 'missed' | 'cancelled' | 'unmarked' | null = null;

  for (let offset = 0; offset >= -366; offset--) {
    const d = addDaysToLocalDate(todayLocal, offset);
    if (holidaySet.has(d)) continue;
    const dow = dayOfWeekForLocalDate(d);
    if (!blocks.some((b) => b.dayOfWeek === dow)) continue; // not a class day
    const st = statusByDate.get(d);
    if (st === undefined) continue; // no log on this class day -> neutral, skip

    if (!started) {
      lastClassDate = d;
      lastStatus = st;
      started = true;
      if (st === 'missed') {
        currentStreak = 0;
        currentStopped = true;
        running = 0;
      } else if (st === 'attended') {
        currentStreak = 1;
        running = 1;
      } else {
        currentStreak = 0;
        running = 0; // neutral anchor (cancelled) -> count from previous class day
      }
    } else if (!currentStopped) {
      if (st === 'attended') {
        running += 1;
        currentStreak = running;
      } else if (st === 'missed') {
        currentStopped = true;
        running = 0;
      }
      // neutral days keep running unchanged
    }

    // Historical best streak (independent scan).
    if (st === 'attended') {
      bestRunning += 1;
      if (bestRunning > bestStreak) bestStreak = bestRunning;
    } else if (st === 'missed') {
      bestRunning = 0;
    }
    // neutral days don't break the historical scan
  }

  return { currentStreak, bestStreak, lastClassDate, lastStatus };
}
