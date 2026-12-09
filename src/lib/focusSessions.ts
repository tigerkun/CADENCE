import { addDaysToLocalDate } from './dates';
import type {
  Course,
  FocusSession,
  FocusSessionMode,
  TaskEffort,
  TaskItem,
} from '../types/cadence';

export interface FocusPresetConfig {
  mode: FocusSessionMode;
  label: string;
  focusMinutes: number;
  breakMinutes: number;
}

export const FOCUS_PRESETS: FocusPresetConfig[] = [
  { mode: 'pomodoro_25_5', label: 'Pomodoro 25/5', focusMinutes: 25, breakMinutes: 5 },
  { mode: 'deep_50_10', label: 'Deep 50/10', focusMinutes: 50, breakMinutes: 10 },
  { mode: 'custom', label: 'Custom', focusMinutes: 35, breakMinutes: 5 },
];

export const EFFORT_ESTIMATE_MINUTES: Record<TaskEffort, number> = {
  low: 45,
  medium: 90,
  high: 120,
};

/**
 * End-timestamp driven remaining seconds (survives iOS backgrounding/tab sleep accurately).
 */
export function computeFocusRemainingSeconds(endsAt: string | number, nowMs = Date.now()): number {
  const endMs = typeof endsAt === 'number' ? endsAt : Date.parse(endsAt);
  if (!Number.isFinite(endMs)) return 0;
  return Math.max(0, Math.ceil((endMs - nowMs) / 1000));
}

export function computeElapsedFocusMinutes(
  startedAt: string | number,
  endedAt: string | number,
  fallbackMinutes = 1
): number {
  const startMs = typeof startedAt === 'number' ? startedAt : Date.parse(startedAt);
  const endMs = typeof endedAt === 'number' ? endedAt : Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return Math.max(1, Math.round(fallbackMinutes));
  }
  return Math.max(1, Math.round((endMs - startMs) / 60_000));
}

export interface TaskEstimateVsActual {
  taskId: string;
  title: string;
  effort: TaskEffort;
  estimatedMinutes: number;
  actualMinutes: number;
  sessionCount: number;
  deltaMinutes: number;
}

export function computeEstimateVsActual(
  tasks: TaskItem[],
  focusSessions: FocusSession[]
): TaskEstimateVsActual[] {
  const byTask = new Map<string, { minutes: number; count: number }>();
  for (const s of focusSessions) {
    if (!s.taskId) continue;
    const prev = byTask.get(s.taskId) ?? { minutes: 0, count: 0 };
    byTask.set(s.taskId, {
      minutes: prev.minutes + s.actualMinutes,
      count: prev.count + 1,
    });
  }

  const rows: TaskEstimateVsActual[] = [];
  for (const [taskId, stats] of byTask.entries()) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) continue;
    const est = EFFORT_ESTIMATE_MINUTES[task.effort];
    rows.push({
      taskId: task.id,
      title: task.title,
      effort: task.effort,
      estimatedMinutes: est,
      actualMinutes: stats.minutes,
      sessionCount: stats.count,
      deltaMinutes: stats.minutes - est,
    });
  }

  return rows.sort((a, b) => b.actualMinutes - a.actualMinutes);
}

export function computeTaskEstimateVsActual(
  task: TaskItem,
  focusSessions: FocusSession[]
): TaskEstimateVsActual {
  const matching = focusSessions.filter((s) => s.taskId === task.id);
  const actualMinutes = matching.reduce((acc, s) => acc + s.actualMinutes, 0);
  const est = EFFORT_ESTIMATE_MINUTES[task.effort];
  return {
    taskId: task.id,
    title: task.title,
    effort: task.effort,
    estimatedMinutes: est,
    actualMinutes,
    sessionCount: matching.length,
    deltaMinutes: actualMinutes - est,
  };
}

export interface CourseWeeklyStudyRow {
  courseId: string;
  code: string;
  name: string;
  label: string;
  color: string;
  colorHex: string;
  totalMinutes: number;
  sessionCount: number;
  sharePct: number;
}

export type CourseWeeklyStudyBar = CourseWeeklyStudyRow;

