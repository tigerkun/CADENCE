import { z } from 'zod';
import { addDaysToLocalDate } from './dates';
import {
  findStudyFreeGapsForDate,
  minutesToTimeLocal,
  type FreeStudyGap,
} from './studyPlanner';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
  type AttendanceLog,
  type Course,
  type DayOrderOverride,
  type ExamPrepPlan,
  type ExamPrepTopic,
  type GoogleCalendarEvent,
  type GymDay,
  type MessSchedule,
  type StudyBlock,
  type TopicConfidence,
} from '../types/cadence';

export const SyllabusTopicsResponseSchema = z.object({
  topics: z
    .array(
      z
        .object({
          title: z.string().min(1).max(160),
          confidence: z.enum(['low', 'medium', 'high']).optional(),
          suggestedConfidence: z.enum(['low', 'medium', 'high']).optional(),
        })
        .transform((t) => {
          const resolved: TopicConfidence = t.confidence ?? t.suggestedConfidence ?? 'medium';
          return {
            title: t.title,
            confidence: resolved,
            suggestedConfidence: resolved,
          };
        })
    )
    .min(1)
    .max(40),
  notes: z.string().max(400).optional(),
});

export type SyllabusTopicsResponse = z.infer<typeof SyllabusTopicsResponseSchema>;

function daysBetweenLocal(fromLocal: string, toLocal: string): number {
  const [fy, fm, fd] = fromLocal.split('-').map(Number);
  const [ty, tm, td] = toLocal.split('-').map(Number);
  if (!Number.isFinite(fy) || !Number.isFinite(ty)) return 0;
  return Math.round(
    (Date.UTC(ty, (tm || 1) - 1, td || 1) - Date.UTC(fy, (fm || 1) - 1, fd || 1)) / 86_400_000
  );
}

function formatCountdownLabel(daysUntilExam: number): string {
  if (daysUntilExam < 0) return `${Math.abs(daysUntilExam)}d ago`;
  if (daysUntilExam === 0) return 'Exam today';
  if (daysUntilExam === 1) return 'Tomorrow (1d left)';
  return `${daysUntilExam}d left`;
}

export interface ExamPrepProgress {
  examEventId: string;
  examTitle: string;
  examDateLocal: string;
  daysUntilExam: number;
  countdownLabel: string;
  totalTopics: number;
  doneTopics: number;
  progressPct: number;
  weakCount: number;
  weakTopics: number;
  lowConfidenceCount: number;
  mediumCount: number;
  highCount: number;
}

export type ExamPrepProgressSummary = ExamPrepProgress;

export function computeExamPrepProgress(
  examEvent: AcademicEvent,
  plan: ExamPrepPlan | undefined,
  todayLocal: string
): ExamPrepProgress;
export function computeExamPrepProgress(
  plan: ExamPrepPlan | undefined,
  examOrDate: AcademicEvent | string,
  todayLocal: string
): ExamPrepProgress;
export function computeExamPrepProgress(
  first: AcademicEvent | ExamPrepPlan | undefined,
  second: ExamPrepPlan | AcademicEvent | string | undefined,
  todayLocal: string
): ExamPrepProgress {
  let examEventId = '';
  let examTitle = 'Exam';
  let examDateLocal = todayLocal;
  let plan: ExamPrepPlan | undefined;

  if (first && typeof first === 'object' && 'startDate' in first) {
    examEventId = first.id;
    examTitle = first.title;
    examDateLocal = first.startDate;
    plan = second as ExamPrepPlan | undefined;
  } else {
    plan = first as ExamPrepPlan | undefined;
    if (typeof second === 'string') {
      examDateLocal = second;
      examEventId = plan?.examEventId ?? '';
    } else if (second && typeof second === 'object' && 'startDate' in second) {
      examEventId = second.id;
      examTitle = second.title;
      examDateLocal = second.startDate;
    }
  }

  const topics = plan?.topics ?? [];
  const totalTopics = topics.length;
  const doneTopics = topics.filter((t) => t.done).length;
  const weakCount = topics.filter((t) => t.confidence === 'low').length;
  const mediumCount = topics.filter((t) => t.confidence === 'medium').length;
  const highCount = topics.filter((t) => t.confidence === 'high').length;
  const daysUntilExam = daysBetweenLocal(todayLocal, examDateLocal);

  return {
    examEventId,
    examTitle,
    examDateLocal,
    daysUntilExam,
    countdownLabel: formatCountdownLabel(daysUntilExam),
    totalTopics,
    doneTopics,
    progressPct: totalTopics > 0 ? Math.round((doneTopics / totalTopics) * 100) : 0,
    weakCount,
    weakTopics: weakCount,
    lowConfidenceCount: weakCount,
    mediumCount,
    highCount,
  };
}

