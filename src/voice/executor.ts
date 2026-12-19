import { ACTION_REGISTRY, type createActionDispatcher } from '../actions/registry';
import { QUERY_REGISTRY, type QueryName } from '../actions/queries';
import type { ActionName, CadenceStateSnapshot } from '../actions/types';
import { dayOfWeekForLocalDate, getLocalDateParts, localWallClockToUtcIso, timeLocalToMinutes } from '../lib/dates';
import { computeSplitShares, rupeesToPaise, SELF_PERSON_ID } from '../lib/billSplits';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type CourseGradeRecord,
  type ExamPrepPlan,
  type FocusSession,
  type FocusSessionMode,
  type LectureRecap,
  type PaymentItem,
  type PersonalReminder,
  type PersonalReminderRecurrence,
  type SplitExpense,
  type SplitMode,
  type SplitPerson,
  type SplitSettlement,
  type StudyBlock,
  type TaskEffort,
  type TaskItem,
  type TopicConfidence,
  type WhiteboardNote,
} from '../types/cadence';

export type ActionDispatcherInstance = ReturnType<typeof createActionDispatcher>;
import { formatQueryResultAsAnswerCard, type VoiceAnswerCard } from './answerCards';
import { resolveVoiceTool, type VoiceActionPolicy } from './declarations';
import {
  resolveCourseReference,
  resolveHabitReference,
  resolveTaskReference,
  resolveVoiceDateString,
  resolveVoiceDueDateTimeToUtc,
} from './entityResolver';

export const MAX_VOICE_CALLS_PER_UTTERANCE = 5;
export const BULK_CONFIRM_THRESHOLD = 3;
export const LOW_CONFIDENCE_THRESHOLD = 0.72;

export interface VoiceToolCall {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  confidence?: number;
}

export interface VoiceCommandPlan {
  transcript: string;
  calls: VoiceToolCall[];
  overallConfidence?: number;
  assistantNote?: string;
}

export interface VoiceChoiceChipOption {
  id: string;
  label: string;
  sublabel?: string;
}

export interface VoiceDisambiguationPrompt {
  callIndex: number;
  callId: string;
  toolName: string;
  field: string;
  query: string;
  prompt: string;
  options: VoiceChoiceChipOption[];
}

export interface VoiceOverwriteDiff {
  field: string;
  label: string;
  oldValue: string;
  newValue: string;
}

export const OVERWRITE_GUARDED_VOICE_ACTIONS: readonly ActionName[] = [
  'payment.save',
  'workoutLog.save',
  'academicEvent.save',
  'dailyMetric.save',
  'task.save',
  'course.updateContact',
  'courseGrade.save',
] as const;

export interface VoicePendingActionPreview {
  callIndex: number;
  callId: string;
  toolName: string;
  actionName: ActionName;
  policy: VoiceActionPolicy;
  summary: string;
  preparedInput: Record<string, unknown>;
  editableArgs: Record<string, unknown>;
  confidence: number;
  affectedItemCount: number;
  overwriteDiffs?: VoiceOverwriteDiff[];
  confirmationKind?: 'destructive' | 'bulk' | 'overwrite';
}

export interface VoiceExecutedStep {
  callIndex: number;
  callId: string;
  toolName: string;
  kind: 'action' | 'query';
  actionName?: ActionName;
  queryName?: QueryName;
  summary: string;
  undoEntryId?: string;
}

export interface VoiceFailedStep {
  callIndex: number;
  callId: string;
  toolName: string;
  error: string;
}

export type VoiceExecutionResult =
  | {
      status: 'answered';
      transcript: string;
      answerCards: VoiceAnswerCard[];
      completedSteps: VoiceExecutedStep[];
      undoEntryIds: string[];
    }
  | {
      status: 'executed';
      transcript: string;
      summary: string;
      toastMessage: string;
      completedSteps: VoiceExecutedStep[];
      answerCards: VoiceAnswerCard[];
      undoEntryIds: string[];
    }
  | {
      status: 'needs_disambiguation';
      transcript: string;
      disambiguation: VoiceDisambiguationPrompt;
      plan: VoiceCommandPlan;
    }
  | {
      status: 'needs_confirmation';
      transcript: string;
      reason: string;
      pendingActions: VoicePendingActionPreview[];
      plan: VoiceCommandPlan;
    }
  | {
      status: 'needs_review';
      transcript: string;
      reason: string;
      confidence: number;
      pendingActions: VoicePendingActionPreview[];
      plan: VoiceCommandPlan;
    }
  | {
      status: 'partial';
      transcript: string;
      summary: string;
      completedSteps: VoiceExecutedStep[];
      failedStep: VoiceFailedStep;
      skippedSteps: Array<{ callIndex: number; callId: string; toolName: string }>;
      answerCards: VoiceAnswerCard[];
      undoEntryIds: string[];
      rollbackErrors?: string[];
    }
  | {
      status: 'rejected';
      transcript: string;
      error: string;
      failedStep?: VoiceFailedStep;
      rollbackErrors?: string[];
    };

export interface VoiceExecuteOptions {
  confirmedByUser?: boolean;
  overrideSelections?: Record<string, string>;
  now?: Date;
}

type PreparedCall =
  | {
      kind: 'query';
      callIndex: number;
      callId: string;
      toolName: string;
      queryName: QueryName;
      args: Record<string, unknown>;
      confidence: number;
    }
  | {
      kind: 'action';
      callIndex: number;
      callId: string;
      toolName: string;
      actionName: ActionName;
      policy: VoiceActionPolicy;
      preparedInput: Record<string, unknown>;
      editableArgs: Record<string, unknown>;
      summary: string;
      confidence: number;
      affectedItemCount: number;
      overwriteDiffs: VoiceOverwriteDiff[];
    };

type PrepareSingleResult =
  | { ok: true; prepared: PreparedCall }
  | { ok: false; kind: 'disambiguation'; disambiguation: VoiceDisambiguationPrompt }
  | { ok: false; kind: 'error'; error: string };

const ALLOWED_PAYMENT_CATEGORIES: ReadonlySet<string> = new Set([
  'food',
  'mess',
  'transport',
  'books',
  'rent',
  'subscriptions',
  'other',
]);

function overrideKey(callIndex: number, field: string): string {
  return `${callIndex}:${field}`;
}

function resolveCourseArg(
  rawValue: unknown,
  callIndex: number,
  callId: string,
  toolName: string,
  field: string,
  state: CadenceStateSnapshot,
  overrides: Record<string, string>
):
  | { ok: true; courseId: string }
  | { ok: false; kind: 'disambiguation'; disambiguation: VoiceDisambiguationPrompt }
  | { ok: false; kind: 'error'; error: string } {
  const override = overrides[overrideKey(callIndex, field)];
  const candidateQuery = typeof override === 'string' && override.trim() ? override : String(rawValue ?? '').trim();
  if (!candidateQuery) {
    return { ok: false, kind: 'error', error: `Missing course reference for ${toolName}.` };
  }
  const res = resolveCourseReference(candidateQuery, state.courses);
  if (res.status === 'resolved') {
    return { ok: true, courseId: res.item.id };
  }
  if (res.status === 'ambiguous') {
    return {
      ok: false,
      kind: 'disambiguation',
      disambiguation: {
        callIndex,
        callId,
        toolName,
        field,
        query: candidateQuery,
        prompt: `Multiple courses match "${candidateQuery}". Which one did you mean?`,
        options: res.candidates.map((c) => ({
          id: c.id,
          label: `${c.code} · ${c.name}`,
          sublabel: c.professor || c.location || undefined,
        })),
      },
    };
  }
  return {
    ok: false,
    kind: 'error',
    error: `Unknown course "${candidateQuery}". None of your enrolled courses matched.`,
  };
}

function resolveTaskArg(
  rawValue: unknown,
  callIndex: number,
  callId: string,
  toolName: string,
  field: string,
  state: CadenceStateSnapshot,
  overrides: Record<string, string>
):
  | { ok: true; task: TaskItem }
  | { ok: false; kind: 'disambiguation'; disambiguation: VoiceDisambiguationPrompt }
  | { ok: false; kind: 'error'; error: string } {
  const override = overrides[overrideKey(callIndex, field)];
  const candidateQuery = typeof override === 'string' && override.trim() ? override : String(rawValue ?? '').trim();
  if (!candidateQuery) {
    return { ok: false, kind: 'error', error: `Missing task reference for ${toolName}.` };
  }
  const res = resolveTaskReference(candidateQuery, state.tasks, state.courses);
  if (res.status === 'resolved') {
    return { ok: true, task: res.item };
  }
  if (res.status === 'ambiguous') {
    return {
      ok: false,
      kind: 'disambiguation',
      disambiguation: {
        callIndex,
        callId,
        toolName,
        field,
        query: candidateQuery,
        prompt: `Multiple tasks match "${candidateQuery}". Pick the task:`,
        options: res.candidates.map((t) => ({
          id: t.id,
          label: t.title,
          sublabel: [t.subjectLabel, t.completed ? 'Completed' : 'Pending'].filter(Boolean).join(' · ') || undefined,
        })),
      },
    };
  }
  return {
    ok: false,
    kind: 'error',
    error: `Unknown task "${candidateQuery}". No matching task exists.`,
  };
}

function resolveHabitArg(
  rawValue: unknown,
  callIndex: number,
  callId: string,
  toolName: string,
  field: string,
  state: CadenceStateSnapshot,
  overrides: Record<string, string>
):
  | { ok: true; habitId: string }
  | { ok: false; kind: 'disambiguation'; disambiguation: VoiceDisambiguationPrompt }
  | { ok: false; kind: 'error'; error: string } {
  const override = overrides[overrideKey(callIndex, field)];
  const candidateQuery = typeof override === 'string' && override.trim() ? override : String(rawValue ?? '').trim();
  if (!candidateQuery) {
    return { ok: false, kind: 'error', error: `Missing habit reference for ${toolName}.` };
  }
  const res = resolveHabitReference(candidateQuery, state.habits);
  if (res.status === 'resolved') {
    return { ok: true, habitId: res.item.id };
  }
  if (res.status === 'ambiguous') {
    return {
      ok: false,
      kind: 'disambiguation',
      disambiguation: {
        callIndex,
        callId,
        toolName,
        field,
        query: candidateQuery,
        prompt: `Multiple habits match "${candidateQuery}". Pick one:`,
        options: res.candidates.map((h) => ({ id: h.id, label: h.title })),
      },
    };
  }
  return {
    ok: false,
    kind: 'error',
    error: `Unknown habit "${candidateQuery}".`,
  };
}

