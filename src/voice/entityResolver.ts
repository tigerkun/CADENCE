import {
  addDaysToLocalDate,
  getLocalDateParts,
  isValidCalendarDate,
  localWallClockToUtcIso,
  resolveRelativeDateExpression,
} from '../lib/dates';
import type { Course, DailyHabit, TaskItem } from '../types/cadence';

export type EntityResolution<T> =
  | { status: 'resolved'; item: T; score: number }
  | { status: 'ambiguous'; query: string; candidates: T[] }
  | { status: 'not_found'; query: string };

const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'for',
  'in',
  'on',
  'to',
  'my',
  'class',
  'course',
  'subject',
  'task',
  'assignment',
  'habit',
  'dr',
  'prof',
  'professor',
  'mr',
  'ms',
  'mrs',
]);

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactAlphaNum(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(' ')
    .filter((tok) => tok.length > 0 && !STOPWORDS.has(tok));
}

function buildAcronym(name: string): string {
  return normalizeText(name)
    .split(' ')
    .filter((w) => w.length > 0 && !STOPWORDS.has(w))
    .map((w) => w[0])
    .join('');
}

function scoreCourseCandidate(rawQuery: string, course: Course): number {
  const qNorm = normalizeText(rawQuery);
  const qCompact = compactAlphaNum(rawQuery);
  if (!qNorm) return 0;

  if (course.id === rawQuery.trim()) return 1.0;

  const codeCompact = compactAlphaNum(course.code);
  const nameNorm = normalizeText(course.name);
  const nameCompact = compactAlphaNum(course.name);
  const profNorm = normalizeText(course.professor ?? '');
  const acronym = buildAcronym(course.name);

  if (codeCompact && qCompact === codeCompact) return 0.98;
  if (nameNorm && qNorm === nameNorm) return 0.97;
  if (acronym.length >= 2 && qCompact === acronym) return 0.94;
  if (qCompact === 'dbms') {
    if (nameNorm.includes('database management')) return 0.95;
    if (nameNorm.includes('database') && !nameNorm.includes('lab')) return 0.92;
    if (nameNorm.includes('database')) return 0.76;
  }
  if (qCompact === 'dbmslab' && nameNorm.includes('database') && nameNorm.includes('lab')) return 0.95;
  if (qCompact === 'os' && nameNorm.includes('operating system') && !nameNorm.includes('lab')) return 0.95;
  if (qCompact === 'cn' && nameNorm.includes('computer network') && !nameNorm.includes('lab')) return 0.95;
  if (qCompact === 'dsa' && (nameNorm.includes('data structure') || nameNorm.includes('algorithm'))) return 0.93;
  if (qCompact === 'toc' && nameNorm.includes('theory of computation')) return 0.93;
  if (qCompact === 'coa' && nameNorm.includes('computer organization')) return 0.93;
  if (qCompact === 'ai' && nameNorm.includes('artificial intelligence')) return 0.93;
  if (qCompact === 'ml' && nameNorm.includes('machine learning')) return 0.93;

  if (codeCompact && codeCompact.length >= 3 && (qCompact.includes(codeCompact) || codeCompact.includes(qCompact))) {
    return 0.88;
  }

  if (qNorm.length >= 3 && (nameNorm.includes(qNorm) || nameCompact.includes(qCompact))) {
    return 0.84;
  }

  if (profNorm && qNorm.length >= 3 && profNorm.includes(qNorm)) {
    return 0.78;
  }

  const qTokens = tokenize(rawQuery);
  const cTokens = new Set([...tokenize(course.code), ...tokenize(course.name), ...tokenize(course.professor ?? '')]);
  if (qTokens.length > 0 && cTokens.size > 0) {
    let matched = 0;
    for (const qt of qTokens) {
      if (cTokens.has(qt)) {
        matched += 1;
      } else if (qt.length >= 3 && [...cTokens].some((ct) => ct.startsWith(qt) || qt.startsWith(ct))) {
        matched += 0.75;
      }
    }
    const coverage = matched / qTokens.length;
    if (coverage >= 0.5) {
      return Number((0.55 + coverage * 0.28).toFixed(3));
    }
  }

  return 0;
}

