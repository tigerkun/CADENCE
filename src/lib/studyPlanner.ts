import {
  addDaysToLocalDate,
  dayOfWeekForLocalDate,
  getLocalDateParts,
  timeLocalToMinutes,
} from './dates';
import { getTodayMessStatus } from './mess';
import { partitionAndRankTasks } from './priority';
import { expandClassesForVisibleRange } from './semesterCalendar';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
  type AttendanceLog,
  type Course,
  type DayOrderOverride,
  type GoogleCalendarEvent,
  type GymDay,
  type MessSchedule,
  type StudyBlock,
  type TaskEffort,
  type TaskItem,
} from '../types/cadence';

export const MIN_STUDY_GAP_MINUTES = 45;
export const MAX_STUDY_BLOCK_MINUTES = 90;
export const SPLIT_BREAK_MINUTES = 10;
export const DEFAULT_WAKE_TIME_LOCAL = '07:00';
export const DEFAULT_SLEEP_TIME_LOCAL = '23:00';

export interface TimeInterval {
  startMin: number;
  endMin: number;
  reason?: string;
}

export interface FreeStudyGap {
  dateLocal: string;
  startMin: number;
  endMin: number;
  startLocal: string;
  endLocal: string;
  durationMinutes: number;
}

export type StudyFreeGap = FreeStudyGap;

export interface ProposedStudyBlock {
  proposalId: string;
  proposalKey: string;
  dateLocal: string;
  startLocal: string;
  endLocal: string;
  durationMinutes: number;
  taskId: string;
  courseId?: string;
  title: string;
  partLabel?: string;
  priorityScore: number;
  effort: TaskEffort;
}

