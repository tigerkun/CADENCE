import { addDaysToLocalDate, dayOfWeekForLocalDate, isValidCalendarDate } from './dates';
import { SCHEMA_VERSION, type DailyHabit, type HabitCategory } from '../types/cadence';

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MAX_STORED_DATES = 400;

export interface StarterHabitTemplate {
  id: string;
  title: string;
  category: HabitCategory;
}

export const STARTER_HABIT_TEMPLATES: StarterHabitTemplate[] = [
  { id: 'habit_homework', title: 'Homework', category: 'academic' },
  { id: 'habit_gym', title: 'Gym', category: 'fitness' },
  { id: 'habit_classes', title: 'Attend All Classes', category: 'academic' },
  { id: 'habit_study', title: 'Study / Revision (30m)', category: 'academic' },
  { id: 'habit_hydration', title: 'Hydration (2.5L Water)', category: 'wellness' },
  { id: 'habit_sleep', title: 'Sleep 7h+', category: 'wellness' },
];

export const HABIT_CATEGORY_LABELS: Record<HabitCategory, string> = {
  academic: 'Academic',
  fitness: 'Fitness',
  wellness: 'Wellness',
  personal: 'Personal',
};

export function createDefaultHabits(ownerId: string, nowIso = new Date().toISOString()): DailyHabit[] {
  return STARTER_HABIT_TEMPLATES.map((tpl) => ({
    ownerId,
    id: tpl.id,
    title: tpl.title,
    category: tpl.category,
    completedDates: [],
    createdAtUtc: nowIso,
    updatedAtUtc: nowIso,
    isSample: false,
    schemaVersion: SCHEMA_VERSION,
  }));
}

export function normalizeCompletedDates(dates: string[]): string[] {
  const unique = new Set<string>();
  for (const d of dates) {
    if (typeof d === 'string' && isValidCalendarDate(d)) {
      unique.add(d);
    }
  }
  const sorted = Array.from(unique).sort();
  if (sorted.length > MAX_STORED_DATES) {
    return sorted.slice(sorted.length - MAX_STORED_DATES);
  }
  return sorted;
}

export function setHabitDateCompletion(
  habit: DailyHabit,
  dateLocal: string,
  completed: boolean,
  nowIso = new Date().toISOString()
): DailyHabit {
  if (!isValidCalendarDate(dateLocal)) return habit;
  const set = new Set(normalizeCompletedDates(habit.completedDates));
  if (completed) {
    set.add(dateLocal);
  } else {
    set.delete(dateLocal);
  }
  return {
    ...habit,
    completedDates: normalizeCompletedDates(Array.from(set)),
    updatedAtUtc: nowIso,
  };
}

export function toggleHabitDate(
  habit: DailyHabit,
  dateLocal: string,
  nowIso = new Date().toISOString()
): DailyHabit {
  if (!isValidCalendarDate(dateLocal)) return habit;
  const hasDate = habit.completedDates.includes(dateLocal);
  return setHabitDateCompletion(habit, dateLocal, !hasDate, nowIso);
}

export interface RecentHabitDay {
  dateLocal: string;
  dayShort: string;
  dayNum: number;
  isToday: boolean;
}

/**
 * Returns the last `count` local calendar days ending on `todayLocal` (oldest -> today).
 */
export function getRecentLocalDates(todayLocal: string, count = 7): RecentHabitDay[] {
  const safeCount = Math.max(1, Math.min(31, count));
  const days: RecentHabitDay[] = [];
  for (let offset = -(safeCount - 1); offset <= 0; offset++) {
    const dateLocal = addDaysToLocalDate(todayLocal, offset);
    const dow = dayOfWeekForLocalDate(dateLocal);
    const dayNum = Number(dateLocal.slice(8, 10));
    days.push({
      dateLocal,
      dayShort: DAY_SHORT[dow] ?? 'Day',
      dayNum,
      isToday: offset === 0,
    });
  }
  return days;
}

export interface HabitStreakStats {
  completedToday: boolean;
  currentStreak: number;
  bestStreak: number;
  last7Count: number;
  totalCompletions: number;
}

/**
 * Compute student-friendly progress streaks for a single habit.
 * Current streak counts consecutive days ending today, OR ending yesterday if today hasn't been checked off yet.
 */