export interface RevisionSessionItem {
  id: string;
  sessionKey: string;
  examEventId: string;
  courseId?: string;
  dateLocal: string;
  startLocal: string;
  endLocal: string;
  durationMinutes: number;
  topicId: string;
  topicTitle: string;
  passType: 'first_pass' | 'weak_repeat' | 'final_review';
  pass: 'first_pass' | 'weak_repeat' | 'final_review';
  confidence: TopicConfidence;
}

export interface ExamRevisionScheduleResult {
  examEventId: string;
  daysUntilExam: number;
  sessions: RevisionSessionItem[];
  unscheduledTopics: Array<{ topicId: string; topicTitle: string; passType: RevisionSessionItem['passType'] }>;
  noGapFallbackMessage: string | null;
  fallbackMessage: string | null;
  warning: string | null;
}

export interface GenerateExamRevisionScheduleParams {
  examEvent?: AcademicEvent;
  exam?: AcademicEvent;
  plan: ExamPrepPlan;
  todayLocal: string;
  freeGapsByDate?: Record<string, FreeStudyGap[]>;
  sessionMinutes?: number;
  // Optional schedule inputs used to compute freeGapsByDate automatically when omitted
  courses?: Course[];
  term?: AcademicTerm;
  academicEvents?: AcademicEvent[];
  dayOrderOverrides?: DayOrderOverride[];
  attendanceLogs?: AttendanceLog[];
  messSchedule?: MessSchedule;
  gymDays?: GymDay[];
  calendarEvents?: GoogleCalendarEvent[];
  acceptedStudyBlocks?: StudyBlock[];
  existingStudyBlocks?: StudyBlock[];
  walkTimeMinutes?: number;
  wakeTimeLocal?: string;
  sleepTimeLocal?: string;
  timeZone?: string;
  now?: Date;
}

/**
 * Deterministic backward revision scheduler from exam date into available free gaps:
 * 1. Reserves the last 2–3 days before the exam for a final review pass (prioritizing weak/low-confidence topics first).
 * 2. Allocates first pass over all incomplete topics across earlier days, repeating weak topics.
 * 3. Returns an explicit `noGapFallbackMessage` + `unscheduledTopics` list if free gaps are insufficient.
 */