export function minutesToTimeLocal(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Effort -> target study duration(s).
 * Low: 45m, Medium: 90m, High: up to 120m split into blocks of at most 90m with 10m breaks (e.g. 60 + 60).
 */
export function effortToBlockDurations(effort: TaskEffort): number[] {
  if (effort === 'low') return [45];
  if (effort === 'high') return [60, 60]; // 120m total, each <= 90m with 10m break between
  return [90];
}

function mergeBusyIntervals(intervals: TimeInterval[], minBound: number, maxBound: number): TimeInterval[] {
  const clamped = intervals
    .map((iv) => ({
      startMin: Math.max(minBound, Math.min(maxBound, iv.startMin)),
      endMin: Math.max(minBound, Math.min(maxBound, iv.endMin)),
    }))
    .filter((iv) => iv.endMin > iv.startMin)
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);

  if (clamped.length === 0) return [];
  const merged: TimeInterval[] = [{ ...clamped[0] }];
  for (let i = 1; i < clamped.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = clamped[i];
    if (curr.startMin <= prev.endMin) {
      prev.endMin = Math.max(prev.endMin, curr.endMin);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

/**
 * Computes deterministic >= 45-min free study gaps for a single local date:
 * - Respects configurable wake/sleep hours (clamped within 00:00..23:59)
 * - Adds class walkTimeMinutes buffer before & after classes
 * - Excludes non-skipped hostel mess meal windows
 * - Excludes gym slot for that weekday
 * - Excludes timed academic events, Google Calendar events, and existing accepted StudyBlocks
 * - Respects past-time cutoff when planning today (never schedules blocks in the past)
 */
export function findFreeStudyGaps(params: {
  dateLocal: string;
  courses: Course[];
  academicTerm: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  attendanceLogs: AttendanceLog[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  calendarEvents?: GoogleCalendarEvent[];
  acceptedStudyBlocks?: StudyBlock[];
  walkTimeMinutes?: number;
  wakeTimeLocal?: string;
  sleepTimeLocal?: string;
  nowLocalMinutes?: number | null;
  minGapMinutes?: number;
  timeZone?: string;
}): FreeStudyGap[] {
  const minGap = Math.max(15, params.minGapMinutes ?? MIN_STUDY_GAP_MINUTES);
  const walkMin = Math.max(0, Math.min(45, params.walkTimeMinutes ?? 10));
  const wakeMin = timeLocalToMinutes(params.wakeTimeLocal || DEFAULT_WAKE_TIME_LOCAL);
  const rawSleepMin = timeLocalToMinutes(params.sleepTimeLocal || DEFAULT_SLEEP_TIME_LOCAL);
  // If sleepTimeLocal <= wakeTimeLocal (e.g. "00:00" midnight), clamp day window cleanly to 23:59
  const sleepMin = rawSleepMin <= wakeMin ? 23 * 60 + 59 : Math.min(23 * 60 + 59, rawSleepMin);

  // Past-time handling: round current time up to next 5-minute boundary
  let effectiveStart = wakeMin;
  if (typeof params.nowLocalMinutes === 'number' && Number.isFinite(params.nowLocalMinutes)) {
    const roundedNow = Math.ceil(params.nowLocalMinutes / 5) * 5;
    effectiveStart = Math.max(wakeMin, roundedNow);
  }
  if (sleepMin - effectiveStart < minGap) {
    return [];
  }

  const busy: TimeInterval[] = [];

  // 1. Classes + walk time buffer
  const expanded = expandClassesForVisibleRange({
    courses: params.courses,
    term: params.academicTerm,
    academicEvents: params.academicEvents,
    dayOrderOverrides: params.dayOrderOverrides,
    attendanceLogs: params.attendanceLogs,
    rangeStart: params.dateLocal,
    rangeEnd: params.dateLocal,
  });
  const classOccs = expanded.get(params.dateLocal) ?? [];
  for (const occ of classOccs) {
    if (occ.attendanceStatus === 'cancelled') continue;
    busy.push({
      startMin: timeLocalToMinutes(occ.block.startLocal) - walkMin,
      endMin: timeLocalToMinutes(occ.block.endLocal) + walkMin,
      reason: `Class ${occ.course.code}`,
    });
  }

  // 2. Non-skipped hostel mess meal windows
  const messStatus = getTodayMessStatus({
    messSchedule: params.messSchedule,
    dateLocal: params.dateLocal,
    timeZone: params.timeZone,
  });
  if (!messStatus.isMessOff) {
    for (const entry of messStatus.meals) {
      if (entry.skipped) continue;
      busy.push({
        startMin: timeLocalToMinutes(entry.meal.startLocal),
        endMin: timeLocalToMinutes(entry.meal.endLocal),
        reason: `Mess ${entry.meal.type}`,
      });
    }
  }

  // 3. Gym slot for that weekday
  const dow = dayOfWeekForLocalDate(params.dateLocal);
  const gymDay = params.gymDays.find((g) => g.dayOfWeek === dow);
  if (gymDay && gymDay.exercises.length > 0 && gymDay.startLocal && gymDay.endLocal) {
    busy.push({
      startMin: timeLocalToMinutes(gymDay.startLocal),
      endMin: timeLocalToMinutes(gymDay.endLocal),
      reason: `Gym ${gymDay.focusTitle}`,
    });
  }

  // 4. Timed academic events (e.g. exams)
  for (const ev of params.academicEvents) {
    if (ev.allDay || !ev.startTimeLocal) continue;
    if (ev.startDate <= params.dateLocal && ev.endDate >= params.dateLocal) {
      const s = timeLocalToMinutes(ev.startTimeLocal);
      const e = ev.endTimeLocal ? timeLocalToMinutes(ev.endTimeLocal) : s + 90;
      busy.push({ startMin: s, endMin: e, reason: ev.title });
    }
  }

  // 5. Timed Google Calendar events
  for (const gEv of params.calendarEvents ?? []) {
    if (gEv.allDay) continue;
    const sParts = getLocalDateParts(new Date(gEv.startIso), params.timeZone);
    const eParts = getLocalDateParts(new Date(gEv.endIso), params.timeZone);
    if (sParts.dateLocal === params.dateLocal || eParts.dateLocal === params.dateLocal) {
      const sMin = sParts.dateLocal === params.dateLocal ? sParts.hour * 60 + sParts.minute : 0;
      const eMin = eParts.dateLocal === params.dateLocal ? eParts.hour * 60 + eParts.minute : 23 * 60 + 59;
      busy.push({ startMin: sMin, endMin: eMin, reason: gEv.summary });
    }
  }

  // 6. Existing accepted study blocks (never overlap or overwrite accepted blocks)
  for (const blk of params.acceptedStudyBlocks ?? []) {
    if (blk.dateLocal !== params.dateLocal) continue;
    busy.push({
      startMin: timeLocalToMinutes(blk.startLocal),
      endMin: timeLocalToMinutes(blk.endLocal),
      reason: `Study ${blk.title}`,
    });
  }

  const mergedBusy = mergeBusyIntervals(busy, effectiveStart, sleepMin);
  const gaps: FreeStudyGap[] = [];
  let cursor = effectiveStart;

  for (const iv of mergedBusy) {
    if (iv.startMin - cursor >= minGap) {
      gaps.push({
        dateLocal: params.dateLocal,
        startMin: cursor,
        endMin: iv.startMin,
        startLocal: minutesToTimeLocal(cursor),
        endLocal: minutesToTimeLocal(iv.startMin),
        durationMinutes: iv.startMin - cursor,
      });
    }
    cursor = Math.max(cursor, iv.endMin);
  }
  if (sleepMin - cursor >= minGap) {
    gaps.push({
      dateLocal: params.dateLocal,
      startMin: cursor,
      endMin: sleepMin,
      startLocal: minutesToTimeLocal(cursor),
      endLocal: minutesToTimeLocal(sleepMin),
      durationMinutes: sleepMin - cursor,
    });
  }

  return gaps;
}

/**
 * Deterministic allocation of priority-ranked pending tasks into free gaps for one day.
 * - Already-accepted blocks for tasks are respected (won't duplicate a task already fully scheduled today)
 * - Supports `skippedTaskIds` and `shuffleSeed` (rotates gap selection deterministically)
 */
export function proposeStudyBlocksForDay(params: {
  dateLocal: string;
  tasks: TaskItem[];
  freeGaps: FreeStudyGap[];
  acceptedStudyBlocks?: StudyBlock[];
  skippedTaskIds?: string[];
  shuffleSeed?: number;
  now?: Date;
  maxBlocks?: number;
}): ProposedStudyBlock[] {
  const now = params.now ?? new Date();
  const maxBlocks = params.maxBlocks ?? 6;
  const skippedSet = new Set(params.skippedTaskIds ?? []);
  const acceptedForDay = (params.acceptedStudyBlocks ?? []).filter(
    (b) => b.dateLocal === params.dateLocal
  );
  const acceptedMinutesByTask = new Map<string, number>();
  for (const blk of acceptedForDay) {
    if (blk.taskId) {
      acceptedMinutesByTask.set(
        blk.taskId,
        (acceptedMinutesByTask.get(blk.taskId) ?? 0) + blk.durationMinutes
      );
    }
  }

  const { activeRanked } = partitionAndRankTasks(params.tasks, now);
  const eligibleTasks = activeRanked.filter(({ task }) => {
    if (skippedSet.has(task.id)) return false;
    const needed = effortToBlockDurations(task.effort).reduce((a, b) => a + b, 0);
    const alreadyScheduled = acceptedMinutesByTask.get(task.id) ?? 0;
    return alreadyScheduled < needed;
  });

  if (eligibleTasks.length === 0 || params.freeGaps.length === 0) return [];

  // Working copy of mutable gap cursors; optional deterministic shuffle rotates starting gap
  const shift =
    params.shuffleSeed && params.freeGaps.length > 1
      ? ((params.shuffleSeed % params.freeGaps.length) + params.freeGaps.length) % params.freeGaps.length
      : 0;
  const rotatedGaps = [
    ...params.freeGaps.slice(shift),
    ...params.freeGaps.slice(0, shift),
  ].map((g) => ({ ...g, cursor: g.startMin }));

  const proposals: ProposedStudyBlock[] = [];

  for (const ranked of eligibleTasks) {
    if (proposals.length >= maxBlocks) break;
    const { task, priority } = ranked;
    const durations = effortToBlockDurations(task.effort);
    const alreadyMin = acceptedMinutesByTask.get(task.id) ?? 0;
    let remainingSkip = alreadyMin;

    let partIdx = 0;
    for (const rawDur of durations) {
      if (proposals.length >= maxBlocks) break;
      if (remainingSkip >= rawDur) {
        remainingSkip -= rawDur;
        partIdx += 1;
        continue;
      }
      const targetDur = Math.min(MAX_STUDY_BLOCK_MINUTES, Math.max(MIN_STUDY_GAP_MINUTES, rawDur - remainingSkip));
      remainingSkip = 0;

      // Find first gap that can fit targetDur (or at least 45m if shrinking a 90m block into a 60m gap)
      let placed = false;
      for (const gap of rotatedGaps) {
        const avail = gap.endMin - gap.cursor;
        if (avail < MIN_STUDY_GAP_MINUTES) continue;
        const allocDur = Math.min(targetDur, avail, MAX_STUDY_BLOCK_MINUTES);
        if (allocDur < MIN_STUDY_GAP_MINUTES) continue;

        const startMin = gap.cursor;
        const endMin = startMin + allocDur;
        gap.cursor = endMin + SPLIT_BREAK_MINUTES;

        const proposalId = `prop_${params.dateLocal}_${task.id}_${partIdx}_${startMin}`;
        proposals.push({
          proposalId,
          proposalKey: proposalId,
          dateLocal: params.dateLocal,
          startLocal: minutesToTimeLocal(startMin),
          endLocal: minutesToTimeLocal(endMin),
          durationMinutes: allocDur,
          taskId: task.id,
          courseId: task.courseId,
          title: task.title,
          ...(durations.length > 1 ? { partLabel: `Part ${partIdx + 1}/${durations.length}` } : {}),
          priorityScore: priority.total,
          effort: task.effort,
        });
        placed = true;
        break;
      }
      if (!placed) break;
      partIdx += 1;
    }
  }

  return proposals.sort((a, b) => a.startLocal.localeCompare(b.startLocal));
}

export function proposeStudyBlocksForWeek(params: {
  startDateLocal: string;
  daysCount?: number;
  tasks: TaskItem[];
  courses: Course[];
  academicTerm: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  attendanceLogs: AttendanceLog[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  calendarEvents?: GoogleCalendarEvent[];
  acceptedStudyBlocks?: StudyBlock[];
  walkTimeMinutes?: number;
  wakeTimeLocal?: string;
  sleepTimeLocal?: string;
  skippedTaskIds?: string[];
  shuffleSeed?: number;
  now?: Date;
  timeZone?: string;
}): ProposedStudyBlock[] {
  const daysCount = Math.max(1, Math.min(7, params.daysCount ?? 7));
  const now = params.now ?? new Date();
  const nowParts = getLocalDateParts(now, params.timeZone);
  const nowMin = nowParts.hour * 60 + nowParts.minute;

  const scheduledTaskIds = new Set<string>(params.skippedTaskIds ?? []);
  const allProposals: ProposedStudyBlock[] = [];

  for (let offset = 0; offset < daysCount; offset++) {
    const dateLocal = addDaysToLocalDate(params.startDateLocal, offset);
    const gaps = findFreeStudyGaps({
      dateLocal,
      courses: params.courses,
      academicTerm: params.academicTerm,
      academicEvents: params.academicEvents,
      dayOrderOverrides: params.dayOrderOverrides,
      attendanceLogs: params.attendanceLogs,
      messSchedule: params.messSchedule,
      gymDays: params.gymDays,
      calendarEvents: params.calendarEvents,
      acceptedStudyBlocks: params.acceptedStudyBlocks,
      walkTimeMinutes: params.walkTimeMinutes,
      wakeTimeLocal: params.wakeTimeLocal,
      sleepTimeLocal: params.sleepTimeLocal,
      nowLocalMinutes: dateLocal === nowParts.dateLocal ? nowMin : null,
      timeZone: params.timeZone,
    });

    const dayProps = proposeStudyBlocksForDay({
      dateLocal,
      tasks: params.tasks,
      freeGaps: gaps,
      acceptedStudyBlocks: params.acceptedStudyBlocks,
      skippedTaskIds: Array.from(scheduledTaskIds),
      shuffleSeed: params.shuffleSeed,
      now,
      maxBlocks: 4,
    });

    for (const p of dayProps) {
      allProposals.push(p);
      scheduledTaskIds.add(p.taskId);
    }
  }

  return allProposals;
}

export function proposalToAcceptedStudyBlock(
  proposal: ProposedStudyBlock,
  ownerId: string,
  nowIso = new Date().toISOString()
): StudyBlock {
  const safeTask = proposal.taskId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return {
    ownerId,
    id: `sb_${proposal.dateLocal}_${proposal.startLocal.replace(':', '')}_${safeTask}`,
    dateLocal: proposal.dateLocal,
    startLocal: proposal.startLocal,
    endLocal: proposal.endLocal,
    durationMinutes: proposal.durationMinutes,
    taskId: proposal.taskId,
    courseId: proposal.courseId,
    title: proposal.partLabel ? `${proposal.title} (${proposal.partLabel})` : proposal.title,
    source: 'planner',
    status: 'accepted',
    updatedAtUtc: nowIso,
    schemaVersion: SCHEMA_VERSION,
  };
}

export interface StudyGapDateInput {
  dateLocal: string;
  courses: Course[];
  term?: AcademicTerm;
  academicTerm?: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  attendanceLogs: AttendanceLog[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  calendarEvents?: GoogleCalendarEvent[];
  acceptedStudyBlocks?: StudyBlock[];
  existingStudyBlocks?: StudyBlock[];
  walkTimeMinutes?: number;
  wakeTimeLocal?: string;
  sleepTimeLocal?: string;
  timeZone?: string;
  now?: Date;
}

export function findStudyFreeGapsForDate(params: StudyGapDateInput): FreeStudyGap[] {
  const now = params.now ?? new Date();
  const nowParts = getLocalDateParts(now, params.timeZone);
  const nowLocalMinutes =
    params.dateLocal === nowParts.dateLocal ? nowParts.hour * 60 + nowParts.minute : null;
  const term = params.academicTerm ?? params.term!;
  return findFreeStudyGaps({
    dateLocal: params.dateLocal,
    courses: params.courses,
    academicTerm: term,
    academicEvents: params.academicEvents,
    dayOrderOverrides: params.dayOrderOverrides,
    attendanceLogs: params.attendanceLogs,
    messSchedule: params.messSchedule,
    gymDays: params.gymDays,
    calendarEvents: params.calendarEvents,
    acceptedStudyBlocks: params.acceptedStudyBlocks ?? params.existingStudyBlocks,
    walkTimeMinutes: params.walkTimeMinutes,
    wakeTimeLocal: params.wakeTimeLocal,
    sleepTimeLocal: params.sleepTimeLocal,
    nowLocalMinutes,
    timeZone: params.timeZone,
  });
}

export function proposeDayStudyBlocks(
  params: StudyGapDateInput & {
    tasks: TaskItem[];
    skippedTaskIds?: string[];
    shuffleSeed?: number;
    maxBlocks?: number;
  }
): ProposedStudyBlock[] {
  const freeGaps = findStudyFreeGapsForDate(params);
  return proposeStudyBlocksForDay({
    dateLocal: params.dateLocal,
    tasks: params.tasks,
    freeGaps,
    acceptedStudyBlocks: params.acceptedStudyBlocks ?? params.existingStudyBlocks,
    skippedTaskIds: params.skippedTaskIds,
    shuffleSeed: params.shuffleSeed,
    now: params.now,
    maxBlocks: params.maxBlocks,
  });
}

export function proposeWeekStudyBlocks(params: {
  startDateLocal: string;
  days?: number;
  daysCount?: number;
  tasks: TaskItem[];
  courses: Course[];
  term?: AcademicTerm;
  academicTerm?: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  attendanceLogs: AttendanceLog[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  calendarEvents?: GoogleCalendarEvent[];
  acceptedStudyBlocks?: StudyBlock[];
  existingStudyBlocks?: StudyBlock[];
  walkTimeMinutes?: number;
  wakeTimeLocal?: string;
  sleepTimeLocal?: string;
  skippedTaskIds?: string[];
  shuffleSeed?: number;
  now?: Date;
  timeZone?: string;
}): ProposedStudyBlock[] {
  return proposeStudyBlocksForWeek({
    startDateLocal: params.startDateLocal,
    daysCount: params.daysCount ?? params.days ?? 7,
    tasks: params.tasks,
    courses: params.courses,
    academicTerm: (params.academicTerm ?? params.term)!,
    academicEvents: params.academicEvents,
    dayOrderOverrides: params.dayOrderOverrides,
    attendanceLogs: params.attendanceLogs,
    messSchedule: params.messSchedule,
    gymDays: params.gymDays,
    calendarEvents: params.calendarEvents,
    acceptedStudyBlocks: params.acceptedStudyBlocks ?? params.existingStudyBlocks,
    walkTimeMinutes: params.walkTimeMinutes,
    wakeTimeLocal: params.wakeTimeLocal,
    sleepTimeLocal: params.sleepTimeLocal,
    skippedTaskIds: params.skippedTaskIds,
    shuffleSeed: params.shuffleSeed,
    now: params.now,
    timeZone: params.timeZone,
  });
}
