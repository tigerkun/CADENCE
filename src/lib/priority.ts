import type { PriorityPresetId, Subtask, TaskEffort, TaskItem } from '../types/cadence';

export interface PriorityPresetMeta {
  id: PriorityPresetId;
  label: string;
  weightsLabel: string;
  urgencyMax: number;
  weightMax: number;
  effortMax: number;
  description: string;
}

export const PRIORITY_PRESET_META: Record<PriorityPresetId, PriorityPresetMeta> = {
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    weightsLabel: '50 / 30 / 20',
    urgencyMax: 50,
    weightMax: 30,
    effortMax: 20,
    description: 'Default mix of deadline urgency, grade weight, and effort.',
  },
  deadline_heavy: {
    id: 'deadline_heavy',
    label: 'Deadline-heavy',
    weightsLabel: '65 / 20 / 15',
    urgencyMax: 65,
    weightMax: 20,
    effortMax: 15,
    description: 'Pushes imminent due dates ahead of lower-urgency tasks.',
  },
  grade_heavy: {
    id: 'grade_heavy',
    label: 'Grade-heavy',
    weightsLabel: '35 / 50 / 15',
    urgencyMax: 35,
    weightMax: 50,
    effortMax: 15,
    description: 'Elevates high-weight exams, projects, and graded labs.',
  },
};

export interface PriorityBreakdown {
  total: number;
  urgencyPts: number;
  urgencyLabel: string;
  weightPts: number;
  weightLabel: string;
  effortPts: number;
  effortLabel: string;
  preset: PriorityPresetId;
  isOverdue: boolean;
  isStale: boolean; // L1: Overdue by >= 14 days moves to collapsed Stale list
  excluded: boolean; // L1: Completed and TURNED_IN excluded from ranking/scoring
  whyLine: string;
}

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * L1 + S6b Customization: Exact Priority Scoring Engine (0–100)
 * Balanced (default): Urgency 0–50, Weight 0–30, Effort 0–20.
 * Deadline-heavy: Urgency 0–65, Weight 0–20, Effort 0–15.
 * Grade-heavy: Urgency 0–35, Weight 0–50, Effort 0–15.
 * The Why line ALWAYS prints the exact component points that sum to `total`.
 */
export function computeTaskPriority(
  task: TaskItem,
  now: Date = new Date(),
  preset: PriorityPresetId = 'balanced'
): PriorityBreakdown {
  const excluded =
    task.completed ||
    task.archived === true ||
    task.classroomSubmissionState === 'TURNED_IN' ||
    task.classroomSubmissionState === 'RETURNED';

  let baseUrgencyPts = 10;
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
        baseUrgencyPts = 50;
        const overdueDays = Math.abs(diffDays);
        if (overdueDays >= 14) {
          isStale = true;
          urgencyLabel = `Stale (${Math.floor(overdueDays)}d overdue)`;
        } else {
          urgencyLabel = 'Overdue';
        }
      } else if (diffHours < 12) {
        baseUrgencyPts = 46;
        urgencyLabel = diffHours < 1 ? 'Due <1h' : `Due in ${Math.max(1, Math.floor(diffHours))}h`;
      } else if (diffHours < 48) {
        baseUrgencyPts = 36;
        urgencyLabel = `Due in ${Math.floor(diffHours)}h`;
      } else if (diffDays < 7) {
        baseUrgencyPts = 24;
        urgencyLabel = `Due in ${Math.floor(diffDays)}d`;
      } else if (diffDays < 14) {
        baseUrgencyPts = 12;
        urgencyLabel = `Due in ${Math.floor(diffDays)}d`;
      } else {
        baseUrgencyPts = 5;
        urgencyLabel = `Due in ${Math.floor(diffDays)}d`;
      }
    }
  }

  let urgencyPts: number;
  if (preset === 'deadline_heavy') {
    urgencyPts = Math.round((baseUrgencyPts * 65) / 50);
  } else if (preset === 'grade_heavy') {
    urgencyPts = Math.round((baseUrgencyPts * 35) / 50);
  } else {
    urgencyPts = baseUrgencyPts;
  }

  let weightPts: number;
  let weightLabel: string;
  if (typeof task.weightPct === 'number' && !Number.isNaN(task.weightPct)) {
    const clamped = Math.max(0, Math.min(100, task.weightPct));
    if (preset === 'deadline_heavy') {
      const baseWeight = Math.min(30, Math.round(clamped));
      weightPts = Math.round((baseWeight * 20) / 30);
    } else if (preset === 'grade_heavy') {
      weightPts = Math.min(50, Math.round(clamped));
    } else {
      weightPts = Math.min(30, Math.round(clamped));
    }
    weightLabel = `Weight ${Math.round(clamped)}%`;
  } else {
    weightPts = preset === 'deadline_heavy' ? 7 : preset === 'grade_heavy' ? 17 : 10;
    weightLabel = 'Default wt';
  }

  const effortMap: Record<TaskEffort, { pts: number; label: string }> =
    preset === 'balanced'
      ? {
          low: { pts: 6, label: 'Low effort' },
          medium: { pts: 13, label: 'Med effort' },
          high: { pts: 20, label: 'High effort' },
        }
      : {
          low: { pts: 5, label: 'Low effort' },
          medium: { pts: 10, label: 'Med effort' },
          high: { pts: 15, label: 'High effort' },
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
    preset,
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

export function partitionAndRankTasks(
  tasks: TaskItem[],
  now: Date = new Date(),
  preset: PriorityPresetId = 'balanced'
): PartitionedTasks {
  const activeRanked: Array<{ task: TaskItem; priority: PriorityBreakdown }> = [];
  const staleOverdue: Array<{ task: TaskItem; priority: PriorityBreakdown }> = [];
  const completed: Array<{ task: TaskItem; priority: PriorityBreakdown }> = [];

  for (const task of tasks) {
    const priority = computeTaskPriority(task, now, preset);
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