export function computeWeeklyStudyByCourse(
  focusSessions: FocusSession[],
  courses: Course[],
  todayLocal: string,
  days = 7
): {
  weekStartLocal: string;
  weekEndLocal: string;
  totalMinutes: number;
  sessionCount: number;
  maxCourseMinutes: number;
  byCourse: CourseWeeklyStudyRow[];
  bars: CourseWeeklyStudyRow[];
} {
  const safeDays = Math.max(1, Math.min(31, Math.round(days)));
  const weekStartLocal = addDaysToLocalDate(todayLocal, -(safeDays - 1));
  const weekEndLocal = todayLocal;
  const inWindow = focusSessions.filter(
    (s) => s.dateLocal >= weekStartLocal && s.dateLocal <= weekEndLocal
  );

  const map = new Map<string, { minutes: number; count: number }>();
  let totalMinutes = 0;

  for (const s of inWindow) {
    const key = s.courseId || 'general';
    const prev = map.get(key) ?? { minutes: 0, count: 0 };
    map.set(key, { minutes: prev.minutes + s.actualMinutes, count: prev.count + 1 });
    totalMinutes += s.actualMinutes;
  }

  const byCourse: CourseWeeklyStudyRow[] = Array.from(map.entries())
    .map(([courseId, stats]) => {
      const course = courses.find((c) => c.id === courseId);
      const color = course?.color || '#0F766E';
      return {
        courseId,
        code: course ? course.code : 'GEN',
        name: course ? course.name : 'General',
        label: course ? course.code : 'General',
        color,
        colorHex: color,
        totalMinutes: stats.minutes,
        sessionCount: stats.count,
        sharePct: totalMinutes > 0 ? Math.round((stats.minutes / totalMinutes) * 100) : 0,
      };
    })
    .sort((a, b) => b.totalMinutes - a.totalMinutes);

  const maxCourseMinutes = Math.max(1, ...byCourse.map((r) => r.totalMinutes));

  return {
    weekStartLocal,
    weekEndLocal,
    totalMinutes,
    sessionCount: inWindow.length,
    maxCourseMinutes,
    byCourse,
    bars: byCourse,
  };
}

export interface EffortCalibrationSuggestion {
  taskId: string;
  taskTitle: string;
  currentEffort: TaskEffort;
  suggestedEffort: TaskEffort;
  sessionCount: number;
  avgSessionMinutes: number;
  totalActualMinutes: number;
  estimatedMinutes: number;
  reason: string;
  message: string;
}

export type EffortAdjustmentSuggestion = EffortCalibrationSuggestion;

/**
 * Suggests an effort estimate adjustment ONLY after >= 3 logged sessions on a task
 * show a consistent gap against its effort estimate.
 */
export function computeEffortSuggestions(
  tasks: TaskItem[],
  focusSessions: FocusSession[]
): EffortCalibrationSuggestion[] {
  const sessionsByTask = new Map<string, FocusSession[]>();
  for (const s of focusSessions) {
    if (!s.taskId) continue;
    const list = sessionsByTask.get(s.taskId) ?? [];
    list.push(s);
    sessionsByTask.set(s.taskId, list);
  }

  const suggestions: EffortCalibrationSuggestion[] = [];

  for (const [taskId, list] of sessionsByTask.entries()) {
    if (list.length < 3) continue; // Strict minimum 3 sessions rule
    const task = tasks.find((t) => t.id === taskId);
    if (!task) continue;

    const totalActual = list.reduce((acc, s) => acc + s.actualMinutes, 0);
    const avgMin = Math.round(totalActual / list.length);
    const est = EFFORT_ESTIMATE_MINUTES[task.effort];

    // Check consistent overrun (>= 130% of estimate AND all recent sessions >= 20 min)
    const consistentOverrun =
      totalActual >= Math.round(est * 1.3) &&
      list.every((s) => s.actualMinutes >= 20);

    // Check consistent underrun (<= 55% of estimate across >= 3 sessions AND every session <= 20 min)
    const consistentUnderrun =
      totalActual <= Math.round(est * 0.55) &&
      list.every((s) => s.actualMinutes <= 20);

    if (consistentOverrun && task.effort !== 'high') {
      const nextEffort: TaskEffort = task.effort === 'low' ? 'medium' : 'high';
      const reason = `${list.length} sessions totaled ${totalActual}m vs ${est}m estimate — consider bumping effort to ${nextEffort}.`;
      suggestions.push({
        taskId: task.id,
        taskTitle: task.title,
        currentEffort: task.effort,
        suggestedEffort: nextEffort,
        sessionCount: list.length,
        avgSessionMinutes: avgMin,
        totalActualMinutes: totalActual,
        estimatedMinutes: est,
        reason,
        message: reason,
      });
    } else if (consistentUnderrun && task.effort !== 'low') {
      const nextEffort: TaskEffort = task.effort === 'high' ? 'medium' : 'low';
      const reason = `${list.length} sessions totaled ${totalActual}m vs ${est}m estimate — consider lowering effort to ${nextEffort}.`;
      suggestions.push({
        taskId: task.id,
        taskTitle: task.title,
        currentEffort: task.effort,
        suggestedEffort: nextEffort,
        sessionCount: list.length,
        avgSessionMinutes: avgMin,
        totalActualMinutes: totalActual,
        estimatedMinutes: est,
        reason,
        message: reason,
      });
    }
  }

  return suggestions;
}