export function computeHabitStreak(completedDates: string[], todayLocal: string): HabitStreakStats {
  const clean = normalizeCompletedDates(completedDates);
  const dateSet = new Set(clean);
  const completedToday = dateSet.has(todayLocal);

  // Current streak: start from today if completed today, otherwise yesterday (streak still alive today)
  let currentStreak = 0;
  let cursor = completedToday ? todayLocal : addDaysToLocalDate(todayLocal, -1);
  while (dateSet.has(cursor)) {
    currentStreak += 1;
    cursor = addDaysToLocalDate(cursor, -1);
  }

  // Best streak across entire history
  let bestStreak = 0;
  let running = 0;
  let prevDate: string | null = null;
  for (const d of clean) {
    if (prevDate && addDaysToLocalDate(prevDate, 1) === d) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > bestStreak) bestStreak = running;
    prevDate = d;
  }

  // Last 7 days count (ending on todayLocal)
  let last7Count = 0;
  for (let offset = -6; offset <= 0; offset++) {
    if (dateSet.has(addDaysToLocalDate(todayLocal, offset))) {
      last7Count += 1;
    }
  }

  return {
    completedToday,
    currentStreak,
    bestStreak,
    last7Count,
    totalCompletions: clean.length,
  };
}

export interface OverallHabitSummary {
  totalHabits: number;
  completedTodayCount: number;
  completionPctToday: number;
  allDoneStreak: number;
  bestSingleHabitStreak: number;
  activeDaysLast7: number;
}

/**
 * Compute aggregate daily completion & "All Habits Done" streak across all active habits.
 */
export function computeOverallHabitSummary(
  habits: DailyHabit[],
  todayLocal: string
): OverallHabitSummary {
  const totalHabits = habits.length;
  if (totalHabits === 0) {
    return {
      totalHabits: 0,
      completedTodayCount: 0,
      completionPctToday: 0,
      allDoneStreak: 0,
      bestSingleHabitStreak: 0,
      activeDaysLast7: 0,
    };
  }

  const habitSets = habits.map((h) => new Set(normalizeCompletedDates(h.completedDates)));
  const completedTodayCount = habitSets.filter((set) => set.has(todayLocal)).length;
  const completionPctToday = Math.round((completedTodayCount / totalHabits) * 100);

  const allCompletedOnDate = (dateLocal: string) => habitSets.every((set) => set.has(dateLocal));
  const anyCompletedOnDate = (dateLocal: string) => habitSets.some((set) => set.has(dateLocal));

  // All-done streak (alive if completed today or yesterday)
  let allDoneStreak = 0;
  let cursor = allCompletedOnDate(todayLocal) ? todayLocal : addDaysToLocalDate(todayLocal, -1);
  while (allCompletedOnDate(cursor)) {
    allDoneStreak += 1;
    cursor = addDaysToLocalDate(cursor, -1);
    if (allDoneStreak >= MAX_STORED_DATES) break;
  }

  let bestSingleHabitStreak = 0;
  for (const h of habits) {
    const s = computeHabitStreak(h.completedDates, todayLocal);
    if (s.currentStreak > bestSingleHabitStreak) {
      bestSingleHabitStreak = s.currentStreak;
    }
  }

  let activeDaysLast7 = 0;
  for (let offset = -6; offset <= 0; offset++) {
    if (anyCompletedOnDate(addDaysToLocalDate(todayLocal, offset))) {
      activeDaysLast7 += 1;
    }
  }

  return {
    totalHabits,
    completedTodayCount,
    completionPctToday,
    allDoneStreak,
    bestSingleHabitStreak,
    activeDaysLast7,
  };
}

export const DEFAULT_HABIT_NUDGE_TIME_LOCAL = '20:00'; // 8:00 PM

