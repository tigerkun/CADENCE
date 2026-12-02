import type { Subtask, TaskEffort, TaskItem } from '../types/cadence';

export interface PriorityBreakdown {
  total: number;
  urgencyPts: number;
  urgencyLabel: string;
  weightPts: number;
  weightLabel: string;
  effortPts: number;
  effortLabel: string;
  isOverdue: boolean;
  isStale: boolean; // L1: Overdue by >= 14 days moves to collapsed Stale list
  excluded: boolean; // L1: Completed and TURNED_IN excluded from ranking/scoring
  whyLine: string;
}

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * L1: Exact Priority Scoring Engine (0–100)
 * Inclusive-exclusive urgency boundaries:
 *   Overdue (x < 0)            -> 50 pts (if overdue >= 14d -> moved to Stale)
 *   0 <= x < 12h               -> 46 pts
 *   12h <= x < 48h             -> 36 pts
 *   48h <= x < 7d              -> 24 pts
 *   7d <= x < 14d              -> 12 pts
 *   x >= 14d                   -> 5 pts
 *   No due date                -> 10 pts
 * Weight (0–30): 0% is real (0 pts); only null/undefined defaults to 10 pts.
 * Effort (0–20): low=6, medium=13, high=20.
 */
export function computeTaskPriority(task: TaskItem, now: Date = new Date()): PriorityBreakdown {
  const excluded =
    task.completed ||
    task.archived === true ||
    task.classroomSubmissionState === 'TURNED_IN' ||
    task.classroomSubmissionState === 'RETURNED';

  let urgencyPts = 10;
  let urgencyLabel = 'No due date';
  let isOverdue = false;
  let isStale = false;

  if (task.dueAtUtc) {
    const dueMs = Date.parse(task.dueAtUtc);
    if (!Number.isNaN(dueMs)) {
      const diffMs = dueMs - now.getTime();
      const diffHours = diffMs / HOUR_MS;
      const diffDays = diffMs / DAY_MS;

      if (diffMs < 0) {
        isOverdue = true;
        urgencyPts = 50;
        const overdueDays = Math.abs(diffDays);
        if (overdueDays >= 14) {
          isStale = true;
          urgencyLabel = `Stale (${Math.floor(overdueDays)}d overdue)`;
        } else {
          urgencyLabel = 'Overdue';
        }
      } else if (diffHours < 12) {
        urgencyPts = 46;
        urgencyLabel = diffHours < 1 ? 'Due <1h' : `Due in ${Math.max(1, Math.floor(diffHours))}h`;
      } else if (diffHours < 48) {
        urgencyPts = 36;
        urgencyLabel = `Due in ${Math.floor(diffHours)}h`;
      } else if (diffDays < 7) {
        urgencyPts = 24;
        urgencyLabel = `Due in ${Math.floor(diffDays)}d`;
      } else if (diffDays < 14) {
        urgencyPts = 12;
        urgencyLabel = `Due in ${Math.floor(diffDays)}d`;
      } else {
        urgencyPts = 5;
        urgencyLabel = `Due in ${Math.floor(diffDays)}d`;
      }
    }
  }

  let weightPts: number;
  let weightLabel: string;
  if (typeof task.weightPct === 'number' && !Number.isNaN(task.weightPct)) {
    const clamped = Math.max(0, Math.min(100, task.weightPct));
    weightPts = Math.min(30, Math.round(clamped));
    weightLabel = `Weight ${Math.round(clamped)}%`;
  } else {
    weightPts = 10;
    weightLabel = 'Default wt';
  }

  const effortMap: Record<TaskEffort, { pts: number; label: string }> = {
    low: { pts: 6, label: 'Low effort' },
    medium: { pts: 13, label: 'Med effort' },
    high: { pts: 20, label: 'High effort' },
  };
  const { pts: effortPts, label: effortLabel } = effortMap[task.effort] ?? effortMap.medium;

  const total = excluded ? 0 : urgencyPts + weightPts + effortPts;
  const whyLine = excluded
    ? 'Completed / turned in'
    : `Why: ${urgencyLabel} (${urgencyPts}) + ${weightLabel} (${weightPts}) + ${effortLabel} (${effortPts})`;

  return {
    total,
    urgencyPts,
    urgencyLabel,
    weightPts,
    weightLabel,
    effortPts,
    effortLabel,
    isOverdue,
    isStale,
    excluded,
    whyLine,
  };
}

export interface PartitionedTasks {
  activeRanked: Array<{ task: TaskItem; priority: PriorityBreakdown }>;
  staleOverdue: Array<{ task: TaskItem; priority: PriorityBreakdown }>;
  completed: Array<{ task: TaskItem; priority: PriorityBreakdown }>;
}

export function partitionAndRankTasks(tasks: TaskItem[], now: Date = new Date()): PartitionedTasks {
  const activeRanked: Array<{ task: TaskItem; priority: PriorityBreakdown }> = [];
  const staleOverdue: Array<{ task: TaskItem; priority: PriorityBreakdown }> = [];
  const completed: Array<{ task: TaskItem; priority: PriorityBreakdown }> = [];

  for (const task of tasks) {
    const priority = computeTaskPriority(task, now);
    if (priority.excluded) {
      completed.push({ task, priority });
    } else if (priority.isStale) {
      staleOverdue.push({ task, priority });
    } else {
      activeRanked.push({ task, priority });
    }
  }

  activeRanked.sort((a, b) => {
    if (b.priority.total !== a.priority.total) return b.priority.total - a.priority.total;
    // Overdue outranks non-overdue on tie
    if (a.priority.isOverdue !== b.priority.isOverdue) return a.priority.isOverdue ? -1 : 1;
    const aDue = a.task.dueAtUtc ? Date.parse(a.task.dueAtUtc) : Number.POSITIVE_INFINITY;
    const bDue = b.task.dueAtUtc ? Date.parse(b.task.dueAtUtc) : Number.POSITIVE_INFINITY;
    return aDue - bDue;
  });

  staleOverdue.sort((a, b) => {
    const aDue = a.task.dueAtUtc ? Date.parse(a.task.dueAtUtc) : 0;
    const bDue = b.task.dueAtUtc ? Date.parse(b.task.dueAtUtc) : 0;
    return bDue - aDue;
  });

  return { activeRanked, staleOverdue, completed };
}

/**
 * L2: Subtask mini-deadlines must NEVER fall after the parent task's due date.
 */
export function clampSubtaskDeadlines(
  subtasks: Subtask[],
  parentDueAtUtc?: string | null
): Subtask[] {
  if (!parentDueAtUtc) return subtasks;
  const parentMs = Date.parse(parentDueAtUtc);
  if (Number.isNaN(parentMs)) return subtasks;

  return subtasks.map((st) => {
    if (!st.dueAtUtc) return st;
    const stMs = Date.parse(st.dueAtUtc);
    if (!Number.isNaN(stMs) && stMs > parentMs) {
      return { ...st, dueAtUtc: parentDueAtUtc };
    }
    return st;
  });
}
