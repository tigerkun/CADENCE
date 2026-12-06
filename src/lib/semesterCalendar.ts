import {
  buildAttendanceLogId,
  buildHolidayDateSet,
} from './attendance';
import {
  CALENDAR_INTENSITY_CONFIG,
  CALENDAR_SYNC_CONFIG,
  classifyIntensityBand,
  CRUNCH_WEEK_CONFIG,
  type WorkloadIntensityBand,
} from './calendarConstants';
import {
  addDaysToLocalDate,
  dayOfWeekForLocalDate,
  DEFAULT_TIMEZONE,
  getLocalDateParts,
  localWallClockToUtcIso,
  timeLocalToMinutes,
} from './dates';
import { computeTaskPriority } from './priority';
import type {
  AcademicEvent,
  AcademicTerm,
  AttendanceLog,
  AttendanceStatus,
  Course,
  DayOrderOverride,
  GoogleCalendarEvent,
  GymDay,
  ScheduleBlock,
  TaskItem,
  WorkoutLog,
} from '../types/cadence';

// ---------------- A1: Single WorkoutLogs Check Marks ----------------

export function buildWorkoutLogId(dateLocal: string, sessionIndex: number): string {
  return `${dateLocal}_${sessionIndex}`;
}

export function getNextWorkoutSessionIndex(workoutLogs: WorkoutLog[], dateLocal: string): number {
  const existing = workoutLogs
    .filter((w) => w.dateLocal === dateLocal)
    .map((w) => w.sessionIndex);
  return existing.length === 0 ? 1 : Math.max(...existing) + 1;
}

/**
 * A1: Derive calendar workout check marks directly from the single `workoutLogs` collection.
 */
export function deriveLoggedWorkoutDates(workoutLogs: WorkoutLog[]): Map<string, WorkoutLog[]> {
  const byDate = new Map<string, WorkoutLog[]>();
  for (const log of workoutLogs) {
    const arr = byDate.get(log.dateLocal) ?? [];
    arr.push(log);
    byDate.set(log.dateLocal, arr);
  }
  return byDate;
}

// ---------------- A3: Exclusive Google All-Day Date Conversions ----------------

/**
 * A3: Convert Cadence inclusive `startDate..endDate` (`YYYY-MM-DD`) into Google Calendar
 * all-day `{ start: { date }, end: { date } }` where `end.date` is EXCLUSIVE (+1 day).
 */
export function inclusiveToGoogleAllDayRange(
  startDate: string,
  endDate: string
): { start: { date: string }; end: { date: string } } {
  const safeEnd = endDate < startDate ? startDate : endDate;
  return {
    start: { date: startDate },
    end: { date: addDaysToLocalDate(safeEnd, 1) },
  };
}

/**
 * A3: Convert Google Calendar all-day `{ startDate, exclusiveEndDate }` into Cadence
 * inclusive `{ startDate, endDate }` (-1 day, clamped to `>= startDate`).
 */
export function googleAllDayRangeToInclusive(
  startDate: string,
  exclusiveEndDate: string
): { startDate: string; endDate: string } {
  const inclusiveEnd = addDaysToLocalDate(exclusiveEndDate, -1);
  return {
    startDate,
    endDate: inclusiveEnd < startDate ? startDate : inclusiveEnd,
  };
}