function parseClockMinutes(hhmm: string | undefined): number | null {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [hh, mm] = hhmm.split(':').map(Number);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

/**
 * Returns true if `timeLocal` ("HH:MM") falls inside [quietStart, quietEnd), handling overnight ranges (e.g. 23:00 -> 07:00).
 */
export function isWithinQuietHours(
  timeLocal: string,
  quietStart?: string,
  quietEnd?: string
): boolean {
  const nowMin = parseClockMinutes(timeLocal);
  const startMin = parseClockMinutes(quietStart);
  const endMin = parseClockMinutes(quietEnd);
  if (nowMin === null || startMin === null || endMin === null || startMin === endMin) {
    return false;
  }
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight quiet window (e.g., 23:00 to 07:00)
  return nowMin >= startMin || nowMin < endMin;
}

/**
 * Returns unchecked core student habits (Homework & Gym) for `dateLocal`.
 */
export function getUncheckedCoreHabitsForDate(
  habits: DailyHabit[],
  dateLocal: string
): DailyHabit[] {
  return habits.filter((h) => {
    const isCore =
      h.id === 'habit_homework' ||
      h.id === 'habit_gym' ||
      /\b(homework|gym|workout)\b/i.test(h.title);
    if (!isCore) return false;
    return !h.completedDates.includes(dateLocal);
  });
}

export interface EveningHabitNudgeResult {
  shouldNudge: boolean;
  pendingHabits: DailyHabit[];
  title: string;
  body: string;
}

/**
 * Determines whether the 8:00 PM daily habit nudge should trigger for unfinished Homework or Gym goals.
 */
export function evaluateEveningHabitNudge(params: {
  enabled: boolean;
  habits: DailyHabit[];
  dateLocal: string;
  nowTimeLocal: string; // "HH:MM" in user's local timezone
  nudgeTimeLocal?: string; // default "20:00"
  quietHoursStart?: string;
  quietHoursEnd?: string;
  dismissedDateLocal?: string | null;
}): EveningHabitNudgeResult {
  const pendingHabits = getUncheckedCoreHabitsForDate(params.habits, params.dateLocal);
  const names = pendingHabits.map((h) => h.title);
  const formattedList =
    names.length === 0
      ? ''
      : names.length === 1
      ? names[0]
      : names.length === 2
      ? `${names[0]} or ${names[1]}`
      : `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}`;

  const title = '8:00 PM Habit Check-In';
  const body =
    pendingHabits.length > 0
      ? `Quick nudge: you haven't checked off ${formattedList} yet today.`
      : 'All daily Homework and Gym goals are checked off for today.';

  if (!params.enabled || pendingHabits.length === 0) {
    return { shouldNudge: false, pendingHabits, title, body };
  }
  if (params.dismissedDateLocal === params.dateLocal) {
    return { shouldNudge: false, pendingHabits, title, body };
  }

  const nowMin = parseClockMinutes(params.nowTimeLocal);
  const targetMin =
    parseClockMinutes(params.nudgeTimeLocal) ??
    parseClockMinutes(DEFAULT_HABIT_NUDGE_TIME_LOCAL)!;
  if (nowMin === null || nowMin < targetMin) {
    return { shouldNudge: false, pendingHabits, title, body };
  }

  if (isWithinQuietHours(params.nowTimeLocal, params.quietHoursStart, params.quietHoursEnd)) {
    return { shouldNudge: false, pendingHabits, title, body };
  }

  return { shouldNudge: true, pendingHabits, title, body };
}

export const STREAK_MILESTONES: number[] = [3, 7, 14, 30, 60, 100, 365];

export function milestonesAchieved(streak: number): number[] {
  return STREAK_MILESTONES.filter((m) => m <= streak);
}

export function nextMilestone(streak: number): number | null {
  const next = STREAK_MILESTONES.find((m) => m > streak);
  return next ?? null;
}

export interface WeeklyHabitCell {
  dateLocal: string;
  dayShort: string;
  dayNum: number;
  isToday: boolean;
  status: 'filled' | 'half' | 'freeze' | 'empty';
  completedCount: number;
  total: number;
}

/**
 * 7 day cells ending on todayLocal (oldest -> today).
 * status: filled = all habits done, half = partial, freeze = freeze used,
 * empty = missed.
 */
export function computeWeeklyHabitCells(
  habits: DailyHabit[],
  todayLocal: string,
  freezeDates: string[] = []
): WeeklyHabitCell[] {
  const days = getRecentLocalDates(todayLocal, 7);
  const freezeSet = new Set(freezeDates);
  const total = habits.length;
  const habitSets = habits.map((h) => new Set(normalizeCompletedDates(h.completedDates)));
  return days.map((day) => {
    if (freezeSet.has(day.dateLocal)) {
      return { ...day, status: 'freeze' as const, completedCount: 0, total };
    }
    const completed = habitSets.filter((set) => set.has(day.dateLocal)).length;
    const status =
      total === 0
        ? ('empty' as const)
        : completed === total
        ? ('filled' as const)
        : completed === 0
        ? ('empty' as const)
        : ('half' as const);
    return { ...day, status, completedCount: completed, total };
  });
}

export interface HabitHeatmapCell {
  dateLocal: string;
  level: 0 | 1 | 2 | 3;
}

/**
 * GitHub-style consistency heatmap: `weeks` columns × 7 day rows ending on
 * todayLocal (oldest -> today, row-major). Level = fraction of habits
 * completed that day: 0 = none, 1 = <50%, 2 = >=50%, 3 = all done.
 */
export function computeHabitHeatmap(
  habits: DailyHabit[],
  todayLocal: string,
  weeks = 8
): HabitHeatmapCell[] {
  const safeWeeks = Math.max(1, Math.min(26, Math.floor(weeks)));
  const totalDays = safeWeeks * 7;
  const total = habits.length;
  const habitSets = habits.map((h) => new Set(normalizeCompletedDates(h.completedDates)));
  const cells: HabitHeatmapCell[] = [];
  for (let offset = -(totalDays - 1); offset <= 0; offset++) {
    const dateLocal = addDaysToLocalDate(todayLocal, offset);
    if (total === 0) {
      cells.push({ dateLocal, level: 0 });
      continue;
    }
    const done = habitSets.filter((set) => set.has(dateLocal)).length;
    const frac = done / total;
    const level: 0 | 1 | 2 | 3 = frac === 0 ? 0 : frac >= 1 ? 3 : frac >= 0.5 ? 2 : 1;
    cells.push({ dateLocal, level });
  }
  return cells;
}

export type StreakState = 'active' | 'at_risk' | 'broken' | 'milestone';

export function getStreakState(stats: OverallHabitSummary, todayLocal: string): StreakState {
  const todayAllDone = stats.totalHabits > 0 && stats.completedTodayCount === stats.totalHabits;
  const streakAlive = stats.allDoneStreak >= 1;
  const isMilestone = streakAlive && STREAK_MILESTONES.includes(stats.allDoneStreak);
  if (isMilestone) return 'milestone';
  if (todayAllDone) return 'active';
  if (streakAlive) return 'at_risk';
  return 'broken';
}

export interface ApplyFreezeDecision {
  shouldApply: boolean;
  freezeDate: string | null;
  reason: 'already_complete' | 'already_frozen' | 'no_freeze_available' | 'streak_already_broken' | 'streak_saved';
}

/**
 * Pure decision: should a streak freeze be consumed for todayLocal?
 * 1 freeze per rolling 7 days. Only when yesterday was all-done and today
 * is not (at-risk) and a freeze is available.
 */
export function applyFreezeIfNeeded(params: {
  stats: OverallHabitSummary;
  todayLocal: string;
  freezeDates: string[];
}): ApplyFreezeDecision {
  const { stats, todayLocal, freezeDates } = params;
  const todayAllDone = stats.totalHabits > 0 && stats.completedTodayCount === stats.totalHabits;
  if (todayAllDone) {
    return { shouldApply: false, freezeDate: null, reason: 'already_complete' };
  }
  const freezeSet = new Set(freezeDates);
  if (freezeSet.has(todayLocal)) {
    return { shouldApply: false, freezeDate: null, reason: 'already_frozen' };
  }
  const windowStart = addDaysToLocalDate(todayLocal, -6);
  const recentFreezes = freezeDates.filter((d) => d >= windowStart && d <= todayLocal).length;
  if (recentFreezes >= 1) {
    return { shouldApply: false, freezeDate: null, reason: 'no_freeze_available' };
  }
  const yesterdayDone = stats.allDoneStreak >= 1 && !todayAllDone;
  if (yesterdayDone) {
    return { shouldApply: true, freezeDate: todayLocal, reason: 'streak_saved' };
  }
  return { shouldApply: false, freezeDate: null, reason: 'streak_already_broken' };
}