export function resolveCourseReference(rawQuery: string, courses: Course[]): EntityResolution<Course> {
  const query = rawQuery.trim();
  if (!query) return { status: 'not_found', query };

  const exact = courses.find((c) => c.id === query);
  if (exact) return { status: 'resolved', item: exact, score: 1 };

  const scored = courses
    .map((course) => ({ course, score: scoreCourseCandidate(query, course) }))
    .filter((entry) => entry.score >= 0.55)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { status: 'not_found', query };
  }

  if (scored.length >= 2 && scored[0].score - scored[1].score <= 0.12) {
    return {
      status: 'ambiguous',
      query,
      candidates: scored.slice(0, 4).map((s) => s.course),
    };
  }

  return { status: 'resolved', item: scored[0].course, score: scored[0].score };
}

function scoreTaskCandidate(rawQuery: string, task: TaskItem, courseCodeById: Map<string, string>): number {
  const qNorm = normalizeText(rawQuery);
  if (!qNorm) return 0;
  if (task.id === rawQuery.trim()) return 1.0;

  const titleNorm = normalizeText(task.title);
  const courseCode = task.courseId ? normalizeText(courseCodeById.get(task.courseId) ?? '') : '';
  const subjectNorm = normalizeText(task.subjectLabel ?? '');
  const combined = `${courseCode} ${subjectNorm} ${titleNorm}`.trim();

  if (titleNorm === qNorm) return 0.97;
  if (titleNorm.includes(qNorm) && qNorm.length >= 3) return 0.88;
  if (qNorm.includes(titleNorm) && titleNorm.length >= 3) return 0.85;
  if (combined.includes(qNorm) && qNorm.length >= 3) return 0.82;

  const qTokens = tokenize(rawQuery);
  const tTokens = new Set([...tokenize(task.title), ...tokenize(courseCode), ...tokenize(subjectNorm)]);
  if (qTokens.length > 0 && tTokens.size > 0) {
    let matched = 0;
    for (const qt of qTokens) {
      if (tTokens.has(qt)) {
        matched += 1;
      } else if (qt.length >= 3 && [...tTokens].some((tt) => tt.startsWith(qt) || qt.startsWith(tt))) {
        matched += 0.75;
      }
    }
    const coverage = matched / qTokens.length;
    if (coverage >= 0.5) {
      // Slightly prefer incomplete tasks unless tie
      const pendingBoost = task.completed ? 0 : 0.04;
      return Number((0.52 + coverage * 0.3 + pendingBoost).toFixed(3));
    }
  }

  return 0;
}

export function resolveTaskReference(
  rawQuery: string,
  tasks: TaskItem[],
  courses: Course[] = []
): EntityResolution<TaskItem> {
  const query = rawQuery.trim();
  if (!query) return { status: 'not_found', query };

  const exact = tasks.find((t) => t.id === query);
  if (exact) return { status: 'resolved', item: exact, score: 1 };

  const courseCodeById = new Map<string, string>();
  for (const c of courses) {
    courseCodeById.set(c.id, `${c.code} ${c.name} ${buildAcronym(c.name)}`);
  }

  const scored = tasks
    .map((task) => ({ task, score: scoreTaskCandidate(query, task, courseCodeById) }))
    .filter((entry) => entry.score >= 0.55)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { status: 'not_found', query };
  }

  if (scored.length >= 2 && scored[0].score - scored[1].score <= 0.1) {
    return {
      status: 'ambiguous',
      query,
      candidates: scored.slice(0, 4).map((s) => s.task),
    };
  }

  return { status: 'resolved', item: scored[0].task, score: scored[0].score };
}

export function resolveHabitReference(rawQuery: string, habits: DailyHabit[]): EntityResolution<DailyHabit> {
  const query = rawQuery.trim();
  if (!query) return { status: 'not_found', query };

  const exact = habits.find((h) => h.id === query);
  if (exact) return { status: 'resolved', item: exact, score: 1 };

  const qNorm = normalizeText(query);
  const scored = habits
    .map((habit) => {
      const hNorm = normalizeText(habit.title);
      if (hNorm === qNorm) return { habit, score: 0.98 };
      if (hNorm.includes(qNorm) || qNorm.includes(hNorm)) return { habit, score: 0.85 };
      const qTokens = tokenize(query);
      const hTokens = new Set(tokenize(habit.title));
      const matched = qTokens.filter((t) => hTokens.has(t)).length;
      const score = qTokens.length > 0 ? (matched / qTokens.length) * 0.8 : 0;
      return { habit, score };
    })
    .filter((s) => s.score >= 0.55)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return { status: 'not_found', query };
  if (scored.length >= 2 && scored[0].score - scored[1].score <= 0.1) {
    return { status: 'ambiguous', query, candidates: scored.slice(0, 4).map((s) => s.habit) };
  }
  return { status: 'resolved', item: scored[0].habit, score: scored[0].score };
}

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