export function generateExamRevisionSchedule(
  params: GenerateExamRevisionScheduleParams
): ExamRevisionScheduleResult {
  const examEvent = params.examEvent ?? params.exam;
  const { plan, todayLocal } = params;
  const blockMin = Math.max(45, Math.min(90, params.sessionMinutes ?? 45));

  if (!examEvent) {
    const msg = 'No exam event selected.';
    return {
      examEventId: plan.examEventId,
      daysUntilExam: 0,
      sessions: [],
      unscheduledTopics: [],
      noGapFallbackMessage: msg,
      fallbackMessage: msg,
      warning: msg,
    };
  }

  const daysUntilExam = daysBetweenLocal(todayLocal, examEvent.startDate);

  if (daysUntilExam <= 0 || plan.topics.length === 0) {
    const msg =
      plan.topics.length === 0
        ? 'Add at least one syllabus topic to build a revision schedule.'
        : 'Exam date has already arrived or passed; review weak topics manually.';
    return {
      examEventId: examEvent.id,
      daysUntilExam,
      sessions: [],
      unscheduledTopics: [],
      noGapFallbackMessage: msg,
      fallbackMessage: msg,
      warning: msg,
    };
  }

  // Build ordered list of study dates from todayLocal up to examDate - 1 (cap at 30 days)
  const studyDates: string[] = [];
  const cappedDays = Math.min(daysUntilExam, 30);
  const startOffset = daysUntilExam - cappedDays;
  for (let d = startOffset; d < daysUntilExam; d++) {
    studyDates.push(addDaysToLocalDate(todayLocal, d));
  }

  // Compute freeGapsByDate on demand if caller passed schedule inputs instead of precomputed map
  let freeGapsByDate: Record<string, FreeStudyGap[]> = params.freeGapsByDate ?? {};
  if (!params.freeGapsByDate && params.term && params.messSchedule) {
    freeGapsByDate = {};
    const existingBlocks = params.existingStudyBlocks ?? params.acceptedStudyBlocks ?? [];
    for (const d of studyDates) {
      freeGapsByDate[d] = findStudyFreeGapsForDate({
        dateLocal: d,
        courses: params.courses ?? [],
        term: params.term,
        academicEvents: params.academicEvents ?? [examEvent],
        dayOrderOverrides: params.dayOrderOverrides ?? [],
        attendanceLogs: params.attendanceLogs ?? [],
        messSchedule: params.messSchedule,
        gymDays: params.gymDays ?? [],
        calendarEvents: params.calendarEvents ?? [],
        existingStudyBlocks: existingBlocks,
        walkTimeMinutes: params.walkTimeMinutes ?? 10,
        wakeTimeLocal: params.wakeTimeLocal ?? '07:00',
        sleepTimeLocal: params.sleepTimeLocal ?? '23:00',
        timeZone: params.timeZone ?? 'Asia/Kolkata',
        now: params.now ?? new Date(),
      });
    }
  }

  // Last 2–3 days before exam are the final review window
  const reviewWindowDays = Math.min(studyDates.length, daysUntilExam >= 4 ? 3 : Math.min(2, studyDates.length));
  const reviewDates = studyDates.slice(studyDates.length - reviewWindowDays);
  const firstPassDates = studyDates.slice(0, studyDates.length - reviewWindowDays);

  // Clone mutable gap slots per date
  const mutableGaps = new Map<string, Array<{ startMin: number; endMin: number; cursor: number }>>();
  for (const d of studyDates) {
    mutableGaps.set(
      d,
      (freeGapsByDate[d] ?? []).map((g) => ({
        startMin: g.startMin,
        endMin: g.endMin,
        cursor: g.startMin,
      }))
    );
  }

  const allocateOnDates = (
    dates: string[],
    topic: ExamPrepTopic,
    passType: RevisionSessionItem['passType'],
    seqIndex: number
  ): RevisionSessionItem | null => {
    for (const dateLocal of dates) {
      const gaps = mutableGaps.get(dateLocal) ?? [];
      for (const gap of gaps) {
        if (gap.endMin - gap.cursor >= blockMin) {
          const startMin = gap.cursor;
          const endMin = startMin + blockMin;
          gap.cursor = endMin + 10;
          const id = `rev_${examEvent.id}_${topic.id}_${passType}_${seqIndex}`;
          return {
            id,
            sessionKey: id,
            examEventId: examEvent.id,
            courseId: examEvent.courseId ?? plan.courseId,
            dateLocal,
            startLocal: minutesToTimeLocal(startMin),
            endLocal: minutesToTimeLocal(endMin),
            durationMinutes: blockMin,
            topicId: topic.id,
            topicTitle: topic.title,
            passType,
            pass: passType,
            confidence: topic.confidence,
          };
        }
      }
    }
    return null;
  };

  // Priority order: low confidence first, then medium, then high
  const confRank: Record<TopicConfidence, number> = { low: 0, medium: 1, high: 2 };
  const incompleteTopics = [...plan.topics]
    .filter((t) => !t.done)
    .sort((a, b) => confRank[a.confidence] - confRank[b.confidence]);
  const weakTopics = [...plan.topics].filter((t) => t.confidence === 'low');

  const sessions: RevisionSessionItem[] = [];
  const unscheduled: ExamRevisionScheduleResult['unscheduledTopics'] = [];
  let seq = 0;

  // Step 1: First pass over all incomplete topics (earlier dates first, falling back to review dates if needed)
  const firstPassPool = firstPassDates.length > 0 ? [...firstPassDates, ...reviewDates] : [...reviewDates];
  for (const topic of incompleteTopics) {
    const slot = allocateOnDates(firstPassPool, topic, 'first_pass', seq++);
    if (slot) sessions.push(slot);
    else unscheduled.push({ topicId: topic.id, topicTitle: topic.title, passType: 'first_pass' });
  }

  // Step 2: Final review pass in last 2-3 days (worked backward from examDate - 1, weak topics first)
  const reviewTopics = [...plan.topics].sort((a, b) => confRank[a.confidence] - confRank[b.confidence]);
  const reviewDatesReversed = [...reviewDates].reverse();
  for (const topic of reviewTopics) {
    const slot = allocateOnDates(reviewDatesReversed, topic, 'final_review', seq++);
    if (slot) sessions.push(slot);
    else unscheduled.push({ topicId: topic.id, topicTitle: topic.title, passType: 'final_review' });
  }

  // Step 3: Extra repeat pass for weak (low-confidence) topics
  for (const topic of weakTopics) {
    const slot = allocateOnDates(studyDates, topic, 'weak_repeat', seq++);
    if (slot) sessions.push(slot);
    else unscheduled.push({ topicId: topic.id, topicTitle: topic.title, passType: 'weak_repeat' });
  }

  sessions.sort(
    (a, b) => a.dateLocal.localeCompare(b.dateLocal) || a.startLocal.localeCompare(b.startLocal)
  );

  let noGapFallbackMessage: string | null = null;
  if (sessions.length === 0 && unscheduled.length > 0) {
    noGapFallbackMessage = `No >= ${blockMin}-minute free gaps found before ${examEvent.startDate}. Expand wake/sleep hours in Settings or study ${unscheduled.length} pending revision items manually.`;
  } else if (unscheduled.length > 0) {
    noGapFallbackMessage = `Scheduled ${sessions.length} revision session(s); ${unscheduled.length} overflow item(s) had no remaining free gap before ${examEvent.startDate}.`;
  }

  return {
    examEventId: examEvent.id,
    daysUntilExam,
    sessions,
    unscheduledTopics: unscheduled,
    noGapFallbackMessage,
    fallbackMessage: noGapFallbackMessage,
    warning: noGapFallbackMessage,
  };
}

export function revisionSessionToStudyBlock(
  session: RevisionSessionItem,
  examTitleOrEvent: string | AcademicEvent,
  ownerId: string,
  nowIso = new Date().toISOString()
): StudyBlock {
  const examTitle = typeof examTitleOrEvent === 'string' ? examTitleOrEvent : examTitleOrEvent.title;
  const passLabel =
    session.passType === 'final_review'
      ? 'Final Review'
      : session.passType === 'weak_repeat'
      ? 'Weak Topic Repeat'
      : 'First Pass';
  return {
    ownerId,
    id: `sb_exam_${session.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36)}`,
    dateLocal: session.dateLocal,
    startLocal: session.startLocal,
    endLocal: session.endLocal,
    durationMinutes: session.durationMinutes,
    courseId: session.courseId,
    title: `${examTitle}: ${session.topicTitle} (${passLabel})`,
    source: 'exam_prep',
    status: 'accepted',
    updatedAtUtc: nowIso,
    schemaVersion: SCHEMA_VERSION,
  };
}