export interface RawGoogleCalendarApiEvent {
  id: string;
  summary?: string;
  location?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

/**
 * A3 & C9: Normalize any raw Google Calendar API event (all-day OR timed, including
 * midnight-spanning events) into Cadence's `GoogleCalendarEvent` with inclusive
 * `startDateLocal` and `endDateLocal` in `timeZone` (default `Asia/Kolkata`).
 */
export function normalizeGoogleCalendarEvent(
  ev: RawGoogleCalendarApiEvent,
  timeZone: string = DEFAULT_TIMEZONE
): GoogleCalendarEvent | null {
  if (!ev.start?.dateTime && !ev.start?.date) return null;

  const allDay = !ev.start.dateTime;
  if (allDay && ev.start.date) {
    const startDate = ev.start.date;
    const rawExclusiveEnd = ev.end?.date || addDaysToLocalDate(startDate, 1);
    const { startDate: startDateLocal, endDate: endDateLocal } = googleAllDayRangeToInclusive(
      startDate,
      rawExclusiveEnd
    );
    return {
      id: ev.id,
      summary: ev.summary || '(Untitled Event)',
      location: ev.location,
      startIso: `${startDateLocal}T00:00:00Z`,
      endIso: `${endDateLocal}T23:59:59Z`,
      allDay: true,
      startDateLocal,
      endDateLocal,
      htmlLink: ev.htmlLink,
    };
  }

  // C9: Timed Google event -> convert start.dateTime & end.dateTime to local dates in Asia/Kolkata
  const startIso = ev.start.dateTime || '';
  const endIso = ev.end?.dateTime || startIso;
  const startMs = Date.parse(startIso);
  if (Number.isNaN(startMs)) return null;
  const startParts = getLocalDateParts(new Date(startMs), timeZone);
  const startDateLocal = startParts.dateLocal;

  let endDateLocal = startDateLocal;
  const endMs = Date.parse(endIso);
  if (!Number.isNaN(endMs) && endMs > startMs) {
    // Subtract 1ms so an event ending at exact 00:00:00.000 local midnight stays on the
    // preceding local day, while 23:00 -> 01:00 genuinely spans into the next local day.
    const inclusiveEndParts = getLocalDateParts(new Date(endMs - 1), timeZone);
    endDateLocal =
      inclusiveEndParts.dateLocal < startDateLocal ? startDateLocal : inclusiveEndParts.dateLocal;
  }

  return {
    id: ev.id,
    summary: ev.summary || '(Untitled Event)',
    location: ev.location,
    startIso,
    endIso,
    allDay: false,
    startDateLocal,
    endDateLocal,
    htmlLink: ev.htmlLink,
  };
}

// ---------------- Lazy Visible-Range Class Expansion & Multi-Day Events ----------------

export interface ExpandedClassOccurrence {
  dateLocal: string;
  course: Course;
  block: ScheduleBlock;
  attendanceLogId: string; // {courseId}_{blockId}_{dateLocal}
  attendanceStatus?: AttendanceStatus;
  isHoliday: boolean;
  holidayLabel?: string;
  isDayOrderOverride: boolean;
  overrideLabel?: string;
  effectiveDayOfWeek: number;
}

/**
 * Expand classes lazily ONLY for `[rangeStart, rangeEnd]` clamped to the active academic term.
 * - Excludes cancelled classes when `includeCancelled` is false (default true so UI can show struck-through status).
 * - Flags holidays/breaks (`isHoliday: true`) from both `academicEvents` and `term.holidays`.
 * - Honors `dayOrderOverrides` (e.g. Working Saturday follows Wednesday) while preserving the
 *   actual calendar `dateLocal` for deterministic attendance log ID `{courseId}_{blockId}_{dateLocal}` (A11).
 */
export function expandClassesForVisibleRange(params: {
  courses: Course[];
  term: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  attendanceLogs: AttendanceLog[];
  rangeStart: string; // YYYY-MM-DD inclusive
  rangeEnd: string; // YYYY-MM-DD inclusive
}): Map<string, ExpandedClassOccurrence[]> {
  const result = new Map<string, ExpandedClassOccurrence[]>();
  const { courses, term, academicEvents, dayOrderOverrides, attendanceLogs, rangeStart, rangeEnd } = params;

  const clampedStart = rangeStart > term.semesterStartDate ? rangeStart : term.semesterStartDate;
  const clampedEnd = rangeEnd < term.semesterEndDate ? rangeEnd : term.semesterEndDate;
  if (clampedStart > clampedEnd) return result;

  // D4: Build holiday label map exclusively from unified academicEvents (holiday/break)
  const holidayLabels = new Map<string, string>();
  for (const ev of academicEvents) {
    if (ev.type !== 'holiday' && ev.type !== 'break') continue;
    let cur = ev.startDate > clampedStart ? ev.startDate : clampedStart;
    const end = ev.endDate < clampedEnd ? ev.endDate : clampedEnd;
    while (cur <= end) {
      holidayLabels.set(cur, ev.title);
      cur = addDaysToLocalDate(cur, 1);
    }
  }

  const overrideByDate = new Map<string, DayOrderOverride>();
  for (const ov of dayOrderOverrides) {
    overrideByDate.set(ov.dateLocal, ov);
  }

  const logById = new Map<string, AttendanceLog>();
  for (const log of attendanceLogs) {
    logById.set(buildAttendanceLogId(log.courseId, log.blockId, log.dateLocal), log);
  }

  let curDate = clampedStart;
  while (curDate <= clampedEnd) {
    const override = overrideByDate.get(curDate);
    const effectiveDow = override ? override.followsDayOfWeek : dayOfWeekForLocalDate(curDate);
    const holidayLabel = holidayLabels.get(curDate);
    const isHoliday = Boolean(holidayLabel);

    const dayOccurrences: ExpandedClassOccurrence[] = [];
    for (const course of courses) {
      for (const block of Object.values(course.scheduleBlocksById)) {
        if (block.dayOfWeek !== effectiveDow) continue;
        const attendanceLogId = buildAttendanceLogId(course.id, block.blockId, curDate);
        const log = logById.get(attendanceLogId);
        dayOccurrences.push({
          dateLocal: curDate,
          course,
          block,
          attendanceLogId,
          attendanceStatus: log?.status,
          isHoliday,
          holidayLabel,
          isDayOrderOverride: Boolean(override),
          overrideLabel: override?.label,
          effectiveDayOfWeek: effectiveDow,
        });
      }
    }

    dayOccurrences.sort(
      (a, b) => timeLocalToMinutes(a.block.startLocal) - timeLocalToMinutes(b.block.startLocal)
    );
    if (dayOccurrences.length > 0) {
      result.set(curDate, dayOccurrences);
    }
    curDate = addDaysToLocalDate(curDate, 1);
  }

  return result;
}

/**
 * Pure local-date range intersection for multi-day events (never shifts across timezones!).
 */
export function getAcademicEventsForDate(
  events: AcademicEvent[],
  dateLocal: string
): AcademicEvent[] {
  return events.filter((ev) => ev.startDate <= dateLocal && dateLocal <= ev.endDate);
}

export function getAcademicEventsOverlappingRange(
  events: AcademicEvent[],
  rangeStart: string,
  rangeEnd: string
): AcademicEvent[] {
  return events.filter((ev) => ev.startDate <= rangeEnd && ev.endDate >= rangeStart);
}

// ---------------- A7: Capped Workload Intensity & Merged Crunch-Week Ranges ----------------

/**
 * A7: "Graded" = weightPct > 0 OR weightPct unknown (null/undefined), excluding
 * completed, archived, TURNED_IN, and RETURNED tasks.
 */
export function isGradedActiveTask(task: TaskItem): boolean {
  if (
    task.completed ||
    task.archived === true ||
    task.classroomSubmissionState === 'TURNED_IN' ||
    task.classroomSubmissionState === 'RETURNED'
  ) {
    return false;
  }
  if (typeof task.weightPct === 'number' && !Number.isNaN(task.weightPct)) {
    return task.weightPct > 0;
  }
  return true; // unknown weight counts as graded (A7)
}

export interface DayWorkloadSummary {
  dateLocal: string;
  taskScore: number; // min(100, topScore + 0.25 * sum(otherScores))
  examBonus: number;
  totalIntensity: number;
  band: WorkloadIntensityBand;
  gradedCount: number; // graded active tasks due on dateLocal + exams on dateLocal
  examCount: number;
  taskCount: number;
}

export function computeDayWorkloadFromBuckets(params: {
  dateLocal: string;
  dueTasks: TaskItem[];
  dayEvents: AcademicEvent[];
  now?: Date;
}): DayWorkloadSummary {
  const now = params.now ?? new Date();
  const activeDueTasks = params.dueTasks.filter(
    (t) =>
      !t.completed &&
      t.archived !== true &&
      t.classroomSubmissionState !== 'TURNED_IN' &&
      t.classroomSubmissionState !== 'RETURNED'
  );

  const scores = activeDueTasks
    .map((t) => computeTaskPriority(t, now).total)
    .filter((s) => s > 0)
    .sort((a, b) => b - a);

  let taskScore = 0;
  if (scores.length > 0) {
    const topScore = scores[0];
    let restSum = 0;
    for (let i = 1; i < scores.length; i++) restSum += scores[i];
    taskScore = Math.min(
      CALENDAR_INTENSITY_CONFIG.maxIntensity,
      Math.round(topScore + CALENDAR_INTENSITY_CONFIG.secondaryTaskMultiplier * restSum)
    );
  }

  let examCount = 0;
  for (let i = 0; i < params.dayEvents.length; i++) {
    if (params.dayEvents[i].type === 'exam') examCount++;
  }
  const examBonus = examCount * CALENDAR_INTENSITY_CONFIG.examIntensityBonus;
  // C7: Apply exam bonus BEFORE clamping final intensity strictly to 0..100
  const totalIntensity = Math.max(
    0,
    Math.min(CALENDAR_INTENSITY_CONFIG.maxIntensity, taskScore + examBonus)
  );

  let gradedTasksCount = 0;
  for (let i = 0; i < activeDueTasks.length; i++) {
    if (isGradedActiveTask(activeDueTasks[i])) gradedTasksCount++;
  }

  return {
    dateLocal: params.dateLocal,
    taskScore,
    examBonus,
    totalIntensity,
    band: classifyIntensityBand(totalIntensity),
    gradedCount: gradedTasksCount + examCount,
    examCount,
    taskCount: activeDueTasks.length,
  };
}

/**
 * O(T + E + D) pre-indexed workload calculation across a list of dates.
 */
export function buildDayWorkloadMap(params: {
  dates: string[];
  tasks: TaskItem[];
  academicEvents: AcademicEvent[];
  timeZone?: string;
  now?: Date;
  preIndexedTasksByDate?: Map<string, TaskItem[]>;
  preIndexedEventsByDate?: Map<string, AcademicEvent[]>;
}): Map<string, DayWorkloadSummary> {
  const result = new Map<string, DayWorkloadSummary>();
  if (params.dates.length === 0) return result;

  const tz = params.timeZone ?? DEFAULT_TIMEZONE;
  const now = params.now ?? new Date();

  let minDate = params.dates[0];
  let maxDate = params.dates[0];
  for (let i = 1; i < params.dates.length; i++) {
    const d = params.dates[i];
    if (d < minDate) minDate = d;
    if (d > maxDate) maxDate = d;
  }

  let tasksByDate = params.preIndexedTasksByDate;
  if (!tasksByDate) {
    tasksByDate = new Map<string, TaskItem[]>();
    for (let i = 0; i < params.tasks.length; i++) {
      const t = params.tasks[i];
      if (
        t.completed ||
        t.archived === true ||
        t.classroomSubmissionState === 'TURNED_IN' ||
        t.classroomSubmissionState === 'RETURNED' ||
        !t.dueAtUtc
      ) {
        continue;
      }
      const ms = Date.parse(t.dueAtUtc);
      if (Number.isNaN(ms)) continue;
      const dateLocal = getLocalDateParts(new Date(ms), tz).dateLocal;
      if (dateLocal < minDate || dateLocal > maxDate) continue;
      let arr = tasksByDate.get(dateLocal);
      if (!arr) {
        arr = [];
        tasksByDate.set(dateLocal, arr);
      }
      arr.push(t);
    }
  }

  let eventsByDate = params.preIndexedEventsByDate;
  if (!eventsByDate) {
    eventsByDate = new Map<string, AcademicEvent[]>();
    for (let i = 0; i < params.academicEvents.length; i++) {
      const ev = params.academicEvents[i];
      if (ev.type !== 'exam') continue;
      if (ev.endDate < minDate || ev.startDate > maxDate) continue;
      let cur = ev.startDate > minDate ? ev.startDate : minDate;
      const end = ev.endDate < maxDate ? ev.endDate : maxDate;
      while (cur <= end) {
        let arr = eventsByDate.get(cur);
        if (!arr) {
          arr = [];
          eventsByDate.set(cur, arr);
        }
        arr.push(ev);
        cur = addDaysToLocalDate(cur, 1);
      }
    }
  }

  for (let i = 0; i < params.dates.length; i++) {
    const dateLocal = params.dates[i];
    if (result.has(dateLocal)) continue;
    result.set(
      dateLocal,
      computeDayWorkloadFromBuckets({
        dateLocal,
        dueTasks: tasksByDate.get(dateLocal) ?? [],
        dayEvents: eventsByDate.get(dateLocal) ?? [],
        now,
      })
    );
  }

  return result;
}

export function computeDayWorkload(params: {
  dateLocal: string;
  tasks: TaskItem[];
  academicEvents: AcademicEvent[];
  timeZone?: string;
  now?: Date;
}): DayWorkloadSummary {
  const tz = params.timeZone ?? DEFAULT_TIMEZONE;
  const now = params.now ?? new Date();

  const dueTasks = params.tasks.filter((t) => {
    if (
      t.completed ||
      t.archived === true ||
      t.classroomSubmissionState === 'TURNED_IN' ||
      t.classroomSubmissionState === 'RETURNED' ||
      !t.dueAtUtc
    ) {
      return false;
    }
    const ms = Date.parse(t.dueAtUtc);
    if (Number.isNaN(ms)) return false;
    return getLocalDateParts(new Date(ms), tz).dateLocal === params.dateLocal;
  });

  const examsOnDay = params.academicEvents.filter(
    (ev) => ev.type === 'exam' && ev.startDate <= params.dateLocal && params.dateLocal <= ev.endDate
  );

  return computeDayWorkloadFromBuckets({
    dateLocal: params.dateLocal,
    dueTasks,
    dayEvents: examsOnDay,
    now,
  });
}

export interface CrunchBannerRange {
  startDate: string; // YYYY-MM-DD inclusive
  endDate: string; // YYYY-MM-DD inclusive
  totalGradedItems: number;
  dates: string[];
}

/**
 * A7: Detect crunch ranges where >= 3 graded deadlines/exams fall within any 3-day window
 * (even across a holiday), then MERGE overlapping/adjacent windows into single banner ranges.
 */
export function detectMergedCrunchRanges(params: {
  rangeStart: string;
  rangeEnd: string;
  tasks: TaskItem[];
  academicEvents: AcademicEvent[];
  timeZone?: string;
}): CrunchBannerRange[] {
  const tz = params.timeZone ?? DEFAULT_TIMEZONE;
  const { rangeStart, rangeEnd, tasks, academicEvents } = params;
  if (rangeStart > rangeEnd) return [];

  // Pre-count graded items per local date across the range
  const gradedByDate = new Map<string, number>();

  for (const t of tasks) {
    if (!isGradedActiveTask(t) || !t.dueAtUtc) continue;
    const ms = Date.parse(t.dueAtUtc);
    if (Number.isNaN(ms)) continue;
    const d = getLocalDateParts(new Date(ms), tz).dateLocal;
    if (d >= rangeStart && d <= rangeEnd) {
      gradedByDate.set(d, (gradedByDate.get(d) ?? 0) + 1);
    }
  }

  for (const ev of academicEvents) {
    if (ev.type !== 'exam') continue;
    let cur = ev.startDate > rangeStart ? ev.startDate : rangeStart;
    const end = ev.endDate < rangeEnd ? ev.endDate : rangeEnd;
    while (cur <= end) {
      gradedByDate.set(cur, (gradedByDate.get(cur) ?? 0) + 1);
      cur = addDaysToLocalDate(cur, 1);
    }
  }

  const allDates: string[] = [];
  let cur = rangeStart;
  while (cur <= rangeEnd) {
    allDates.push(cur);
    cur = addDaysToLocalDate(cur, 1);
  }

  const winSize = CRUNCH_WEEK_CONFIG.windowDays;
  const minItems = CRUNCH_WEEK_CONFIG.minGradedItems;
  const rawWindows: Array<{ startIdx: number; endIdx: number }> = [];

  for (let i = 0; i < allDates.length; i++) {
    const endIdx = Math.min(allDates.length - 1, i + winSize - 1);
    let count = 0;
    for (let j = i; j <= endIdx; j++) {
      count += gradedByDate.get(allDates[j]) ?? 0;
    }
    if (count >= minItems) {
      // Trim leading/trailing zero-item days within the triggering window?
      // Keep exact 3-day window bounds (trimmed only if endIdx < i + winSize - 1 at term end)
      // Wait: trimming empty padding keeps banners tight around actual deadlines!
      let firstNonZero = i;
      while (firstNonZero <= endIdx && (gradedByDate.get(allDates[firstNonZero]) ?? 0) === 0) {
        firstNonZero += 1;
      }
      let lastNonZero = endIdx;
      while (lastNonZero >= firstNonZero && (gradedByDate.get(allDates[lastNonZero]) ?? 0) === 0) {
        lastNonZero -= 1;
      }
      rawWindows.push({ startIdx: firstNonZero, endIdx: lastNonZero });
    }
  }

  if (rawWindows.length === 0) return [];

  // Merge overlapping or contiguous windows (next.startIdx <= prev.endIdx + 1)
  const merged: Array<{ startIdx: number; endIdx: number }> = [rawWindows[0]];
  for (let k = 1; k < rawWindows.length; k++) {
    const next = rawWindows[k];
    const prev = merged[merged.length - 1];
    if (next.startIdx <= prev.endIdx + 1) {
      prev.endIdx = Math.max(prev.endIdx, next.endIdx);
    } else {
      merged.push({ ...next });
    }
  }

  return merged.map(({ startIdx, endIdx }) => {
    const dates = allDates.slice(startIdx, endIdx + 1);
    const totalGradedItems = dates.reduce((acc, d) => acc + (gradedByDate.get(d) ?? 0), 0);
    return {
      startDate: dates[0],
      endDate: dates[dates.length - 1],
      totalGradedItems,
      dates,
    };
  });
}

// ---------------- A4 & A5: Deterministic Google Event IDs & Idempotent Sync Engine ----------------

const BASE32HEX_ALPHABET = '0123456789abcdefghijklmnopqrstuv';
const GOOGLE_EVENT_ID_REGEX = /^[0-9a-v]{5,1024}$/;

/**
 * Pure deterministic base32hex encoder (RFC 2938 §3.1.2: lowercase a-v and 0-9, 5..1024 chars)
 * verified against Google Calendar API v3 `events.insert` `id` constraints (A4).
 */
export function encodeBase32Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32HEX_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32HEX_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

/**
 * A4: Derive a deterministic, Google-Calendar-valid event ID (`^[0-9a-v]{5,1024}$`)
 * from `(kind, itemId)` so retries after a Firestore write failure collide cleanly (409)
 * instead of creating duplicate events.
 */
export function deriveDeterministicGoogleEventId(
  kind: 'ae' | 'task' | 'gym' | 'cls' | 'ov',
  itemId: string
): string {
  const encoded = encodeBase32Hex(`cad:${kind}:${itemId}`);
  const id = `cad${encoded}`.slice(0, 128);
  return id.length >= 5 ? id : id.padEnd(5, '0');
}

export function isValidGoogleCalendarEventId(id: string): boolean {
  return GOOGLE_EVENT_ID_REGEX.test(id);
}

export interface PlannedCalendarEventPayload {
  deterministicId: string;
  existingCalendarEventId?: string;
  itemKind: 'academicEvent' | 'task' | 'gymDay' | 'courseBlock' | 'dayOrderClass';
  itemId: string;
  secondaryKey?: string; // e.g., blockId for courseBlock or `${courseId}_${blockId}` for dayOrderClass
  summary: string;
  description?: string;
  location?: string;
  allDay: boolean;
  startDate?: string; // inclusive YYYY-MM-DD (converted to exclusive end.date on write, A3)
  endDate?: string;
  startUtc?: string;
  endUtc?: string;
  timeZone: string;
  recurrence?: string[]; // RRULE + EXDATE lines (A5)
  popupMinutesBefore?: number;
}

export interface SemesterSyncPreviewCounts {
  holidaysAndBreaks: number;
  exams: number;
  otherAcademicEvents: number;
  deadlinesAndHomework: number;
  gymSeries: number;
  classSeries: number;
  overrideClasses: number;
  skippedSampleOrUnconfirmed: number;
  totalOperations: number;
}

const GCAL_BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

function firstWeekdayInRange(startDate: string, targetDow: number): string {
  for (let i = 0; i < 7; i++) {
    const candidate = addDaysToLocalDate(startDate, i);
    if (dayOfWeekForLocalDate(candidate) === targetDow) return candidate;
  }
  return startDate;
}

function toRruleUntilUtc(dateLocal: string, timeZone: string): string {
  const iso = localWallClockToUtcIso(dateLocal, '23:59', timeZone);
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Build the complete deterministic semester sync plan (A3, A4, A5, L10).
 * - Never includes `isSample: true` rows.
 * - Never includes low-confidence rows until `confirmed === true`.
 * - Class sync is default-off (`includeClasses: false`). When enabled, generates weekly
 *   recurring series with `EXDATE` for holidays + one-off events for `dayOrderOverrides`.
 * - Gym sync generates one recurring series per gym day (never individual instances).
 */
export function buildSemesterSyncPlan(params: {
  academicEvents: AcademicEvent[];
  tasks: TaskItem[];
  gymDays: GymDay[];
  courses: Course[];
  dayOrderOverrides: DayOrderOverride[];
  term: AcademicTerm;
  includeClasses?: boolean; // A5: default false
  timeZone?: string;
}): {
  items: PlannedCalendarEventPayload[];
  counts: SemesterSyncPreviewCounts;
} {
  const tz = params.timeZone ?? DEFAULT_TIMEZONE;
  const includeClasses = params.includeClasses === true;
  const items: PlannedCalendarEventPayload[] = [];
  const counts: SemesterSyncPreviewCounts = {
    holidaysAndBreaks: 0,
    exams: 0,
    otherAcademicEvents: 0,
    deadlinesAndHomework: 0,
    gymSeries: 0,
    classSeries: 0,
    overrideClasses: 0,
    skippedSampleOrUnconfirmed: 0,
    totalOperations: 0,
  };

  const holidayDates = buildHolidayDateSet(params.term, params.academicEvents);
  const untilUtc = toRruleUntilUtc(params.term.semesterEndDate, tz);

  // 1. Academic Events (holidays, breaks, exam_weeks, exams, admin_deadlines, events)
  for (const ev of params.academicEvents) {
    if (ev.isSample || (ev.confidence === 'low' && !ev.confirmed)) {
      counts.skippedSampleOrUnconfirmed += 1;
      continue;
    }

    const deterministicId = deriveDeterministicGoogleEventId('ae', ev.id);
    if (ev.allDay || !ev.startTimeLocal) {
      items.push({
        deterministicId,
        existingCalendarEventId: ev.calendarEventId,
        itemKind: 'academicEvent',
        itemId: ev.id,
        summary: ev.type === 'exam' ? `Exam: ${ev.title}` : ev.title,
        description: ev.notes,
        location: ev.room,
        allDay: true,
        startDate: ev.startDate,
        endDate: ev.endDate,
        timeZone: tz,
        popupMinutesBefore: ev.type === 'exam' || ev.type === 'admin_deadline' ? 60 : undefined,
      });
    } else {
      const startUtc = localWallClockToUtcIso(ev.startDate, ev.startTimeLocal, tz);
      const endUtc = ev.endTimeLocal
        ? localWallClockToUtcIso(ev.endDate, ev.endTimeLocal, tz)
        : new Date(Date.parse(startUtc) + 120 * 60 * 1000).toISOString();
      items.push({
        deterministicId,
        existingCalendarEventId: ev.calendarEventId,
        itemKind: 'academicEvent',
        itemId: ev.id,
        summary: ev.type === 'exam' ? `Exam: ${ev.title}` : ev.title,
        description: ev.notes,
        location: ev.room,
        allDay: false,
        startUtc,
        endUtc,
        timeZone: tz,
        popupMinutesBefore: ev.type === 'exam' ? 60 : 30,
      });
    }

    if (ev.type === 'holiday' || ev.type === 'break') counts.holidaysAndBreaks += 1;
    else if (ev.type === 'exam') counts.exams += 1;
    else counts.otherAcademicEvents += 1;
  }

  // 2. Active non-sample tasks with due dates
  for (const task of params.tasks) {
    if (task.isSample) {
      counts.skippedSampleOrUnconfirmed += 1;
      continue;
    }
    if (
      task.completed ||
      task.archived ||
      task.classroomSubmissionState === 'TURNED_IN' ||
      task.classroomSubmissionState === 'RETURNED' ||
      !task.dueAtUtc
    ) {
      continue;
    }
    const dueMs = Date.parse(task.dueAtUtc);
    if (Number.isNaN(dueMs)) continue;
    const startUtc = new Date(dueMs - 30 * 60 * 1000).toISOString();
    items.push({
      deterministicId: deriveDeterministicGoogleEventId('task', task.id),
      existingCalendarEventId: task.calendarEventId,
      itemKind: 'task',
      itemId: task.id,
      summary: `Due: ${task.title}`,
      description: task.notes,
      allDay: false,
      startUtc,
      endUtc: task.dueAtUtc,
      timeZone: tz,
      popupMinutesBefore: 60,
    });
    counts.deadlinesAndHomework += 1;
  }

  // 3. Gym recurring series (A5: one weekly series per gym day, never individual instances)
  for (const gym of params.gymDays) {
    if (!gym.exercises || gym.exercises.length === 0) continue;
    const firstDate = firstWeekdayInRange(params.term.semesterStartDate, gym.dayOfWeek);
    const startUtc = localWallClockToUtcIso(firstDate, gym.startLocal || '17:30', tz);
    const endUtc = localWallClockToUtcIso(firstDate, gym.endLocal || '18:45', tz);
    items.push({
      deterministicId: deriveDeterministicGoogleEventId('gym', `day_${gym.dayOfWeek}`),
      existingCalendarEventId: gym.calendarEventId,
      itemKind: 'gymDay',
      itemId: String(gym.dayOfWeek),
      summary: `Gym: ${gym.focusTitle}`,
      allDay: false,
      startUtc,
      endUtc,
      timeZone: tz,
      recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=${GCAL_BYDAY[gym.dayOfWeek]};UNTIL=${untilUtc}`],
      popupMinutesBefore: 15,
    });
    counts.gymSeries += 1;
  }

  // 4. Optional Class recurring series with EXDATEs for holidays + one-offs for dayOrderOverrides (A5)
  if (includeClasses) {
    for (const course of params.courses) {
      if (course.isSample) {
        counts.skippedSampleOrUnconfirmed += 1;
        continue;
      }
      for (const blk of Object.values(course.scheduleBlocksById)) {
        const firstDate = firstWeekdayInRange(params.term.semesterStartDate, blk.dayOfWeek);
        const startUtc = localWallClockToUtcIso(firstDate, blk.startLocal, tz);
        const endUtc = localWallClockToUtcIso(firstDate, blk.endLocal, tz);

        const exdateValues: string[] = [];
        for (const hDate of holidayDates) {
          if (
            hDate >= params.term.semesterStartDate &&
            hDate <= params.term.semesterEndDate &&
            dayOfWeekForLocalDate(hDate) === blk.dayOfWeek
          ) {
            const exIso = localWallClockToUtcIso(hDate, blk.startLocal, tz);
            exdateValues.push(exIso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'));
          }
        }
        // Also exclude dates overridden by a different day-order swap so classes don't double-up
        for (const ov of params.dayOrderOverrides) {
          if (
            !ov.isSample &&
            (ov.confidence === 'high' || ov.confirmed) &&
            dayOfWeekForLocalDate(ov.dateLocal) === blk.dayOfWeek &&
            ov.followsDayOfWeek !== blk.dayOfWeek
          ) {
            const exIso = localWallClockToUtcIso(ov.dateLocal, blk.startLocal, tz);
            const stamp = exIso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
            if (!exdateValues.includes(stamp)) exdateValues.push(stamp);
          }
        }

        const recurrence = [`RRULE:FREQ=WEEKLY;BYDAY=${GCAL_BYDAY[blk.dayOfWeek]};UNTIL=${untilUtc}`];
        if (exdateValues.length > 0) {
          recurrence.push(`EXDATE:${exdateValues.sort().join(',')}`);
        }

        items.push({
          deterministicId: deriveDeterministicGoogleEventId('cls', `${course.id}_${blk.blockId}`),
          existingCalendarEventId: blk.calendarEventId,
          itemKind: 'courseBlock',
          itemId: course.id,
          secondaryKey: blk.blockId,
          summary: `${course.code} ${course.name}`,
          location: course.location,
          allDay: false,
          startUtc,
          endUtc,
          timeZone: tz,
          recurrence,
          popupMinutesBefore: 10,
        });
        counts.classSeries += 1;
      }
    }

    // One-off events for confirmed non-sample dayOrderOverrides
    for (const ov of params.dayOrderOverrides) {
      if (ov.isSample || (ov.confidence === 'low' && !ov.confirmed)) {
        counts.skippedSampleOrUnconfirmed += 1;
        continue;
      }
      if (holidayDates.has(ov.dateLocal)) continue;
      for (const course of params.courses) {
        if (course.isSample) continue;
        for (const blk of Object.values(course.scheduleBlocksById)) {
          if (blk.dayOfWeek !== ov.followsDayOfWeek) continue;
          const key = `${course.id}_${blk.blockId}`;
          items.push({
            deterministicId: deriveDeterministicGoogleEventId('ov', `${ov.dateLocal}_${key}`),
            existingCalendarEventId: ov.calendarEventIds?.[key],
            itemKind: 'dayOrderClass',
            itemId: ov.dateLocal,
            secondaryKey: key,
            summary: `${course.code} ${course.name} (${ov.label})`,
            location: course.location,
            allDay: false,
            startUtc: localWallClockToUtcIso(ov.dateLocal, blk.startLocal, tz),
            endUtc: localWallClockToUtcIso(ov.dateLocal, blk.endLocal, tz),
            timeZone: tz,
            popupMinutesBefore: 10,
          });
          counts.overrideClasses += 1;
        }
      }
    }
  }

  counts.totalOperations = items.length;
  return { items, counts };
}

export interface GoogleCalendarEventBody {
  id: string;
  /** C6: Always 'confirmed' so 409-recovery updates resurrect deleted ('cancelled') Google events */
  status: 'confirmed';
  summary: string;
  description?: string;
  location?: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  recurrence?: string[];
  reminders?: {
    useDefault: boolean;
    overrides: Array<{ method: 'popup'; minutes: number }>;
  };
}

export function buildGoogleEventBody(item: PlannedCalendarEventPayload): GoogleCalendarEventBody {
  const id = item.existingCalendarEventId || item.deterministicId;
  const startEnd = item.allDay
    ? inclusiveToGoogleAllDayRange(item.startDate!, item.endDate || item.startDate!)
    : {
        start: { dateTime: item.startUtc!, timeZone: item.timeZone },
        end: { dateTime: item.endUtc!, timeZone: item.timeZone },
      };

  return {
    id,
    status: 'confirmed',
    summary: item.summary,
    ...(item.description ? { description: item.description } : {}),
    ...(item.location ? { location: item.location } : {}),
    start: startEnd.start,
    end: startEnd.end,
    ...(item.recurrence && item.recurrence.length > 0 ? { recurrence: item.recurrence } : {}),
    ...(typeof item.popupMinutesBefore === 'number'
      ? {
          reminders: {
            useDefault: false,
            overrides: [{ method: 'popup', minutes: item.popupMinutesBefore }],
          },
        }
      : {}),
  };
}

export interface CalendarSyncTransportError extends Error {
  status: number;
}

export interface CalendarSyncTransport {
  insertEvent: (body: GoogleCalendarEventBody) => Promise<{ id: string }>;
  updateEvent: (eventId: string, body: GoogleCalendarEventBody) => Promise<{ id: string }>;
  deleteEvent: (eventId: string) => Promise<void>;
}

export interface SemesterSyncProgress {
  completed: number;
  total: number;
  created: number;
  updated: number;
  deleted: number;
  failed: number;
}

export interface SemesterSyncResult extends SemesterSyncProgress {
  syncedIds: Array<{
    itemKind: PlannedCalendarEventPayload['itemKind'];
    itemId: string;
    secondaryKey?: string;
    calendarEventId: string;
  }>;
  errors: Array<{ itemId: string; message: string }>;
}

function isRetryableRateLimit(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  return status === 429 || status === 403 || (typeof status === 'number' && status >= 500);
}

/**
 * A4: Idempotent, concurrency-limited (~5), exponential-backoff semester sync runner.
 * - Uses deterministic Google event IDs on `insertEvent`.
 * - On HTTP `409 Conflict`, treats event as already existing and calls `updateEvent`.
 * - If an item already has `existingCalendarEventId`, updates it directly (and if 404/410, re-inserts).
 * - Deletes any `obsoleteEventIds` (removed items) cleanly (ignoring 404/410).
 */
export async function executeIdempotentSemesterSync(params: {
  plannedItems: PlannedCalendarEventPayload[];
  obsoleteEventIds?: string[];
  transport: CalendarSyncTransport;
  concurrency?: number;
  baseBackoffMs?: number;
  maxRetries?: number;
  sleepFn?: (ms: number) => Promise<void>;
  onProgress?: (progress: SemesterSyncProgress) => void;
}): Promise<SemesterSyncResult> {
  const concurrency = Math.max(1, params.concurrency ?? CALENDAR_SYNC_CONFIG.maxConcurrency);
  const baseBackoffMs = params.baseBackoffMs ?? CALENDAR_SYNC_CONFIG.baseBackoffMs;
  const maxRetries = params.maxRetries ?? CALENDAR_SYNC_CONFIG.maxRetries;
  const sleep = params.sleepFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  const obsolete = params.obsoleteEventIds ?? [];
  const total = params.plannedItems.length + obsolete.length;
  const state: SemesterSyncResult = {
    completed: 0,
    total,
    created: 0,
    updated: 0,
    deleted: 0,
    failed: 0,
    syncedIds: [],
    errors: [],
  };

  const withBackoff = async <T,>(fn: () => Promise<T>): Promise<T> => {
    let attempt = 0;
    while (true) {
      try {
        return await fn();
      } catch (err) {
        if (isRetryableRateLimit(err) && attempt < maxRetries) {
          const delay = baseBackoffMs * Math.pow(2, attempt);
          attempt += 1;
          await sleep(delay);
          continue;
        }
        throw err;
      }
    }
  };

  type Job =
    | { kind: 'upsert'; item: PlannedCalendarEventPayload }
    | { kind: 'delete'; eventId: string };

  const queue: Job[] = [
    ...params.plannedItems.map((item) => ({ kind: 'upsert' as const, item })),
    ...obsolete.map((eventId) => ({ kind: 'delete' as const, eventId })),
  ];

  let nextIdx = 0;

  const runWorker = async () => {
    while (nextIdx < queue.length) {
      const idx = nextIdx++;
      const job = queue[idx];
      try {
        if (job.kind === 'delete') {
          try {
            await withBackoff(() => params.transport.deleteEvent(job.eventId));
            state.deleted += 1;
          } catch (err) {
            const status = (err as { status?: number })?.status;
            if (status === 404 || status === 410) {
              state.deleted += 1;
            } else {
              throw err;
            }
          }
        } else {
          const body = buildGoogleEventBody(job.item);
          let resolvedId: string;

          if (job.item.existingCalendarEventId) {
            try {
              const upd = await withBackoff(() =>
                params.transport.updateEvent(job.item.existingCalendarEventId!, body)
              );
              resolvedId = upd.id;
              state.updated += 1;
            } catch (err) {
              const status = (err as { status?: number })?.status;
              if (status === 404 || status === 410) {
                const ins = await withBackoff(() => params.transport.insertEvent(body));
                resolvedId = ins.id;
                state.created += 1;
              } else {
                throw err;
              }
            }
          } else {
            try {
              const ins = await withBackoff(() => params.transport.insertEvent(body));
              resolvedId = ins.id;
              state.created += 1;
            } catch (err) {
              const status = (err as { status?: number })?.status;
              // A4: 409 Conflict -> deterministic event ID already exists on Google Calendar -> update it!
              if (status === 409) {
                const upd = await withBackoff(() =>
                  params.transport.updateEvent(body.id, body)
                );
                resolvedId = upd.id;
                state.updated += 1;
              } else {
                throw err;
              }
            }
          }

          state.syncedIds.push({
            itemKind: job.item.itemKind,
            itemId: job.item.itemId,
            secondaryKey: job.item.secondaryKey,
            calendarEventId: resolvedId,
          });
        }
      } catch (err) {
        state.failed += 1;
        state.errors.push({
          itemId: job.kind === 'delete' ? job.eventId : job.item.itemId,
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        state.completed += 1;
        params.onProgress?.({
          completed: state.completed,
          total: state.total,
          created: state.created,
          updated: state.updated,
          deleted: state.deleted,
          failed: state.failed,
        });
      }
    }
  };

  const workerCount = Math.min(concurrency, queue.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return state;
}
