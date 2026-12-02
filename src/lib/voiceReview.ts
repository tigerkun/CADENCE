import {
  getLocalDateParts,
  localWallClockToUtcIso,
  resolveRelativeDateExpression,
} from './dates';
import type {
  Course,
  ExtractedTaskCandidate,
  TaskEffort,
} from '../types/cadence';

export interface EditableReviewItem {
  id: string;
  title: string;
  courseId: string;
  subjectHint: string;
  needsSubjectConfirmation: boolean;
  ambiguousCourseIds: string[];
  dateLocal: string;
  timeLocal: string;
  hasDueTime: boolean;
  rejectedPastError: string | null;
  weightPct: string; // "" for null, "0" for 0%
  effort: TaskEffort;
  subtasks: string[];
  isExam: boolean;
  examRoom: string;
  addCalendarAlert: boolean;
  reminderDateLocal: string;
  reminderTimeLocal: string;
  alertMinutesBefore: number;
  selected: boolean;
}

export interface CourseMatchResult {
  courseId: string;
  needsSubjectConfirmation: boolean;
  ambiguousCourseIds: string[];
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function buildAcronyms(name: string): string[] {
  const stopWords = new Set(['and', 'of', 'for', 'in', 'to', 'the', 'a', 'an', 'lab', 'laboratory']);
  const words = normalizeToken(name)
    .split(/\s+/)
    .filter((w) => w.length > 0 && !stopWords.has(w));
  const standard = words.map((w) => w[0]).join('');
  const compound = words
    .map((w) => {
      if (w === 'database' || w === 'databases') return 'db';
      if (w === 'microprocessor' || w === 'microprocessors') return 'mp';
      if (w === 'microcontroller' || w === 'microcontrollers') return 'mc';
      return w[0];
    })
    .join('');
  return Array.from(new Set([standard, compound].filter((a) => a.length >= 2)));
}

/**
 * Deterministic client-side course linker + ambiguity detector.
 * - Exact valid courseId or preselected contextCourseId links directly.
 * - Otherwise scores courses against `subjectHint` + `title` using course code,
 *   full name, acronym (e.g. "DBMS" -> "Database Management Systems"), and professor name.
 * - If 2+ courses tie or match closely (e.g. "lab" matching both DBMS Lab and OS Lab),
 *   returns `courseId: ''`, `needsSubjectConfirmation: true`, and `ambiguousCourseIds`.
 */
export function resolveVoiceCourseMatch(
  candidate: Pick<ExtractedTaskCandidate, 'courseId' | 'subjectHint' | 'title' | 'needsSubjectConfirmation'>,
  courses: Course[],
  contextCourseId: string | null = null
): CourseMatchResult {
  if (candidate.courseId && courses.some((c) => c.id === candidate.courseId)) {
    return {
      courseId: candidate.courseId,
      needsSubjectConfirmation: false,
      ambiguousCourseIds: [],
    };
  }

  if (contextCourseId && courses.some((c) => c.id === contextCourseId)) {
    return {
      courseId: contextCourseId,
      needsSubjectConfirmation: false,
      ambiguousCourseIds: [],
    };
  }

  const hintRaw = (candidate.subjectHint || '').trim();
  const haystack = normalizeToken(`${hintRaw} ${candidate.title || ''}`);
  if (!haystack || courses.length === 0) {
    return {
      courseId: '',
      needsSubjectConfirmation: true,
      ambiguousCourseIds: [],
    };
  }

  const tokens = new Set(haystack.split(/\s+/).filter(Boolean));
  const hintNorm = normalizeToken(hintRaw);
  const scored: Array<{ courseId: string; score: number }> = [];

  for (const course of courses) {
    let score = 0;
    const codeNorm = normalizeToken(course.code);
    const codeCompact = codeNorm.replace(/\s+/g, '');
    const nameNorm = normalizeToken(course.name);
    const profNorm = normalizeToken(course.professor || '');
    const acronyms = buildAcronyms(course.name);
    const compactHaystack = haystack.replace(/\s+/g, '');

    if (codeCompact && (tokens.has(codeCompact) || compactHaystack.includes(codeCompact))) {
      score += 100;
    }
    if (hintNorm && (nameNorm === hintNorm || codeNorm === hintNorm)) {
      score += 90;
    }
    if (nameNorm.length >= 4 && haystack.includes(nameNorm)) {
      score += 75;
    }
    if (acronyms.some((ac) => tokens.has(ac) || (hintNorm && hintNorm === ac))) {
      score += 60;
    }
    // Partial meaningful name words (e.g. "algorithms", "database", "dbms", "os", "operating", "probability")
    const nameWords = nameNorm.split(/\s+/).filter((w) => w.length >= 2);
    let matchedWords = 0;
    for (const w of nameWords) {
      if (w === 'lab' || w === 'laboratory') continue;
      if (tokens.has(w)) matchedWords += 1;
    }
    if (matchedWords > 0) {
      score += matchedWords * 35;
    }
    if (tokens.has('lab') && nameNorm.includes('lab')) {
      score += 15;
    }
    if (profNorm) {
      const profParts = profNorm.split(/\s+/).filter((p) => p.length >= 3 && p !== 'prof' && p !== 'dr');
      if (profParts.some((p) => tokens.has(p))) {
        score += 45;
      }
    }

    if (score > 0) {
      scored.push({ courseId: course.id, score });
    }
  }

  if (scored.length === 0) {
    return {
      courseId: '',
      needsSubjectConfirmation: true,
      ambiguousCourseIds: [],
    };
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  const closeCompetitors = scored.filter((s) => s.score >= top.score - 10);

  // Ambiguous when 2+ courses tie or are within 10 points (e.g. "Lab record" -> DBMS Lab vs OS Lab)
  if (closeCompetitors.length >= 2) {
    return {
      courseId: '',
      needsSubjectConfirmation: true,
      ambiguousCourseIds: closeCompetitors.slice(0, 4).map((s) => s.courseId),
    };
  }

  // Require a clear signal (>= 30) to auto-link without asking
  if (top.score >= 30) {
    return {
      courseId: top.courseId,
      needsSubjectConfirmation: false,
      ambiguousCourseIds: [],
    };
  }

  return {
    courseId: '',
    needsSubjectConfirmation: true,
    ambiguousCourseIds: scored.slice(0, 3).map((s) => s.courseId),
  };
}

export interface ResolvedReminderLaterToday {
  dateLocal: string;
  timeLocal: string;
  startUtc: string;
  isFuture: boolean;
}

/**
 * Resolves a "reminder later that day" time (e.g. "20:00" from "remind me tonight at 8")
 * against today's local date in the student's timezone.
 */
export function resolveReminderLaterThatDay(
  remindTimeLocal: string | null | undefined,
  now: Date,
  timeZone: string
): ResolvedReminderLaterToday | null {
  if (!remindTimeLocal || !/^([01]\d|2[0-3]):[0-5]\d$/.test(remindTimeLocal.trim())) {
    return null;
  }
  const timeLocal = remindTimeLocal.trim();
  const todayLocal = getLocalDateParts(now, timeZone).dateLocal;
  const startUtc = localWallClockToUtcIso(todayLocal, timeLocal, timeZone);
  return {
    dateLocal: todayLocal,
    timeLocal,
    startUtc,
    isFuture: Date.parse(startUtc) > now.getTime(),
  };
}

/**
 * Maps extracted task candidates into editable review-sheet rows before saving.
 */
export function buildReviewItemsFromCandidates(
  candidates: ExtractedTaskCandidate[],
  courses: Course[],
  timeZone: string,
  contextCourseId: string | null = null,
  now: Date = new Date()
): EditableReviewItem[] {
  return candidates.map((c, idx) => {
    const match = resolveVoiceCourseMatch(c, courses, contextCourseId);
    const matchedCourse = courses.find((cr) => cr.id === match.courseId) ?? null;
    const resolved = resolveRelativeDateExpression(c.relativeDateExpr, now, timeZone, matchedCourse);
    const reminder = resolveReminderLaterThatDay(c.remindTimeLocal, now, timeZone);

    return {
      id: `rev_${now.getTime()}_${idx}`,
      title: c.title,
      courseId: match.courseId,
      subjectHint: c.subjectHint ?? '',
      needsSubjectConfirmation: match.needsSubjectConfirmation,
      ambiguousCourseIds: match.ambiguousCourseIds,
      dateLocal: resolved.dateLocal ?? '',
      timeLocal: resolved.hasDueTime && resolved.timeLocal ? resolved.timeLocal : '',
      hasDueTime: resolved.hasDueTime,
      rejectedPastError: resolved.rejectedPast
        ? (resolved.errorReason ?? 'Date resolved in the past.')
        : null,
      weightPct: typeof c.weightPct === 'number' ? String(c.weightPct) : '',
      effort: c.effort ?? 'medium',
      subtasks: Array.isArray(c.subtasks) ? c.subtasks : [],
      isExam: Boolean(c.isExam),
      examRoom: c.examRoom ?? '',
      // Pre-select reminder checkbox when student explicitly asked for a reminder later that day
      addCalendarAlert: Boolean(reminder && reminder.isFuture),
      reminderDateLocal: reminder ? reminder.dateLocal : '',
      reminderTimeLocal: reminder ? reminder.timeLocal : '',
      alertMinutesBefore: reminder ? 5 : 60,
      selected: true,
    };
  });
}

/**
 * Builds an editable review item directly from typed input when offline.
 */
export function buildOfflineTypedReviewItem(
  typedText: string,
  courses: Course[],
  selectedCourseId: string,
  now: Date = new Date()
): EditableReviewItem {
  const trimmed = typedText.trim();
  const match = resolveVoiceCourseMatch(
    { title: trimmed, courseId: selectedCourseId || null, subjectHint: null },
    courses,
    selectedCourseId || null
  );
  return {
    id: `rev_${now.getTime()}_0`,
    title: trimmed.slice(0, 140),
    courseId: match.courseId,
    subjectHint: '',
    needsSubjectConfirmation: match.needsSubjectConfirmation,
    ambiguousCourseIds: match.ambiguousCourseIds,
    dateLocal: '',
    timeLocal: '',
    hasDueTime: false,
    rejectedPastError: null,
    weightPct: '',
    effort: 'medium',
    subtasks: [],
    isExam: false,
    examRoom: '',
    addCalendarAlert: false,
    reminderDateLocal: '',
    reminderTimeLocal: '',
    alertMinutesBefore: 60,
    selected: true,
  };
}

/**
 * Computes the UTC timestamp to pass to the flag-gated Cadence Calendar alert.
 * Prefers an explicit "reminder later that day" (reminderDateLocal + reminderTimeLocal),
 * falling back to the task's due date/time.
 */
export function resolveCalendarAlertStartUtc(
  item: Pick<EditableReviewItem, 'reminderDateLocal' | 'reminderTimeLocal' | 'dateLocal' | 'timeLocal'>,
  timeZone: string
): { startUtc: string; isLaterTodayReminder: boolean } | null {
  if (item.reminderDateLocal && item.reminderTimeLocal) {
    return {
      startUtc: localWallClockToUtcIso(item.reminderDateLocal, item.reminderTimeLocal, timeZone),
      isLaterTodayReminder: true,
    };
  }
  if (item.dateLocal) {
    return {
      startUtc: localWallClockToUtcIso(item.dateLocal, item.timeLocal || '23:59', timeZone),
      isLaterTodayReminder: false,
    };
  }
  return null;
}

/**
 * Extracts text shared into Cadence via PWA Web Share Target (`/?share_title=...&share_text=...&share_url=...`).
 */
export function extractSharedCaptureText(search: string): string | null {
  const params = new URLSearchParams(search);
  const title = (params.get('share_title') || '').trim();
  const text = (params.get('share_text') || '').trim();
  const url = (params.get('share_url') || '').trim();
  const combined = [title, text, url].filter(Boolean).join('\n').trim();
  return combined.length > 0 ? combined : null;
}

/**
 * Guard for automatically opening queued offline voice recordings upon network reconnect.
 */
export function shouldAutoProcessOfflineQueue(params: {
  wasOnline: boolean;
  isOnline: boolean;
  pendingCount: number;
  sheetAlreadyOpen: boolean;
}): boolean {
  return !params.wasOnline && params.isOnline && params.pendingCount > 0 && !params.sheetAlreadyOpen;
}
