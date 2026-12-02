import { ACTION_REGISTRY, type createActionDispatcher } from '../actions/registry';
import { QUERY_REGISTRY, type QueryName } from '../actions/queries';
import type { ActionName, CadenceStateSnapshot } from '../actions/types';
import { dayOfWeekForLocalDate, getLocalDateParts, localWallClockToUtcIso } from '../lib/dates';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type PaymentItem,
  type TaskEffort,
  type TaskItem,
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
    }
  | {
      status: 'rejected';
      transcript: string;
      error: string;
      failedStep?: VoiceFailedStep;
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
  for (const dateField of ['dateLocal', 'startDate', 'endDate'] as const) {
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
      const amount = Number(preparedInput.amountInr ?? preparedInput.amount);
      const merchant = typeof preparedInput.merchant === 'string' ? preparedInput.merchant.trim() : '';
      if (!Number.isFinite(amount) || amount <= 0 || !merchant) {
        return {
          ok: false,
          kind: 'error',
          error: 'payment.save requires a positive amountInr and merchant.',
        };
      }
      const rawCat = typeof preparedInput.category === 'string' ? preparedInput.category.toLowerCase() : 'other';
      const category = ALLOWED_PAYMENT_CATEGORIES.has(rawCat) ? rawCat : 'other';
      const dateStr = typeof preparedInput.dateLocal === 'string' ? preparedInput.dateLocal : todayLocal;
      const paymentDoc: PaymentItem = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: `pay_voice_${now.getTime()}_${callIndex}`,
        amount,
        currency: 'INR',
        merchant,
        category,
        paymentMethod: 'UPI',
        timestampUtc: localWallClockToUtcIso(dateStr, '12:00', tz),
        notes: typeof preparedInput.note === 'string' ? preparedInput.note.trim() : undefined,
        source: 'manual',
        schemaVersion: SCHEMA_VERSION,
      };
      preparedInput = { payment: paymentDoc };
    }
  } else if (actionName === 'academicEvent.save') {
    if (!preparedInput.event || typeof preparedInput.event !== 'object') {
      const title = typeof preparedInput.title === 'string' ? preparedInput.title.trim() : '';
      const startDate = typeof preparedInput.startDate === 'string' ? preparedInput.startDate : '';
      if (!title || !startDate) {
        return {
          ok: false,
          kind: 'error',
          error: 'academicEvent.save requires title and startDate.',
        };
      }
      let courseId: string | undefined;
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
          : undefined;
      const evType =
        typeof preparedInput.type === 'string' &&
        ['holiday', 'exam', 'exam_week', 'academic_milestone', 'campus_event', 'personal'].includes(
          preparedInput.type
        )
          ? (preparedInput.type as AcademicEvent['type'])
          : 'exam';

      const eventDoc: AcademicEvent = {
        ownerId: state.ownerId || state.profile.ownerId,
        id: `ae_voice_${now.getTime()}_${callIndex}`,
        type: evType,
        title,
        startDate,
        endDate: typeof preparedInput.endDate === 'string' ? preparedInput.endDate : startDate,
        allDay: !startTimeLocal,
        courseId,
        startTimeLocal,
        room: typeof preparedInput.room === 'string' ? preparedInput.room.trim() : undefined,
        source: 'voice',
        confidence: 'high',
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
    },
  };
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

  // Phase 2: Confirmation & Low-Confidence Gates (skipped only after explicit user tap)
  if (!options.confirmedByUser && actionCalls.length > 0) {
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
    }));

    const hasConfirmAction = actionCalls.some((a) => a.policy === 'confirm');
    const totalAffectedItems = actionCalls.reduce((sum, a) => sum + a.affectedItemCount, 0);
    const isBulkOverLimit = totalAffectedItems > BULK_CONFIRM_THRESHOLD;

    if (hasConfirmAction || isBulkOverLimit) {
      const reason = hasConfirmAction
        ? 'This command deletes data and needs your confirmation.'
        : `This bulk change affects ${totalAffectedItems} items (more than ${BULK_CONFIRM_THRESHOLD}). Confirm with one tap.`;
      return {
        status: 'needs_confirmation',
        transcript,
        reason,
        pendingActions,
        plan,
      };
    }

    const overallLow =
      typeof plan.overallConfidence === 'number' && plan.overallConfidence < LOW_CONFIDENCE_THRESHOLD;
    const anyCallLow = actionCalls.some((a) => a.confidence < LOW_CONFIDENCE_THRESHOLD);
    if (overallLow || anyCallLow) {
      return {
        status: 'needs_review',
        transcript,
        reason: 'Low confidence match — review or edit details before applying.',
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
      if (completedSteps.length > 0) {
        return {
          status: 'partial',
          transcript,
          summary: `Completed ${completedSteps.length} of ${preparedCalls.length} steps before stopping: ${dispatchResult.error}`,
          completedSteps,
          failedStep,
          skippedSteps,
          answerCards,
          undoEntryIds,
        };
      }
      return {
        status: 'rejected',
        transcript,
        error: dispatchResult.error,
        failedStep,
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