function prepareCall(
  call: VoiceToolCall,
  callIndex: number,
  state: CadenceStateSnapshot,
  overrides: Record<string, string>,
  now: Date
): PrepareSingleResult {
  const resolved = resolveVoiceTool(call.toolName);
  if (!resolved) {
    return { ok: false, kind: 'error', error: `Unknown command "${call.toolName}".` };
  }

  const tz = state.profile.timeZone || 'Asia/Kolkata';
  const todayLocal = getLocalDateParts(now, tz).dateLocal;
  const confidence = typeof call.confidence === 'number' ? call.confidence : 0.9;
  const rawArgs: Record<string, unknown> =
    call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? { ...call.args } : {};

  // -------- Read-only query preparation --------
  if (resolved.kind === 'query') {
    const args: Record<string, unknown> = { ...rawArgs };

    // Resolve optional courseId / courseQuery
    const courseRaw = args.courseId ?? args.courseQuery;
    if (typeof courseRaw === 'string' && courseRaw.trim()) {
      const cRes = resolveCourseArg(courseRaw, callIndex, call.id, call.toolName, 'courseId', state, overrides);
      if (!cRes.ok) return cRes;
      args.courseId = cRes.courseId;
      delete args.courseQuery;
    }

    // Resolve optional relative dates
    for (const dateField of ['dateLocal', 'startDateLocal'] as const) {
      if (typeof args[dateField] === 'string' && String(args[dateField]).trim()) {
        const d = resolveVoiceDateString(String(args[dateField]), tz, now);
        if (!d) {
          return { ok: false, kind: 'error', error: `Invalid date "${String(args[dateField])}" for ${call.toolName}.` };
        }
        args[dateField] = d;
      }
    }

    if (resolved.queryName === 'queryLocalSearch' && (!args.queryText || typeof args.queryText !== 'string')) {
      return { ok: false, kind: 'error', error: 'queryLocalSearch requires a non-empty queryText.' };
    }

    return {
      ok: true,
      prepared: {
        kind: 'query',
        callIndex,
        callId: call.id,
        toolName: call.toolName,
        queryName: resolved.queryName,
        args,
        confidence,
      },
    };
  }

  // -------- Mutation action preparation --------
  if (resolved.policy === 'blocked') {
    return {
      ok: false,
      kind: 'error',
      error: `Action "${resolved.actionName}" is blocked for voice commands for safety.`,
    };
  }

  const actionName = resolved.actionName;
  const spec = ACTION_REGISTRY[actionName];
  let preparedInput: Record<string, unknown> = { ...rawArgs };
  let affectedItemCount = 1;

  // Resolve common date fields deterministically in code
  for (const dateField of ['dateLocal', 'startDate', 'endDate', 'nextDueDateLocal', 'untilDateLocal'] as const) {
    if (typeof preparedInput[dateField] === 'string' && String(preparedInput[dateField]).trim()) {
      const resolvedDate = resolveVoiceDateString(String(preparedInput[dateField]), tz, now);
      if (!resolvedDate) {
        return {
          ok: false,
          kind: 'error',
          error: `Could not resolve date "${String(preparedInput[dateField])}" for ${actionName}.`,
        };
      }
      preparedInput[dateField] = resolvedDate;
    }
  }

  // Action-specific normalization & entity resolution
  if (actionName === 'attendance.setStatus') {
    const cRes = resolveCourseArg(
      preparedInput.courseId ?? preparedInput.courseQuery,
      callIndex,
      call.id,
      call.toolName,
      'courseId',
      state,
      overrides
    );
    if (!cRes.ok) return cRes;
    preparedInput.courseId = cRes.courseId;
    if (!preparedInput.dateLocal) preparedInput.dateLocal = todayLocal;

    // Normalize common spoken status synonyms -> registry enum
    if (typeof preparedInput.status === 'string') {
      const sLower = preparedInput.status.trim().toLowerCase();
      if (sLower === 'present' || sLower === 'attended') preparedInput.status = 'attended';
      else if (sLower === 'absent' || sLower === 'missed' || sLower === 'bunked' || sLower === 'skipped') {
        preparedInput.status = 'missed';
      } else if (sLower === 'cancelled' || sLower === 'canceled') {
        preparedInput.status = 'cancelled';
      }
    }

    // Auto-resolve blockId for that course on dateLocal if omitted by voice
    if (!preparedInput.blockId || typeof preparedInput.blockId !== 'string' || !preparedInput.blockId.trim()) {
      const course = state.courses.find((c) => c.id === cRes.courseId);
      const targetDow = dayOfWeekForLocalDate(String(preparedInput.dateLocal));
      const blocks = course ? Object.values(course.scheduleBlocksById ?? {}) : [];
      const dayMatch = blocks.find((b) => b.dayOfWeek === targetDow);
      preparedInput.blockId = dayMatch?.blockId ?? blocks[0]?.blockId ?? 'blk_1';
    }
  } else if (actionName === 'task.delete' || actionName === 'task.markOpened') {
    const tRes = resolveTaskArg(
      preparedInput.taskId ?? preparedInput.id ?? preparedInput.taskQuery,
      callIndex,
      call.id,
      call.toolName,
      'taskId',
      state,
      overrides
    );
    if (!tRes.ok) return tRes;
    preparedInput = { taskId: tRes.task.id };
  } else if (actionName === 'task.save') {
    // Support either full `{ task: TaskItem }` OR flat voice ergonomics `{ title, courseId, dueDateLocal, dueTimeLocal, completed, taskQuery }`
    if (preparedInput.task && typeof preparedInput.task === 'object' && !Array.isArray(preparedInput.task)) {
      const tObj = { ...(preparedInput.task as Record<string, unknown>) };
      if (typeof tObj.courseId === 'string' && tObj.courseId.trim()) {
        const cRes = resolveCourseArg(tObj.courseId, callIndex, call.id, call.toolName, 'courseId', state, overrides);
        if (!cRes.ok) return cRes;
        tObj.courseId = cRes.courseId;
      }
      preparedInput = { task: tObj };
    } else {
      const existingQuery =
        typeof preparedInput.taskQuery === 'string' && preparedInput.taskQuery.trim()
          ? preparedInput.taskQuery
          : typeof preparedInput.id === 'string' && preparedInput.id.trim()
            ? preparedInput.id
            : null;

      let baseTask: TaskItem | null = null;
      if (existingQuery) {
        const tRes = resolveTaskArg(existingQuery, callIndex, call.id, call.toolName, 'taskQuery', state, overrides);
        if (!tRes.ok) return tRes;
        baseTask = tRes.task;
      }

      let resolvedCourseId: string | undefined = baseTask?.courseId;
      let subjectLabel: string | undefined = baseTask?.subjectLabel;
      const rawCourse = preparedInput.courseId ?? preparedInput.courseQuery;
      if (typeof rawCourse === 'string' && rawCourse.trim()) {
        const cRes = resolveCourseArg(rawCourse, callIndex, call.id, call.toolName, 'courseId', state, overrides);
        if (!cRes.ok) return cRes;
        resolvedCourseId = cRes.courseId;
        const foundCourse = state.courses.find((c) => c.id === cRes.courseId);
        if (foundCourse) subjectLabel = foundCourse.code;
      }

      const dueRes = resolveVoiceDueDateTimeToUtc({
        dueAtUtc: typeof preparedInput.dueAtUtc === 'string' ? preparedInput.dueAtUtc : undefined,
        dueDateLocal: typeof preparedInput.dueDateLocal === 'string' ? preparedInput.dueDateLocal : undefined,
        dueTimeLocal: typeof preparedInput.dueTimeLocal === 'string' ? preparedInput.dueTimeLocal : undefined,
        timeZone: tz,
        now,
      });
      if (dueRes.error) {
        return { ok: false, kind: 'error', error: dueRes.error };
      }

      const title =
        typeof preparedInput.title === 'string' && preparedInput.title.trim()
          ? preparedInput.title.trim()
          : baseTask?.title ?? '';

      if (!title) {
        return { ok: false, kind: 'error', error: 'task.save requires a non-empty title.' };
      }

      const effortVal =
        preparedInput.effort === 'low' || preparedInput.effort === 'medium' || preparedInput.effort === 'high'
          ? (preparedInput.effort as TaskEffort)
          : baseTask?.effort ?? 'medium';

      const weightVal =
        typeof preparedInput.weightPct === 'number'
          ? Math.max(0, Math.min(100, preparedInput.weightPct))
          : baseTask?.weightPct ?? null;

      const taskDoc: TaskItem = {
        ownerId: baseTask?.ownerId || state.ownerId || state.profile.ownerId,
        id: baseTask?.id || `task_voice_${now.getTime()}_${callIndex}`,
        title,
        source: baseTask?.source ?? 'voice',
        courseId: resolvedCourseId,
        subjectLabel,
        dueAtUtc:
          preparedInput.dueAtUtc !== undefined || preparedInput.dueDateLocal !== undefined
            ? dueRes.dueAtUtc
            : baseTask?.dueAtUtc ?? null,
        hasDueTime:
          preparedInput.dueAtUtc !== undefined || preparedInput.dueDateLocal !== undefined
            ? dueRes.hasDueTime
            : baseTask?.hasDueTime ?? false,
        weightPct: weightVal,
        effort: effortVal,
        completed:
          typeof preparedInput.completed === 'boolean' ? preparedInput.completed : baseTask?.completed ?? false,
        subtasksById: baseTask?.subtasksById ?? {},
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { task: taskDoc };
    }
  } else if (actionName === 'habit.toggle') {
    const hRes = resolveHabitArg(
      preparedInput.habitId ?? preparedInput.habitQuery,
      callIndex,
      call.id,
      call.toolName,
      'habitId',
      state,
      overrides
    );
    if (!hRes.ok) return hRes;
    preparedInput.habitId = hRes.habitId;
    if (!preparedInput.dateLocal) preparedInput.dateLocal = todayLocal;
  } else if (actionName === 'habit.setAllForDate') {
    if (!preparedInput.dateLocal) preparedInput.dateLocal = todayLocal;
    affectedItemCount = Math.max(1, state.habits.length);
  } else if (actionName === 'payment.save') {
    if (!preparedInput.payment || typeof preparedInput.payment !== 'object') {
      const paymentQueryRaw =
        typeof overrides[overrideKey(callIndex, 'paymentQuery')] === 'string' &&
        overrides[overrideKey(callIndex, 'paymentQuery')].trim()
          ? overrides[overrideKey(callIndex, 'paymentQuery')].trim()
          : typeof preparedInput.paymentQuery === 'string' && preparedInput.paymentQuery.trim()
            ? preparedInput.paymentQuery.trim()
            : typeof preparedInput.id === 'string' && preparedInput.id.trim()
              ? preparedInput.id.trim()
              : '';

      let basePayment: PaymentItem | null = null;
      if (paymentQueryRaw) {
        const exact = state.payments.find((p) => p.id === paymentQueryRaw);
        if (exact) {
          basePayment = exact;
        } else {
          const q = paymentQueryRaw.toLowerCase();
          const matches = state.payments.filter((p) =>
            `${p.merchant} ${p.category} ${p.amount} ${p.notes ?? ''}`.toLowerCase().includes(q)
          );
          if (matches.length === 1) {
            basePayment = matches[0];
          } else if (matches.length > 1) {
            return {
              ok: false,
              kind: 'disambiguation',
              disambiguation: {
                callIndex,
                callId: call.id,
                toolName: call.toolName,
                field: 'paymentQuery',
                query: paymentQueryRaw,
                prompt: `Multiple payments match "${paymentQueryRaw}". Which payment did you mean?`,
                options: matches.slice(0, 5).map((p) => ({
                  id: p.id,
                  label: `₹${p.amount} · ${p.merchant}`,
                  sublabel: `${p.category} · ${p.timestampUtc.slice(0, 10)}`,
                })),
              },
            };
          } else {
            return {
              ok: false,
              kind: 'error',
              error: `Unknown payment "${paymentQueryRaw}". No matching payment exists to update.`,
            };
          }
        }
      }

      const amount =
        preparedInput.amountInr !== undefined || preparedInput.amount !== undefined
          ? Number(preparedInput.amountInr ?? preparedInput.amount)
          : basePayment?.amount ?? NaN;
      const merchant =
        typeof preparedInput.merchant === 'string' && preparedInput.merchant.trim()
          ? preparedInput.merchant.trim()
          : basePayment?.merchant ?? '';
      if (!Number.isFinite(amount) || amount <= 0 || !merchant) {
        return {
          ok: false,
          kind: 'error',
          error: 'payment.save requires a positive amountInr and merchant.',
        };
      }
      const rawCat =
        typeof preparedInput.category === 'string' && preparedInput.category.trim()
          ? preparedInput.category.toLowerCase()
          : basePayment?.category ?? 'other';
      const category = ALLOWED_PAYMENT_CATEGORIES.has(rawCat) ? rawCat : 'other';
      const timestampUtc =
        typeof preparedInput.dateLocal === 'string'
          ? localWallClockToUtcIso(preparedInput.dateLocal, '12:00', tz)
          : basePayment?.timestampUtc ?? localWallClockToUtcIso(todayLocal, '12:00', tz);
      const paymentDoc: PaymentItem = {
        ownerId: basePayment?.ownerId || state.ownerId || state.profile.ownerId,
        id: basePayment?.id || `pay_voice_${now.getTime()}_${callIndex}`,
        amount,
        currency: basePayment?.currency ?? 'INR',
        merchant,
        category,
        paymentMethod: basePayment?.paymentMethod ?? 'UPI',
        timestampUtc,
        notes:
          typeof preparedInput.note === 'string'
            ? preparedInput.note.trim()
            : typeof preparedInput.notes === 'string'
              ? preparedInput.notes.trim()
              : basePayment?.notes,
        source: basePayment?.source ?? 'manual',
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { payment: paymentDoc };
    }
  } else if (actionName === 'workoutLog.save') {
    if (!preparedInput.log || typeof preparedInput.log !== 'object') {
      const logQueryRaw =
        typeof overrides[overrideKey(callIndex, 'logQuery')] === 'string' &&
        overrides[overrideKey(callIndex, 'logQuery')].trim()
          ? overrides[overrideKey(callIndex, 'logQuery')].trim()
          : typeof preparedInput.logQuery === 'string' && preparedInput.logQuery.trim()
            ? preparedInput.logQuery.trim()
            : typeof preparedInput.id === 'string' && preparedInput.id.trim()
              ? preparedInput.id.trim()
              : '';
      let baseLog: CadenceStateSnapshot['workoutLogs'][number] | null = null;
      if (logQueryRaw) {
        const exact = state.workoutLogs.find((w) => w.id === logQueryRaw);
        if (exact) {
          baseLog = exact;
        } else {
          const q = logQueryRaw.toLowerCase();
          const matches = state.workoutLogs.filter((w) =>
            `${w.focusTitle} ${w.dateLocal} ${w.notes ?? ''}`.toLowerCase().includes(q)
          );
          if (matches.length === 1) {
            baseLog = matches[0];
          } else if (matches.length > 1) {
            return {
              ok: false,
              kind: 'disambiguation',
              disambiguation: {
                callIndex,
                callId: call.id,
                toolName: call.toolName,
                field: 'logQuery',
                query: logQueryRaw,
                prompt: `Multiple workout logs match "${logQueryRaw}". Pick one:`,
                options: matches.slice(0, 5).map((w) => ({
                  id: w.id,
                  label: `${w.focusTitle} · ${w.dateLocal}`,
                  sublabel: `${w.durationMinutes} min`,
                })),
              },
            };
          } else {
            return {
              ok: false,
              kind: 'error',
              error: `Unknown workout log "${logQueryRaw}". No matching workout log exists.`,
            };
          }
        }
      }

      const dateLocal =
        typeof preparedInput.dateLocal === 'string'
          ? preparedInput.dateLocal
          : baseLog?.dateLocal ?? todayLocal;
      const sessionIndex =
        typeof preparedInput.sessionIndex === 'number' && preparedInput.sessionIndex >= 1
          ? Math.round(preparedInput.sessionIndex)
          : baseLog?.sessionIndex ?? 1;
      const focusTitle =
        typeof preparedInput.focusTitle === 'string' && preparedInput.focusTitle.trim()
          ? preparedInput.focusTitle.trim()
          : baseLog?.focusTitle ?? '';
      if (!focusTitle) {
        return { ok: false, kind: 'error', error: 'workoutLog.save requires focusTitle.' };
      }
      const durationMinutes =
        typeof preparedInput.durationMinutes === 'number' && preparedInput.durationMinutes > 0
          ? Math.round(preparedInput.durationMinutes)
          : baseLog?.durationMinutes ?? 45;
      preparedInput = {
        log: {
          ownerId: baseLog?.ownerId || state.ownerId || state.profile.ownerId,
          id: `${dateLocal}_${sessionIndex}`,
          dateLocal,
          sessionIndex,
          dayOfWeek: baseLog?.dayOfWeek ?? dayOfWeekForLocalDate(dateLocal),
          focusTitle,
          durationMinutes,
          exercises: baseLog?.exercises ?? [],
          notes:
            typeof preparedInput.notes === 'string'
              ? preparedInput.notes.trim()
              : baseLog?.notes,
          loggedAtUtc: baseLog?.loggedAtUtc ?? now.toISOString(),
          schemaVersion: SCHEMA_VERSION,
        },
      };
    }
  } else if (actionName === 'dailyMetric.save') {
    if (!preparedInput.patch || typeof preparedInput.patch !== 'object') {
      const dateLocal = typeof preparedInput.dateLocal === 'string' ? preparedInput.dateLocal : todayLocal;
      const patch: Record<string, unknown> = {
        dateLocal,
        source: typeof preparedInput.source === 'string' ? preparedInput.source : 'manual',
      };
      for (const field of [
        'steps',
        'activeCaloriesKcal',
        'sleepHours',
        'restingHeartRateBpm',
        'waterLiters',
        'proteinGrams',
        'screenTimeMinutes',
      ] as const) {
        if (typeof preparedInput[field] === 'number' && Number.isFinite(preparedInput[field] as number)) {
          patch[field] = preparedInput[field];
        }
      }
      preparedInput = { patch };
    }
  } else if (actionName === 'academicEvent.save') {
    if (!preparedInput.event || typeof preparedInput.event !== 'object') {
      const eventQueryRaw =
        typeof overrides[overrideKey(callIndex, 'eventQuery')] === 'string' &&
        overrides[overrideKey(callIndex, 'eventQuery')].trim()
          ? overrides[overrideKey(callIndex, 'eventQuery')].trim()
          : typeof preparedInput.eventQuery === 'string' && preparedInput.eventQuery.trim()
            ? preparedInput.eventQuery.trim()
            : typeof preparedInput.id === 'string' && preparedInput.id.trim()
              ? preparedInput.id.trim()
              : '';

      let baseEvent: AcademicEvent | null = null;
      if (eventQueryRaw) {
        const exact = state.academicEvents.find((e) => e.id === eventQueryRaw);
        if (exact) {
          baseEvent = exact;
        } else {
          const q = eventQueryRaw.toLowerCase();
          const matches = state.academicEvents.filter((e) =>
            `${e.title} ${e.type} ${e.startDate} ${e.room ?? ''}`.toLowerCase().includes(q)
          );
          if (matches.length === 1) {
            baseEvent = matches[0];
          } else if (matches.length > 1) {
            return {
              ok: false,
              kind: 'disambiguation',
              disambiguation: {
                callIndex,
                callId: call.id,
                toolName: call.toolName,
                field: 'eventQuery',
                query: eventQueryRaw,
                prompt: `Multiple academic events match "${eventQueryRaw}". Pick one:`,
                options: matches.slice(0, 5).map((e) => ({
                  id: e.id,
                  label: e.title,
                  sublabel: `${e.type} · ${e.startDate}`,
                })),
              },
            };
          } else {
            return {
              ok: false,
              kind: 'error',
              error: `Unknown academic event "${eventQueryRaw}". No matching event exists.`,
            };
          }
        }
      }

      const title =
        typeof preparedInput.title === 'string' && preparedInput.title.trim()
          ? preparedInput.title.trim()
          : baseEvent?.title ?? '';
      const startDate =
        typeof preparedInput.startDate === 'string'
          ? preparedInput.startDate
          : baseEvent?.startDate ?? '';
      if (!title || !startDate) {
        return {
          ok: false,
          kind: 'error',
          error: 'academicEvent.save requires title and startDate.',
        };
      }
      let courseId: string | undefined = baseEvent?.courseId;
      if (typeof preparedInput.courseId === 'string' && preparedInput.courseId.trim()) {
        const cRes = resolveCourseArg(
          preparedInput.courseId,
          callIndex,
          call.id,
          call.toolName,
          'courseId',
          state,
          overrides
        );
        if (!cRes.ok) return cRes;
        courseId = cRes.courseId;
      }
      const startTimeLocal =
        typeof preparedInput.startTimeLocal === 'string' && preparedInput.startTimeLocal.trim()
          ? preparedInput.startTimeLocal.trim()
          : baseEvent?.startTimeLocal;
      const evType =
        typeof preparedInput.type === 'string' &&
        ['holiday', 'exam', 'exam_week', 'academic_milestone', 'campus_event', 'personal'].includes(
          preparedInput.type
        )
          ? (preparedInput.type as AcademicEvent['type'])
          : baseEvent?.type ?? 'exam';

      const eventDoc: AcademicEvent = {
        ownerId: baseEvent?.ownerId || state.ownerId || state.profile.ownerId,
        id: baseEvent?.id || `ae_voice_${now.getTime()}_${callIndex}`,
        type: evType,
        title,
        startDate,
        endDate:
          typeof preparedInput.endDate === 'string'
            ? preparedInput.endDate
            : baseEvent?.endDate ?? startDate,
        allDay: !startTimeLocal,
        courseId,
        startTimeLocal,
        room:
          typeof preparedInput.room === 'string'
            ? preparedInput.room.trim()
            : baseEvent?.room,
        source: baseEvent?.source ?? 'voice',
        confidence: baseEvent?.confidence ?? 'high',
        confirmed: true,
        isSample: false,
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { event: eventDoc };
    }
  } else if (actionName === 'calendarEvent.linkCourse') {
    const rawEventId = typeof preparedInput.eventId === 'string' ? preparedInput.eventId.trim() : '';
    const exists = state.calendarEvents.some((e) => e.id === rawEventId);
    if (!exists) {
      return { ok: false, kind: 'error', error: `Unknown calendar event "${rawEventId}".` };
    }
    if (typeof preparedInput.courseId === 'string' && preparedInput.courseId.trim()) {
      const cRes = resolveCourseArg(
        preparedInput.courseId,
        callIndex,
        call.id,
        call.toolName,
        'courseId',
        state,
        overrides
      );
      if (!cRes.ok) return cRes;
      preparedInput.courseId = cRes.courseId;
    }
  } else if (actionName === 'email.markOpened') {
    const emailId = typeof preparedInput.id === 'string' ? preparedInput.id.trim() : '';
    if (!state.emailDigest.some((e) => e.id === emailId)) {
      return { ok: false, kind: 'error', error: `Unknown email item "${emailId}".` };
    }
  } else if (actionName === 'paymentReview.approve' || actionName === 'paymentReview.dismiss') {
    const itemId = typeof preparedInput.id === 'string' ? preparedInput.id.trim() : '';
    if (!state.paymentReviewQueue.some((p) => p.id === itemId)) {
      return { ok: false, kind: 'error', error: `Unknown payment review item "${itemId}".` };
    }
  } else if (actionName === 'acceptEmailItem' || actionName === 'dismissEmailItem') {
    const pending = (state.emailReviewQueue ?? []).filter((e) => e.status === 'pending');
    const overrideId = overrides.id;
    const rawIdOrQuery =
      typeof overrideId === 'string' && overrideId.trim()
        ? overrideId.trim()
        : typeof preparedInput.id === 'string'
          ? preparedInput.id.trim()
          : '';

    const exact = pending.find((e) => e.id === rawIdOrQuery);
    if (exact) {
      preparedInput.id = exact.id;
    } else if (!rawIdOrQuery && pending.length === 1) {
      preparedInput.id = pending[0].id;
    } else {
      const qLower = rawIdOrQuery.toLowerCase();
      const tokens = qLower
        .split(/\s+/)
        .map((t) => t.replace(/[^a-z0-9]/g, ''))
        .filter((t) => t.length >= 2);
      const matches = qLower
        ? pending.filter((e) => {
            const hay = `${e.title} ${e.subject} ${e.from} ${e.category}`.toLowerCase();
            if (hay.includes(qLower)) return true;
            return tokens.length > 0 && tokens.every((tok) => hay.includes(tok));
          })
        : pending;
      if (matches.length === 1) {
        preparedInput.id = matches[0].id;
      } else if (matches.length > 1) {
        return {
          ok: false,
          kind: 'disambiguation',
          disambiguation: {
            callIndex,
            callId: call.id,
            toolName: call.toolName,
            field: 'id',
            query: rawIdOrQuery || 'pending email item',
            prompt: `Multiple email items match "${rawIdOrQuery || 'pending emails'}". Pick one:`,
            options: matches.slice(0, 5).map((m) => ({
              id: m.id,
              label: m.title,
              sublabel: `${m.category.replace('_', ' ')} · ${m.from.split('<')[0].trim()}`,
            })),
          },
        };
      } else {
        return {
          ok: false,
          kind: 'error',
          error: rawIdOrQuery
            ? `No pending email review item matched "${rawIdOrQuery}".`
            : 'There are no pending email review items right now.',
        };
      }
    }
  } else if (actionName === 'acceptTransaction' || actionName === 'dismissTransaction') {
    const pending = state.paymentReviewQueue ?? [];
    const overrideId = overrides.id;
    const rawIdOrQuery =
      typeof overrideId === 'string' && overrideId.trim()
        ? overrideId.trim()
        : typeof preparedInput.id === 'string'
          ? preparedInput.id.trim()
          : '';

    const exact = pending.find((p) => p.id === rawIdOrQuery);
    if (exact) {
      preparedInput.id = exact.id;
    } else if (!rawIdOrQuery && pending.length === 1) {
      preparedInput.id = pending[0].id;
    } else {
      const qLower = rawIdOrQuery.toLowerCase();
      const tokens = qLower
        .split(/\s+/)
        .map((t) => t.replace(/[^a-z0-9.]/g, ''))
        .filter((t) => t.length >= 2);
      const matches = qLower
        ? pending.filter((p) => {
            const hay = `${p.merchant} ${p.category} ${p.amount} ${p.paymentMethod} ${p.snippet}`.toLowerCase();
            if (hay.includes(qLower)) return true;
            return tokens.length > 0 && tokens.every((tok) => hay.includes(tok));
          })
        : pending;
      if (matches.length === 1) {
        preparedInput.id = matches[0].id;
      } else if (matches.length > 1) {
        return {
          ok: false,
          kind: 'disambiguation',
          disambiguation: {
            callIndex,
            callId: call.id,
            toolName: call.toolName,
            field: 'id',
            query: rawIdOrQuery || 'pending bank transaction',
            prompt: `Multiple pending transactions match "${rawIdOrQuery || 'pending alerts'}". Pick one:`,
            options: matches.slice(0, 5).map((m) => ({
              id: m.id,
              label: `₹${m.amount} · ${m.merchant}`,
              sublabel: `${m.category} · ${m.paymentMethod}`,
            })),
          },
        };
      } else {
        return {
          ok: false,
          kind: 'error',
          error: rawIdOrQuery
            ? `No pending bank transaction matched "${rawIdOrQuery}".`
            : 'There are no pending bank-alert transactions to review right now.',
        };
      }
    }
  } else if (actionName === 'studyBlock.save') {
    if (!preparedInput.block || typeof preparedInput.block !== 'object') {
      const title = typeof preparedInput.title === 'string' ? preparedInput.title.trim() : '';
      const dateLocal = typeof preparedInput.dateLocal === 'string' ? preparedInput.dateLocal : todayLocal;
      const startLocal = typeof preparedInput.startLocal === 'string' ? preparedInput.startLocal.trim() : '16:00';
      const endLocal = typeof preparedInput.endLocal === 'string' ? preparedInput.endLocal.trim() : '17:00';
      if (!title) {
        return { ok: false, kind: 'error', error: 'studyBlock.save requires a title.' };
      }
      let courseId: string | undefined;
      if (typeof preparedInput.courseId === 'string' && preparedInput.courseId.trim()) {
        const cRes = resolveCourseArg(preparedInput.courseId, callIndex, call.id, call.toolName, 'courseId', state, overrides);
        if (!cRes.ok) return cRes;
        courseId = cRes.courseId;
      }
      const dur = Math.max(15, timeLocalToMinutes(endLocal) - timeLocalToMinutes(startLocal));
      const block: StudyBlock = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: `sb_voice_${now.getTime()}_${callIndex}`,
        dateLocal,
        startLocal,
        endLocal,
        durationMinutes: dur,
        courseId,
        title,
        source: 'planner',
        status: 'accepted',
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { block };
    }
  } else if (actionName === 'studyBlock.delete') {
    const rawId =
      typeof preparedInput.blockId === 'string'
        ? preparedInput.blockId.trim()
        : typeof preparedInput.id === 'string'
        ? preparedInput.id.trim()
        : '';
    const blocks = state.studyBlocks ?? [];
    const exact = blocks.find((b) => b.id === rawId);
    if (exact) {
      preparedInput = { blockId: exact.id };
    } else {
      const q = rawId.toLowerCase();
      const match = q ? blocks.find((b) => b.title.toLowerCase().includes(q)) : undefined;
      if (!match) return { ok: false, kind: 'error', error: `Unknown study block "${rawId}".` };
      preparedInput = { blockId: match.id };
    }
  } else if (actionName === 'focusSession.log') {
    if (!preparedInput.session || typeof preparedInput.session !== 'object') {
      let taskId: string | undefined;
      let courseId: string | undefined;
      let title = typeof preparedInput.title === 'string' ? preparedInput.title.trim() : '';

      if (typeof preparedInput.taskId === 'string' && preparedInput.taskId.trim()) {
        const rawTask = preparedInput.taskId.trim();
        const foundTask =
          state.tasks.find((t) => t.id === rawTask) ??
          state.tasks.find((t) => t.title.toLowerCase().includes(rawTask.toLowerCase()));
        if (foundTask) {
          taskId = foundTask.id;
          courseId = foundTask.courseId;
          if (!title) title = foundTask.title;
        } else if (!title) {
          title = rawTask;
        }
      }

      const actualMinutes = Number(preparedInput.actualMinutes ?? preparedInput.minutes);
      if (!title || !Number.isFinite(actualMinutes) || actualMinutes < 1) {
        return { ok: false, kind: 'error', error: 'focusSession.log requires title and positive actualMinutes.' };
      }
      if (!courseId && typeof preparedInput.courseId === 'string' && preparedInput.courseId.trim()) {
        const cRes = resolveCourseArg(preparedInput.courseId, callIndex, call.id, call.toolName, 'courseId', state, overrides);
        if (!cRes.ok) return cRes;
        courseId = cRes.courseId;
      }
      const modeRaw = String(preparedInput.mode ?? 'pomodoro_25_5');
      const mode: FocusSessionMode =
        modeRaw === 'deep_50_10' || modeRaw === 'custom' ? modeRaw : 'pomodoro_25_5';
      const mins = Math.round(actualMinutes);
      const startedAtUtc = new Date(now.getTime() - mins * 60_000).toISOString();
      const session: FocusSession = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: `fs_voice_${now.getTime()}_${callIndex}`,
        taskId,
        courseId,
        title,
        mode,
        plannedMinutes: typeof preparedInput.plannedMinutes === 'number' ? Math.round(preparedInput.plannedMinutes) : mins,
        actualMinutes: mins,
        startedAtUtc,
        endedAtUtc: now.toISOString(),
        dateLocal: typeof preparedInput.dateLocal === 'string' ? preparedInput.dateLocal : todayLocal,
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { session };
    }
  } else if (actionName === 'focusSession.delete') {
    const rawId =
      typeof preparedInput.sessionId === 'string'
        ? preparedInput.sessionId.trim()
        : typeof preparedInput.id === 'string'
        ? preparedInput.id.trim()
        : '';
    const sessions = state.focusSessions ?? [];
    const exact = sessions.find((s) => s.id === rawId);
    if (exact) {
      preparedInput = { sessionId: exact.id };
    } else {
      const q = rawId.toLowerCase();
      const match = q ? sessions.find((s) => s.title.toLowerCase().includes(q)) : undefined;
      if (!match) return { ok: false, kind: 'error', error: `Unknown focus session "${rawId}".` };
      preparedInput = { sessionId: match.id };
    }
  } else if (actionName === 'examPrep.save') {
    if (!preparedInput.plan || typeof preparedInput.plan !== 'object') {
      const q = String(preparedInput.examQuery ?? preparedInput.examEventId ?? '').trim().toLowerCase();
      const exams = state.academicEvents.filter((e) => e.type === 'exam');
      const targetExam =
        exams.find((e) => e.id === preparedInput.examEventId) ??
        (q ? exams.find((e) => e.title.toLowerCase().includes(q)) : exams[0]);
      if (!targetExam) {
        return { ok: false, kind: 'error', error: 'No matching exam found for examPrep.save.' };
      }
      const existing = (state.examPrepPlans ?? []).find((p) => p.examEventId === targetExam.id);
      let topics = existing ? existing.topics.map((t) => ({ ...t })) : [];
      const confRaw = String(preparedInput.confidence ?? 'medium');
      const conf: TopicConfidence = confRaw === 'low' || confRaw === 'high' ? confRaw : 'medium';

      if (typeof preparedInput.addTopicTitle === 'string' && preparedInput.addTopicTitle.trim()) {
        topics.push({
          id: `top_${now.getTime()}_${callIndex}`,
          title: preparedInput.addTopicTitle.trim(),
          done: false,
          confidence: conf,
        });
      }
      if (typeof preparedInput.toggleTopicTitle === 'string' && preparedInput.toggleTopicTitle.trim()) {
        const tq = preparedInput.toggleTopicTitle.trim().toLowerCase();
        topics = topics.map((t) =>
          t.title.toLowerCase().includes(tq)
            ? { ...t, done: true, confidence: preparedInput.confidence ? conf : t.confidence }
            : t
        );
      }
      if (typeof preparedInput.topicTitle === 'string' && preparedInput.topicTitle.trim()) {
        const tt = preparedInput.topicTitle.trim();
        const tq = tt.toLowerCase();
        const idx = topics.findIndex((t) => t.title.toLowerCase() === tq || t.title.toLowerCase().includes(tq));
        if (idx >= 0) {
          topics[idx] = {
            ...topics[idx],
            done: typeof preparedInput.done === 'boolean' ? preparedInput.done : topics[idx].done,
            confidence: preparedInput.confidence ? conf : topics[idx].confidence,
          };
        } else {
          topics.push({
            id: `top_${now.getTime()}_${callIndex}`,
            title: tt,
            done: typeof preparedInput.done === 'boolean' ? preparedInput.done : false,
            confidence: conf,
          });
        }
      }
      const plan: ExamPrepPlan = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: existing?.id ?? targetExam.id,
        examEventId: targetExam.id,
        courseId: targetExam.courseId,
        topics,
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { plan };
    }
  } else if (actionName === 'courseGrade.save') {
    if (!preparedInput.record || typeof preparedInput.record !== 'object') {
      const cRes = resolveCourseArg(
        preparedInput.courseId ?? preparedInput.courseQuery,
        callIndex,
        call.id,
        call.toolName,
        'courseId',
        state,
        overrides
      );
      if (!cRes.ok) return cRes;
      const compName = typeof preparedInput.componentName === 'string' ? preparedInput.componentName.trim() : '';
      if (!compName) {
        return { ok: false, kind: 'error', error: 'courseGrade.save requires componentName.' };
      }
      const existing = (state.courseGrades ?? []).find((r) => r.courseId === cRes.courseId);
      const comps = existing ? existing.components.map((c) => ({ ...c })) : [];
      const idx = comps.findIndex((c) => c.name.toLowerCase() === compName.toLowerCase());
      const score = typeof preparedInput.score === 'number' ? preparedInput.score : null;
      const maxScore = typeof preparedInput.maxScore === 'number' && preparedInput.maxScore > 0 ? preparedInput.maxScore : 100;
      const weightPct = typeof preparedInput.weightPct === 'number' ? preparedInput.weightPct : 25;
      if (idx >= 0) {
        comps[idx] = {
          ...comps[idx],
          score,
          ...(typeof preparedInput.maxScore === 'number' ? { maxScore } : {}),
          ...(typeof preparedInput.weightPct === 'number' ? { weightPct } : {}),
        };
      } else {
        comps.push({
          id: `gc_${now.getTime()}_${callIndex}`,
          name: compName,
          weightPct,
          maxScore,
          score,
        });
      }
      const record: CourseGradeRecord = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: existing?.id ?? cRes.courseId,
        courseId: cRes.courseId,
        credits: existing?.credits ?? 4,
        targetPct: existing?.targetPct ?? 80,
        components: comps,
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { record };
    }
  } else if (actionName === 'personalReminder.save') {
    if (!preparedInput.reminder || typeof preparedInput.reminder !== 'object') {
      const title = typeof preparedInput.title === 'string' ? preparedInput.title.trim() : '';
      if (!title) return { ok: false, kind: 'error', error: 'personalReminder.save requires title.' };
      const recRaw = String(preparedInput.recurrence ?? 'daily');
      const recurrence: PersonalReminderRecurrence =
        recRaw === 'weekdays' ||
        recRaw === 'specific_weekdays' ||
        recRaw === 'every_n_days' ||
        recRaw === 'monthly_day'
          ? recRaw
          : 'daily';
      const nextDueDateLocal =
        typeof preparedInput.nextDueDateLocal === 'string' ? preparedInput.nextDueDateLocal : todayLocal;
      const reminder: PersonalReminder = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: `prem_voice_${now.getTime()}_${callIndex}`,
        title,
        timeLocal: typeof preparedInput.timeLocal === 'string' && /^\d{2}:\d{2}$/.test(preparedInput.timeLocal)
          ? preparedInput.timeLocal
          : '09:00',
        recurrence,
        ...(Array.isArray(preparedInput.weekdays) ? { weekdays: preparedInput.weekdays as number[] } : {}),
        ...(typeof preparedInput.intervalDays === 'number' ? { intervalDays: Math.round(preparedInput.intervalDays) } : {}),
        ...(typeof preparedInput.dayOfMonth === 'number' ? { dayOfMonth: Math.round(preparedInput.dayOfMonth) } : {}),
        nextDueDateLocal,
        completedDates: [],
        active: true,
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { reminder };
    }
  } else if (
    actionName === 'personalReminder.complete' ||
    actionName === 'personalReminder.snooze' ||
    actionName === 'personalReminder.delete'
  ) {
    const rawId =
      typeof preparedInput.reminderId === 'string'
        ? preparedInput.reminderId.trim()
        : typeof preparedInput.id === 'string'
        ? preparedInput.id.trim()
        : '';
    const reminders = state.personalReminders ?? [];
    const exact = reminders.find((r) => r.id === rawId);
    if (exact) {
      preparedInput.reminderId = exact.id;
    } else {
      const q = rawId.toLowerCase();
      const matches = q
        ? reminders.filter((r) => r.title.toLowerCase().includes(q))
        : reminders.filter((r) => r.active);
      if (matches.length === 1) {
        preparedInput.reminderId = matches[0].id;
      } else if (matches.length > 1) {
        return {
          ok: false,
          kind: 'disambiguation',
          disambiguation: {
            callIndex,
            callId: call.id,
            toolName: call.toolName,
            field: 'reminderId',
            query: rawId || 'reminder',
            prompt: `Multiple reminders match "${rawId || 'active reminders'}". Pick one:`,
            options: matches.slice(0, 5).map((r) => ({ id: r.id, label: r.title, sublabel: r.timeLocal })),
          },
        };
      } else {
        return { ok: false, kind: 'error', error: `No personal reminder matched "${rawId}".` };
      }
    }
    delete preparedInput.id;
  } else if (actionName === 'course.updateContact') {
    const cRes = resolveCourseArg(
      preparedInput.courseId ?? preparedInput.courseQuery,
      callIndex,
      call.id,
      call.toolName,
      'courseId',
      state,
      overrides
    );
    if (!cRes.ok) return cRes;
    preparedInput.courseId = cRes.courseId;
  } else if (actionName === 'uiPrefs.update') {
    if (!preparedInput.patch || typeof preparedInput.patch !== 'object') {
      const patch: Record<string, unknown> = {};
      for (const k of [
        'accentPreset',
        'textSize',
        'density',
        'timeFormat',
        'weekStartDay',
        'priorityPreset',
        'defaultTimetableView',
        'todayCardOrder',
        'hiddenTodayCards',
      ]) {
        if (preparedInput[k] !== undefined) patch[k] = preparedInput[k];
      }
      preparedInput = { patch };
    }
  } else if (actionName === 'billSplit.savePerson') {
    if (!preparedInput.person || typeof preparedInput.person !== 'object') {
      const name = typeof preparedInput.name === 'string' ? preparedInput.name.trim() : '';
      if (!name) return { ok: false, kind: 'error', error: 'billSplit.savePerson requires name.' };
      const existing = (state.splitPeople ?? []).find(
        (p) => p.name.toLowerCase() === name.toLowerCase()
      );
      const person: SplitPerson = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: existing?.id ?? `sp_voice_${now.getTime()}_${callIndex}`,
        name,
        upiId: typeof preparedInput.upiId === 'string' ? preparedInput.upiId.trim() : existing?.upiId,
        notes: typeof preparedInput.notes === 'string' ? preparedInput.notes.trim() : existing?.notes,
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { person };
    }
  } else if (actionName === 'billSplit.saveExpense') {
    if (!preparedInput.expense || typeof preparedInput.expense !== 'object') {
      const title = typeof preparedInput.title === 'string' ? preparedInput.title.trim() : '';
      const amountInr = Number(preparedInput.amountInr ?? preparedInput.amount);
      if (!title || !Number.isFinite(amountInr) || amountInr <= 0) {
        return { ok: false, kind: 'error', error: 'billSplit.saveExpense requires title and positive amountInr.' };
      }
      const totalPaise = rupeesToPaise(amountInr);
      const people = state.splitPeople ?? [];
      const findPersonId = (token: string): string | null => {
        const clean = token.trim().toLowerCase();
        if (!clean || clean === 'me' || clean === 'myself' || clean === 'self') return SELF_PERSON_ID;
        const found = people.find(
          (p) => p.id === token.trim() || p.name.toLowerCase() === clean || p.name.toLowerCase().includes(clean)
        );
        return found?.id ?? null;
      };
      const paidByRaw = typeof preparedInput.paidBy === 'string' ? preparedInput.paidBy : 'me';
      const paidByPersonId = findPersonId(paidByRaw) ?? SELF_PERSON_ID;
      const rawParticipants = typeof preparedInput.participants === 'string'
        ? preparedInput.participants.split(/[,&]+/).map((s) => s.trim()).filter(Boolean)
        : [];
      const participantIds: string[] = [];
      for (const tok of rawParticipants) {
        const pid = findPersonId(tok);
        if (pid && !participantIds.includes(pid)) participantIds.push(pid);
      }
      if (participantIds.length === 0) {
        participantIds.push(SELF_PERSON_ID, ...people.map((p) => p.id));
      }
      if (!participantIds.includes(paidByPersonId)) {
        participantIds.unshift(paidByPersonId);
      }
      const modeRaw = String(preparedInput.splitMode ?? 'equal');
      const splitMode: SplitMode =
        modeRaw === 'exact' || modeRaw === 'percentage' || modeRaw === 'shares' ? modeRaw : 'equal';
      const splitRes = computeSplitShares(
        totalPaise,
        splitMode,
        participantIds.map((personId) => ({ personId }))
      );
      if (!splitRes.ok) {
        return { ok: false, kind: 'error', error: splitRes.error };
      }
      const expense: SplitExpense = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: `sexp_voice_${now.getTime()}_${callIndex}`,
        title,
        totalPaise,
        paidByPersonId,
        splitMode,
        shares: splitRes.shares,
        dateLocal: typeof preparedInput.dateLocal === 'string' ? preparedInput.dateLocal : todayLocal,
        category: typeof preparedInput.category === 'string' && preparedInput.category.trim() ? preparedInput.category.trim() : 'Food',
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { expense };
    }
  } else if (actionName === 'billSplit.deleteExpense') {
    const rawId = String(preparedInput.expenseId ?? preparedInput.id ?? '').trim();
    const list = state.splitExpenses ?? [];
    const exact = list.find((e) => e.id === rawId);
    const match = exact ?? (rawId ? list.find((e) => e.title.toLowerCase().includes(rawId.toLowerCase())) : undefined);
    if (!match) return { ok: false, kind: 'error', error: `Unknown split expense "${rawId}".` };
    preparedInput = { expenseId: match.id };
  } else if (actionName === 'billSplit.recordSettlement') {
    if (!preparedInput.settlement || typeof preparedInput.settlement !== 'object') {
      const amountInr = Number(preparedInput.amountInr ?? preparedInput.amount);
      if (!Number.isFinite(amountInr) || amountInr <= 0) {
        return { ok: false, kind: 'error', error: 'billSplit.recordSettlement requires positive amountInr.' };
      }
      const people = state.splitPeople ?? [];
      const resolveP = (raw: unknown): string | null => {
        const s = typeof raw === 'string' ? raw.trim() : '';
        if (!s) return null;
        if (s.toLowerCase() === 'me' || s.toLowerCase() === 'self') return SELF_PERSON_ID;
        const found = people.find(
          (p) => p.id === s || p.name.toLowerCase() === s.toLowerCase() || p.name.toLowerCase().includes(s.toLowerCase())
        );
        return found?.id ?? null;
      };
      const fromPersonId = resolveP(preparedInput.fromPerson ?? preparedInput.fromPersonId);
      const toPersonId = resolveP(preparedInput.toPerson ?? preparedInput.toPersonId) ?? SELF_PERSON_ID;
      if (!fromPersonId || fromPersonId === toPersonId) {
        return { ok: false, kind: 'error', error: 'Provide distinct fromPerson and toPerson.' };
      }
      const settlement: SplitSettlement = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: `sset_voice_${now.getTime()}_${callIndex}`,
        fromPersonId,
        toPersonId,
        amountPaise: rupeesToPaise(amountInr),
        dateLocal: typeof preparedInput.dateLocal === 'string' ? preparedInput.dateLocal : todayLocal,
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { settlement };
    }
  } else if (actionName === 'whiteboardNote.save') {
    if (!preparedInput.note || typeof preparedInput.note !== 'object') {
      const title = typeof preparedInput.title === 'string' ? preparedInput.title.trim() : '';
      if (!title) return { ok: false, kind: 'error', error: 'whiteboardNote.save requires title.' };
      let courseId: string | undefined;
      if (typeof preparedInput.courseId === 'string' && preparedInput.courseId.trim()) {
        const cRes = resolveCourseArg(preparedInput.courseId, callIndex, call.id, call.toolName, 'courseId', state, overrides);
        if (!cRes.ok) return cRes;
        courseId = cRes.courseId;
      }
      const note: WhiteboardNote = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: `wb_voice_${now.getTime()}_${callIndex}`,
        title,
        courseId,
        dateLocal: todayLocal,
        extractedText: typeof preparedInput.extractedText === 'string' ? preparedInput.extractedText.trim() : '',
        keyPoints: [],
        imageSizeBytes: 0,
        extractedByAi: false,
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { note };
    }
  } else if (actionName === 'whiteboardNote.delete') {
    const rawId = String(preparedInput.noteId ?? preparedInput.id ?? '').trim();
    const list = state.whiteboardNotes ?? [];
    const match =
      list.find((n) => n.id === rawId) ??
      (rawId ? list.find((n) => n.title.toLowerCase().includes(rawId.toLowerCase())) : undefined);
    if (!match) return { ok: false, kind: 'error', error: `Unknown whiteboard note "${rawId}".` };
    preparedInput = { noteId: match.id };
  } else if (actionName === 'lectureRecap.save') {
    if (!preparedInput.recap || typeof preparedInput.recap !== 'object') {
      const title = typeof preparedInput.title === 'string' ? preparedInput.title.trim() : '';
      if (!title) return { ok: false, kind: 'error', error: 'lectureRecap.save requires title.' };
      let courseId: string | undefined;
      if (typeof preparedInput.courseId === 'string' && preparedInput.courseId.trim()) {
        const cRes = resolveCourseArg(preparedInput.courseId, callIndex, call.id, call.toolName, 'courseId', state, overrides);
        if (!cRes.ok) return cRes;
        courseId = cRes.courseId;
      }
      const summaryText = typeof preparedInput.summaryText === 'string' ? preparedInput.summaryText.trim() : '';
      const recap: LectureRecap = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: `lr_voice_${now.getTime()}_${callIndex}`,
        title,
        courseId,
        dateLocal: todayLocal,
        durationSeconds: 60,
        summaryBullets: summaryText ? [summaryText] : ['Saved via voice'],
        keyTerms: [],
        examHints: [],
        extractedTasks: [],
        audioKept: false,
        updatedAtUtc: now.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { recap, keepAudio: false };
    }
  } else if (actionName === 'lectureRecap.delete') {
    const rawId = String(preparedInput.recapId ?? preparedInput.id ?? '').trim();
    const list = state.lectureRecaps ?? [];
    const match =
      list.find((r) => r.id === rawId) ??
      (rawId ? list.find((r) => r.title.toLowerCase().includes(rawId.toLowerCase())) : undefined);
    if (!match) return { ok: false, kind: 'error', error: `Unknown lecture recap "${rawId}".` };
    preparedInput = { recapId: match.id };
  }

  // Validate against single-source-of-truth registry schema
  const validation = spec.schema.validate(preparedInput);
  if (!validation.ok) {
    return {
      ok: false,
      kind: 'error',
      error: `Invalid arguments for ${actionName}: ${validation.error}`,
    };
  }

  const summary = spec.summarize(validation.data as never, state);
  const overwriteDiffs = computeVoiceOverwriteDiffs(
    actionName,
    validation.data as Record<string, unknown>,
    state
  );

  return {
    ok: true,
    prepared: {
      kind: 'action',
      callIndex,
      callId: call.id,
      toolName: call.toolName,
      actionName,
      policy: resolved.policy,
      preparedInput: validation.data as Record<string, unknown>,
      editableArgs: rawArgs,
      summary,
      confidence,
      affectedItemCount,
      overwriteDiffs,
    },
  };
}

function isNonEmptyFieldValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'boolean') return true;
  return true;
}

function formatDiffValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '(empty)';
  if (Array.isArray(value)) {
    if (value.length === 0) return '(empty)';
    return value
      .map((item) => {
        if (item && typeof item === 'object') {
          const o = item as Record<string, unknown>;
          if ('dayOfWeek' in o && 'startLocal' in o && 'endLocal' in o) {
            const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            const dLabel = days[Number(o.dayOfWeek)] ?? `Day ${String(o.dayOfWeek)}`;
            return `${dLabel} ${String(o.startLocal)}-${String(o.endLocal)}${o.location ? ` (${String(o.location)})` : ''}`;
          }
          if ('name' in o && 'sets' in o) {
            const sets = Array.isArray(o.sets) ? o.sets.length : 0;
            return `${String(o.name)} (${sets} sets)`;
          }
          if ('appName' in o && 'minutes' in o) {
            return `${String(o.appName)} ${String(o.minutes)}m`;
          }
          return JSON.stringify(o);
        }
        return String(item);
      })
      .join(', ');
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

function pushIfOverwritesNonEmpty(
  diffs: VoiceOverwriteDiff[],
  field: string,
  label: string,
  oldVal: unknown,
  newVal: unknown
): void {
  if (!isNonEmptyFieldValue(oldVal)) return;
  const oldStr = formatDiffValue(oldVal);
  const newStr = formatDiffValue(newVal);
  if (oldStr !== newStr) {
    diffs.push({ field, label, oldValue: oldStr, newValue: newStr });
  }
}

/**
 * F2 Voice Overwrite Safety Guard:
 * Detects when a voice-safe action would replace an existing non-empty value on an existing record.
 * Creating a brand-new item or filling previously empty/null fields returns `[]` (safe to run immediately).
 */
export function computeVoiceOverwriteDiffs(
  actionName: ActionName,
  preparedInput: Record<string, unknown>,
  state: CadenceStateSnapshot
): VoiceOverwriteDiff[] {
  const diffs: VoiceOverwriteDiff[] = [];

  if (actionName === 'payment.save') {
    const next = preparedInput.payment as PaymentItem | undefined;
    if (!next) return diffs;
    const existing = state.payments.find((p) => p.id === next.id);
    if (!existing) return diffs;
    pushIfOverwritesNonEmpty(diffs, 'amount', 'Amount (INR)', existing.amount, next.amount);
    pushIfOverwritesNonEmpty(diffs, 'merchant', 'Merchant', existing.merchant, next.merchant);
    pushIfOverwritesNonEmpty(diffs, 'category', 'Category', existing.category, next.category);
    pushIfOverwritesNonEmpty(diffs, 'paymentMethod', 'Payment method', existing.paymentMethod, next.paymentMethod);
    pushIfOverwritesNonEmpty(diffs, 'timestampUtc', 'Timestamp', existing.timestampUtc, next.timestampUtc);
    pushIfOverwritesNonEmpty(diffs, 'notes', 'Notes', existing.notes, next.notes);
    return diffs;
  }

  if (actionName === 'workoutLog.save') {
    const next = preparedInput.log as CadenceStateSnapshot['workoutLogs'][number] | undefined;
    if (!next) return diffs;
    const docId = `${next.dateLocal}_${next.sessionIndex}`;
    const existing = state.workoutLogs.find((w) => w.id === docId || w.id === next.id);
    if (!existing) return diffs;
    pushIfOverwritesNonEmpty(diffs, 'focusTitle', 'Workout focus', existing.focusTitle, next.focusTitle);
    pushIfOverwritesNonEmpty(diffs, 'durationMinutes', 'Duration (min)', existing.durationMinutes, next.durationMinutes);
    pushIfOverwritesNonEmpty(diffs, 'notes', 'Notes', existing.notes, next.notes);
    pushIfOverwritesNonEmpty(diffs, 'exercises', 'Exercises', existing.exercises, next.exercises);
    return diffs;
  }

  if (actionName === 'academicEvent.save') {
    const next = preparedInput.event as AcademicEvent | undefined;
    if (!next) return diffs;
    const existing = state.academicEvents.find((e) => e.id === next.id);
    if (!existing) return diffs;
    pushIfOverwritesNonEmpty(diffs, 'title', 'Title', existing.title, next.title);
    pushIfOverwritesNonEmpty(diffs, 'type', 'Event type', existing.type, next.type);
    pushIfOverwritesNonEmpty(diffs, 'startDate', 'Start date', existing.startDate, next.startDate);
    pushIfOverwritesNonEmpty(diffs, 'endDate', 'End date', existing.endDate, next.endDate);
    pushIfOverwritesNonEmpty(diffs, 'startTimeLocal', 'Start time', existing.startTimeLocal, next.startTimeLocal);
    pushIfOverwritesNonEmpty(diffs, 'courseId', 'Course', existing.courseId, next.courseId);
    pushIfOverwritesNonEmpty(diffs, 'room', 'Room', existing.room, next.room);
    return diffs;
  }

  if (actionName === 'dailyMetric.save') {
    const patch = preparedInput.patch as Record<string, unknown> | undefined;
    if (!patch || typeof patch.dateLocal !== 'string') return diffs;
    const existing = state.dailyMetrics.find((m) => m.dateLocal === patch.dateLocal);
    if (!existing) return diffs;
    const metricFields: Array<[keyof typeof existing, string]> = [
      ['steps', 'Steps'],
      ['activeCaloriesKcal', 'Active calories'],
      ['sleepHours', 'Sleep (hrs)'],
      ['restingHeartRateBpm', 'Resting HR (bpm)'],
      ['waterLiters', 'Water (L)'],
      ['proteinGrams', 'Protein (g)'],
      ['screenTimeMinutes', 'Screen time (min)'],
      ['topApps', 'Top apps'],
    ];
    for (const [key, label] of metricFields) {
      if (patch[key as string] !== undefined) {
        pushIfOverwritesNonEmpty(diffs, String(key), label, existing[key], patch[key as string]);
      }
    }
    return diffs;
  }

  if (actionName === 'task.save') {
    const next = preparedInput.task as TaskItem | undefined;
    if (!next) return diffs;
    const existing = state.tasks.find((t) => t.id === next.id);
    if (!existing) return diffs;
    pushIfOverwritesNonEmpty(diffs, 'title', 'Title', existing.title, next.title);
    pushIfOverwritesNonEmpty(diffs, 'courseId', 'Course', existing.courseId, next.courseId);
    pushIfOverwritesNonEmpty(diffs, 'subjectLabel', 'Subject', existing.subjectLabel, next.subjectLabel);
    pushIfOverwritesNonEmpty(diffs, 'dueAtUtc', 'Due date', existing.dueAtUtc, next.dueAtUtc);
    pushIfOverwritesNonEmpty(diffs, 'weightPct', 'Weight %', existing.weightPct, next.weightPct);
    pushIfOverwritesNonEmpty(diffs, 'effort', 'Effort', existing.effort, next.effort);
    if (existing.completed === true && next.completed === false) {
      diffs.push({ field: 'completed', label: 'Status', oldValue: 'Completed', newValue: 'Pending' });
    }
    return diffs;
  }

  if (actionName === 'course.updateContact') {
    const courseId = typeof preparedInput.courseId === 'string' ? preparedInput.courseId : '';
    const existing = state.courses.find((c) => c.id === courseId);
    if (!existing) return diffs;
    const contactFields: Array<[keyof typeof existing, string]> = [
      ['professor', 'Professor'],
      ['professorEmail', 'Professor email'],
      ['professorPhone', 'Professor phone'],
      ['officeHours', 'Office hours'],
      ['emailSubjectTemplate', 'Email subject template'],
      ['location', 'Location'],
      ['mapsQuery', 'Maps query'],
    ];
    for (const [key, label] of contactFields) {
      if (preparedInput[key as string] !== undefined) {
        pushIfOverwritesNonEmpty(diffs, String(key), label, existing[key], preparedInput[key as string]);
      }
    }
    return diffs;
  }

  if (actionName === 'courseGrade.save') {
    const next = preparedInput.record as CourseGradeRecord | undefined;
    if (!next) return diffs;
    const existing = (state.courseGrades ?? []).find(
      (r) => r.courseId === next.courseId || r.id === next.id
    );
    if (!existing) return diffs;
    pushIfOverwritesNonEmpty(diffs, 'credits', 'Credits', existing.credits, next.credits);
    pushIfOverwritesNonEmpty(diffs, 'targetPct', 'Target %', existing.targetPct, next.targetPct);
    for (const oldComp of existing.components) {
      const nextComp = next.components.find(
        (c) => c.id === oldComp.id || c.name.toLowerCase() === oldComp.name.toLowerCase()
      );
      if (!nextComp) {
        diffs.push({
          field: `component:${oldComp.name}`,
          label: `${oldComp.name} component`,
          oldValue: `${oldComp.score ?? 'ungraded'}/${oldComp.maxScore} (${oldComp.weightPct}%)`,
          newValue: '(removed)',
        });
        continue;
      }
      if (oldComp.score !== null && oldComp.score !== undefined && nextComp.score !== oldComp.score) {
        diffs.push({
          field: `component:${oldComp.name}:score`,
          label: `${oldComp.name} score`,
          oldValue: `${oldComp.score}/${oldComp.maxScore}`,
          newValue: `${nextComp.score ?? 'ungraded'}/${nextComp.maxScore}`,
        });
      }
      if (oldComp.maxScore !== nextComp.maxScore) {
        diffs.push({
          field: `component:${oldComp.name}:maxScore`,
          label: `${oldComp.name} max score`,
          oldValue: String(oldComp.maxScore),
          newValue: String(nextComp.maxScore),
        });
      }
      if (oldComp.weightPct !== nextComp.weightPct) {
        diffs.push({
          field: `component:${oldComp.name}:weightPct`,
          label: `${oldComp.name} weight %`,
          oldValue: `${oldComp.weightPct}%`,
          newValue: `${nextComp.weightPct}%`,
        });
      }
    }
    return diffs;
  }

  if (actionName === 'billSplit.savePerson') {
    const next = preparedInput.person as SplitPerson | undefined;
    if (!next) return diffs;
    const existing = (state.splitPeople ?? []).find((p) => p.id === next.id);
    if (!existing) return diffs;
    pushIfOverwritesNonEmpty(diffs, 'name', 'Name', existing.name, next.name);
    pushIfOverwritesNonEmpty(diffs, 'upiId', 'UPI ID', existing.upiId, next.upiId);
    pushIfOverwritesNonEmpty(diffs, 'notes', 'Notes', existing.notes, next.notes);
    return diffs;
  }

  if (actionName === 'billSplit.saveExpense') {
    const next = preparedInput.expense as SplitExpense | undefined;
    if (!next) return diffs;
    const existing = (state.splitExpenses ?? []).find((e) => e.id === next.id);
    if (!existing) return diffs;
    pushIfOverwritesNonEmpty(diffs, 'title', 'Title', existing.title, next.title);
    pushIfOverwritesNonEmpty(diffs, 'totalPaise', 'Total (INR)', (existing.totalPaise / 100).toFixed(2), (next.totalPaise / 100).toFixed(2));
    pushIfOverwritesNonEmpty(diffs, 'paidByPersonId', 'Paid by', existing.paidByPersonId, next.paidByPersonId);
    return diffs;
  }

  return diffs;
}

/**
 * Core S3b Voice Command Execution Engine:
 * - Enforces allowlist & max 5 calls per utterance
 * - Fuzzy-resolves course/task/habit references & rejects unknown IDs
 * - Surfaces choice chips when ambiguous
 * - Surfaces 1-tap confirmation for confirm-level actions (`task.delete`) or bulk > 3 items
 * - Surfaces editable review card on low confidence
 * - Runs read-only queries directly into Answer Cards (no mutation, no undo)
 * - Runs safe/undoable actions sequentially with early stop on failure & full undo tracking
 */
export async function executeVoiceCommandPlan(
  plan: VoiceCommandPlan,
  deps: {
    getState: () => CadenceStateSnapshot;
    dispatcher: ActionDispatcherInstance;
  },
  options: VoiceExecuteOptions = {}
): Promise<VoiceExecutionResult> {
  const now = options.now ?? new Date();
  const overrides = options.overrideSelections ?? {};
  const transcript = plan.transcript ?? '';

  if (!Array.isArray(plan.calls) || plan.calls.length === 0) {
    return {
      status: 'rejected',
      transcript,
      error: plan.assistantNote || 'No actionable Cadence command was detected. Try rephrasing.',
    };
  }

  if (plan.calls.length > MAX_VOICE_CALLS_PER_UTTERANCE) {
    return {
      status: 'rejected',
      transcript,
      error: `Too many commands in one request (${plan.calls.length}). Maximum is ${MAX_VOICE_CALLS_PER_UTTERANCE} calls per utterance.`,
    };
  }

  const state = deps.getState();
  const preparedCalls: PreparedCall[] = [];

  // Phase 1: Pre-flight validation, allowlist enforcement & entity resolution (before any mutation)
  for (let i = 0; i < plan.calls.length; i++) {
    const call = plan.calls[i];
    const prep = prepareCall(call, i, state, overrides, now);
    if (!prep.ok) {
      if (prep.kind === 'disambiguation') {
        return {
          status: 'needs_disambiguation',
          transcript,
          disambiguation: prep.disambiguation,
          plan,
        };
      }
      return {
        status: 'rejected',
        transcript,
        error: prep.error,
        failedStep: {
          callIndex: i,
          callId: call.id,
          toolName: call.toolName,
          error: prep.error,
        },
      };
    }
    preparedCalls.push(prep.prepared);
  }

  const actionCalls = preparedCalls.filter(
    (c): c is Extract<PreparedCall, { kind: 'action' }> => c.kind === 'action'
  );

  const hasConfirmAction = actionCalls.some((a) => a.policy === 'confirm');
  const totalAffectedItems = actionCalls.reduce((sum, a) => sum + a.affectedItemCount, 0);
  const isBulkOverLimit = totalAffectedItems > BULK_CONFIRM_THRESHOLD;
  const hasOverwriteDiffs = actionCalls.some((a) => a.overwriteDiffs.length > 0);

  // Phase 2: Confirmation & Low-Confidence Gates.
  // Pending previews are built once -- needed by both the review and confirmation screens.
  const pendingActions: VoicePendingActionPreview[] = actionCalls.map((a) => ({
    callIndex: a.callIndex,
    callId: a.callId,
    toolName: a.toolName,
    actionName: a.actionName,
    policy: a.policy,
    summary: a.summary,
    preparedInput: a.preparedInput,
    editableArgs: a.editableArgs,
    confidence: a.confidence,
    affectedItemCount: a.affectedItemCount,
    ...(a.overwriteDiffs.length > 0 ? { overwriteDiffs: a.overwriteDiffs } : {}),
    ...(a.policy === 'confirm'
      ? { confirmationKind: 'destructive' as const }
      : a.overwriteDiffs.length > 0
        ? { confirmationKind: 'overwrite' as const }
        : isBulkOverLimit
          ? { confirmationKind: 'bulk' as const }
          : {}),
  }));

  // Low-confidence review is ALWAYS enforced: confirmedByUser cannot bypass it.
  const overallLow =
    typeof plan.overallConfidence === 'number' && plan.overallConfidence < LOW_CONFIDENCE_THRESHOLD;
  const anyCallLow = actionCalls.some((a) => a.confidence < LOW_CONFIDENCE_THRESHOLD);
  if (overallLow || anyCallLow) {
    const reviewConfidence = typeof plan.overallConfidence === 'number'
      ? plan.overallConfidence
      : Math.min(...actionCalls.map((a) => a.confidence));
    return {
      status: 'needs_review',
      transcript,
      reason: 'Low confidence match -- review or edit details before applying.',
      confidence: Math.round(reviewConfidence * 100),
      pendingActions,
      plan,
    };
  }

  // Confirmation gate -- skipped only after explicit user tap (confirmedByUser).
  if (!options.confirmedByUser && actionCalls.length > 0) {
    if (hasConfirmAction || isBulkOverLimit || hasOverwriteDiffs) {
      const firstOverwrite = actionCalls.find((a) => a.overwriteDiffs.length > 0);
      const diffPreview = firstOverwrite
        ? firstOverwrite.overwriteDiffs
            .slice(0, 2)
            .map((d) => `${d.label}: ${d.oldValue} -> ${d.newValue}`)
            .join("; ")
        : "";
      const reason = hasConfirmAction
        ? 'This command deletes data and needs your confirmation.'
        : hasOverwriteDiffs
          ? `This update replaces existing values (${diffPreview}). Confirm with one tap.`
          : `This bulk change affects ${totalAffectedItems} items (more than ${BULK_CONFIRM_THRESHOLD}). Confirm with one tap.`;
      return {
        status: 'needs_confirmation',
        transcript,
        reason,
        pendingActions,
        plan,
      };
    }
  }

  // Phase 3: Sequential Execution with Early Stop on Failure
  const completedSteps: VoiceExecutedStep[] = [];
  const answerCards: VoiceAnswerCard[] = [];
  const undoEntryIds: string[] = [];

  for (let i = 0; i < preparedCalls.length; i++) {
    const step = preparedCalls[i];
    if (step.kind === 'query') {
      const latestState = deps.getState();
      const queryDef = QUERY_REGISTRY[step.queryName];
      const result = queryDef.execute(latestState, step.args, now);
      const card = formatQueryResultAsAnswerCard(
        step.queryName,
        result,
        latestState.profile.timeZone || 'Asia/Kolkata'
      );
      answerCards.push(card);
      completedSteps.push({
        callIndex: step.callIndex,
        callId: step.callId,
        toolName: step.toolName,
        kind: 'query',
        queryName: step.queryName,
        summary: `${card.title}: ${card.headline}`,
      });
      continue;
    }

    let dispatchResult: Awaited<ReturnType<ActionDispatcherInstance['dispatch']>>;
    try {
      dispatchResult = await deps.dispatcher.dispatch(step.actionName, step.preparedInput as never);
    } catch (err) {
      dispatchResult = {
        ok: false,
        actionName: step.actionName,
        error: err instanceof Error ? err.message : 'Action execution failed.',
      };
    }
    if (!dispatchResult.ok) {
      const skippedSteps = preparedCalls.slice(i + 1).map((s) => ({
        callIndex: s.callIndex,
        callId: s.callId,
        toolName: s.toolName,
      }));
      const failedStep: VoiceFailedStep = {
        callIndex: step.callIndex,
        callId: step.callId,
        toolName: step.toolName,
        error: dispatchResult.error,
      };
      // PR 4.2: auto-rollback completed steps on partial failure (LIFO).
      const rollbackErrors: string[] = [];
      for (let j = completedSteps.length - 1; j >= 0; j--) {
        const undoId = completedSteps[j].undoEntryId;
        if (!undoId) continue;
        try {
          await deps.dispatcher.undoById(undoId);
        } catch (err) {
          rollbackErrors.push(
            `rollback failed for ${completedSteps[j].actionName}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
      if (completedSteps.length > 0) {
        return {
          status: 'partial',
          transcript,
          summary: `Completed ${completedSteps.length} of ${preparedCalls.length} steps before stopping: ${dispatchResult.error}`,
          completedSteps,
          failedStep,
          skippedSteps,
          answerCards,
          undoEntryIds: [],
          ...(rollbackErrors.length > 0 ? { rollbackErrors } : {}),
        };
      }
      return {
        status: 'rejected',
        transcript,
        error: dispatchResult.error,
        failedStep,
        ...(rollbackErrors.length > 0 ? { rollbackErrors } : {}),
      };
    }

    undoEntryIds.push(dispatchResult.undoEntryId);
    completedSteps.push({
      callIndex: step.callIndex,
      callId: step.callId,
      toolName: step.toolName,
      kind: 'action',
      actionName: step.actionName,
      summary: dispatchResult.summary,
      undoEntryId: dispatchResult.undoEntryId,
    });
  }

  if (actionCalls.length === 0) {
    return {
      status: 'answered',
      transcript,
      answerCards,
      completedSteps,
      undoEntryIds: [],
    };
  }

  const actionSummaries = completedSteps
    .filter((s) => s.kind === 'action')
    .map((s) => s.summary)
    .join(' · ');

  return {
    status: 'executed',
    transcript,
    summary: actionSummaries,
    toastMessage: `Done: ${actionSummaries}`,
    completedSteps,
    answerCards,
    undoEntryIds,
  };
}