/**
 * Deterministic relative date string resolver (no LLM date math).
 * Supports YYYY-MM-DD, "today", "tomorrow", "yesterday", "in N days",
 * "this Friday", "next Tuesday", "Friday".
 */
export function resolveVoiceDateString(
  raw: string,
  timeZone: string,
  now: Date = new Date()
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isValidCalendarDate(trimmed)) return trimmed;

  const lower = trimmed.toLowerCase();
  const todayLocal = getLocalDateParts(now, timeZone).dateLocal;

  if (lower === 'today' || lower === 'tonight') return todayLocal;
  if (lower === 'tomorrow' || lower === 'tmrw') return addDaysToLocalDate(todayLocal, 1);
  if (lower === 'yesterday') return addDaysToLocalDate(todayLocal, -1);

  const inDaysMatch = lower.match(/^in\s+(\d{1,3})\s+days?$/);
  if (inDaysMatch) {
    return addDaysToLocalDate(todayLocal, Number(inDaysMatch[1]));
  }

  const weekdayMatch = lower.match(/^(?:(this|next)\s+)?(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)$/);
  if (weekdayMatch) {
    const qualifier = weekdayMatch[1];
    const weekday = WEEKDAY_MAP[weekdayMatch[2]];
    const resolved = resolveRelativeDateExpression(
      {
        kind: 'weekday',
        weekday,
        weekOffset: qualifier === 'next' ? 1 : 0,
      },
      now,
      timeZone
    );
    return resolved.dateLocal;
  }

  return null;
}

/**
 * Normalizes a spoken time like "5pm", "5:30 pm", "midnight", or "17:00" into HH:mm.
 */
export function resolveVoiceTimeString(raw: string): { timeLocal: string; isMidnight: boolean } | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === 'midnight') return { timeLocal: '23:59', isMidnight: true };
  if (trimmed === 'noon') return { timeLocal: '12:00', isMidnight: false };

  const hhmm = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (hhmm) {
    const h = Number(hhmm[1]);
    const m = Number(hhmm[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return {
        timeLocal: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
        isMidnight: false,
      };
    }
  }

  const ampm = trimmed.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/);
  if (ampm) {
    let h = Number(ampm[1]);
    const m = ampm[2] ? Number(ampm[2]) : 0;
    const meridiem = ampm[3];
    if (h >= 1 && h <= 12 && m >= 0 && m <= 59) {
      if (meridiem === 'pm' && h !== 12) h += 12;
      if (meridiem === 'am' && h === 12) h = 0;
      return {
        timeLocal: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
        isMidnight: false,
      };
    }
  }

  return null;
}

export function resolveVoiceDueDateTimeToUtc(params: {
  dueAtUtc?: string | null;
  dueDateLocal?: string | null;
  dueTimeLocal?: string | null;
  timeZone: string;
  now?: Date;
}): { dueAtUtc: string | null; hasDueTime: boolean; error?: string } {
  const now = params.now ?? new Date();
  if (params.dueAtUtc && typeof params.dueAtUtc === 'string') {
    const parsedMs = Date.parse(params.dueAtUtc);
    if (!Number.isNaN(parsedMs)) {
      return { dueAtUtc: new Date(parsedMs).toISOString(), hasDueTime: true };
    }
  }

  if (!params.dueDateLocal) {
    return { dueAtUtc: null, hasDueTime: false };
  }

  const resolvedDate = resolveVoiceDateString(params.dueDateLocal, params.timeZone, now);
  if (!resolvedDate) {
    return {
      dueAtUtc: null,
      hasDueTime: false,
      error: `Could not understand due date "${params.dueDateLocal}".`,
    };
  }

  let timeLocal = '23:59';
  let hasDueTime = false;
  if (params.dueTimeLocal && params.dueTimeLocal.trim()) {
    const parsedTime = resolveVoiceTimeString(params.dueTimeLocal);
    if (!parsedTime) {
      return {
        dueAtUtc: null,
        hasDueTime: false,
        error: `Could not understand due time "${params.dueTimeLocal}".`,
      };
    }
    timeLocal = parsedTime.timeLocal;
    hasDueTime = !parsedTime.isMidnight;
  }

  return {
    dueAtUtc: localWallClockToUtcIso(resolvedDate, timeLocal, params.timeZone),
    hasDueTime,
  };
}
