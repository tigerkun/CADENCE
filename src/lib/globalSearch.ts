import type {
  AcademicEvent,
  Course,
  GoogleCalendarEvent,
  HubTab,
  LectureRecap,
  MessSchedule,
  PaymentItem,
  PersonalReminder,
  SplitExpense,
  StudyBlock,
  TaskItem,
  WhiteboardNote,
} from '../types/cadence';
import { formatInr } from './dates';
import { formatPaiseInr } from './billSplits';

export type GlobalSearchKind =
  | 'course'
  | 'task'
  | 'event'
  | 'study_block'
  | 'payment'
  | 'mess'
  | 'reminder'
  | 'bill_split'
  | 'whiteboard'
  | 'lecture_recap';

export interface GlobalSearchResult {
  kind: GlobalSearchKind;
  id: string;
  title: string;
  subtitle: string;
  targetTab: HubTab;
  subtabHint?: string;
  score: number;
}

export interface GlobalSearchDataset {
  courses: Course[];
  tasks: TaskItem[];
  academicEvents: AcademicEvent[];
  studyBlocks?: StudyBlock[];
  payments: PaymentItem[];
  messSchedule: MessSchedule;
  personalReminders?: PersonalReminder[];
  splitExpenses?: SplitExpense[];
  whiteboardNotes?: WhiteboardNote[];
  lectureRecaps?: LectureRecap[];
  calendarEvents?: GoogleCalendarEvent[];
}

function matchScore(queryLower: string, primary: string, secondary: string = ''): number {
  const p = primary.toLowerCase();
  const s = secondary.toLowerCase();
  if (p === queryLower) return 100;
  if (p.startsWith(queryLower)) return 85;
  if (p.includes(queryLower)) return 70;
  if (s.includes(queryLower)) return 45;
  const tokens = queryLower.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((t) => p.includes(t) || s.includes(t))) {
    return 55;
  }
  return 0;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Deterministic, purely local global search across all Cadence data collections.
 * Zero network or AI calls.
 */
export function runGlobalSearch(
  query: string,
  data: GlobalSearchDataset,
  maxResults: number = 30
): GlobalSearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const results: GlobalSearchResult[] = [];
  const courseMap = new Map(data.courses.map((c) => [c.id, c]));

  for (const c of data.courses) {
    const primary = `${c.code} ${c.name}`.trim();
    const secondary = [c.professor, c.location, c.professorEmail].filter(Boolean).join(' · ');
    const score = matchScore(q, primary, secondary);
    if (score > 0) {
      results.push({
        kind: 'course',
        id: c.id,
        title: primary,
        subtitle: [c.professor, c.location].filter(Boolean).join(' · ') || 'Course',
        targetTab: 'timetable',
        score: score + 5,
      });
    }
  }

  for (const t of data.tasks) {
    const course = t.courseId ? courseMap.get(t.courseId) : undefined;
    const secondary = [course?.code, course?.name, t.notes, t.completed ? 'completed' : 'pending']
      .filter(Boolean)
      .join(' ');
    const score = matchScore(q, t.title, secondary);
    if (score > 0) {
      results.push({
        kind: 'task',
        id: t.id,
        title: t.title,
        subtitle: `${course?.code || 'Task'} · ${t.completed ? 'Done' : t.effort + ' effort'}`,
        targetTab: 'tasks',
        score,
      });
    }
  }

  for (const ev of data.academicEvents) {
    const secondary = [ev.type, ev.startDate, ev.room, ev.notes].filter(Boolean).join(' ');
    const score = matchScore(q, ev.title, secondary);
    if (score > 0) {
      results.push({
        kind: 'event',
        id: ev.id,
        title: ev.title,
        subtitle: `${ev.type.replace('_', ' ')} · ${ev.startDate}${ev.room ? ` · ${ev.room}` : ''}`,
        targetTab: 'timetable',
        score,
      });
    }
  }

  for (const g of data.calendarEvents ?? []) {
    const score = matchScore(q, g.summary, `${g.location ?? ''} ${g.startDateLocal ?? g.startIso}`);
    if (score > 0) {
      results.push({
        kind: 'event',
        id: `gcal_${g.id}`,
        title: g.summary,
        subtitle: `Google Calendar · ${g.startDateLocal ?? g.startIso.slice(0, 10)}${g.location ? ` · ${g.location}` : ''}`,
        targetTab: 'timetable',
        score: score - 2,
      });
    }
  }

  for (const sb of data.studyBlocks ?? []) {
    const score = matchScore(q, sb.title, `${sb.dateLocal} ${sb.startLocal} ${sb.notes || ''}`);
    if (score > 0) {
      results.push({
        kind: 'study_block',
        id: sb.id,
        title: sb.title,
        subtitle: `Study block · ${sb.dateLocal} ${sb.startLocal}–${sb.endLocal}`,
        targetTab: 'today',
        score,
      });
    }
  }

  for (const p of data.payments) {
    const score = matchScore(q, p.merchant, `${p.category} ${p.paymentMethod} ${p.notes || ''} ${p.amount}`);
    if (score > 0) {
      results.push({
        kind: 'payment',
        id: p.id,
        title: `${p.merchant} (${formatInr(p.amount)})`,
        subtitle: `${p.category} · ${p.paymentMethod}`,
        targetTab: 'life',
        subtabHint: 'payments',
        score,
      });
    }
  }

  for (const [dayKey, dayMeals] of Object.entries(data.messSchedule.days ?? {})) {
    const dow = Number(dayKey);
    const dayLabel = DAY_NAMES[dow] ?? `Day ${dayKey}`;
    for (const meal of Array.isArray(dayMeals) ? dayMeals : []) {
      const itemsText = meal.items.join(', ');
      const score = matchScore(q, itemsText, `${dayLabel} ${meal.type}`);
      if (score > 0) {
        results.push({
          kind: 'mess',
          id: `${dayKey}-${meal.type}`,
          title: `${dayLabel} ${meal.type}`,
          subtitle: itemsText,
          targetTab: 'gym_mess',
          subtabHint: 'mess',
          score: score - 5,
        });
      }
    }
  }

  for (const rem of data.personalReminders ?? []) {
    const score = matchScore(q, rem.title, `${rem.recurrence} ${rem.nextDueDateLocal} ${rem.notes || ''}`);
    if (score > 0) {
      results.push({
        kind: 'reminder',
        id: rem.id,
        title: rem.title,
        subtitle: `Reminder · Next ${rem.nextDueDateLocal} ${rem.timeLocal}`,
        targetTab: 'today',
        score,
      });
    }
  }

  for (const exp of data.splitExpenses ?? []) {
    const score = matchScore(q, exp.title, `${exp.category} ${exp.dateLocal} ${exp.notes || ''}`);
    if (score > 0) {
      results.push({
        kind: 'bill_split',
        id: exp.id,
        title: `${exp.title} (${formatPaiseInr(exp.totalPaise)})`,
        subtitle: `Bill split · ${exp.dateLocal} · ${exp.splitMode}`,
        targetTab: 'life',
        subtabHint: 'payments',
        score,
      });
    }
  }

  for (const wb of data.whiteboardNotes ?? []) {
    const score = matchScore(q, wb.title, `${wb.extractedText} ${wb.keyPoints.join(' ')}`);
    if (score > 0) {
      results.push({
        kind: 'whiteboard',
        id: wb.id,
        title: wb.title,
        subtitle: `Whiteboard note · ${wb.dateLocal}`,
        targetTab: 'tasks',
        score,
      });
    }
  }

  for (const lr of data.lectureRecaps ?? []) {
    const score = matchScore(
      q,
      lr.title,
      `${lr.summaryBullets.join(' ')} ${lr.keyTerms.join(' ')} ${lr.examHints.join(' ')}`
    );
    if (score > 0) {
      results.push({
        kind: 'lecture_recap',
        id: lr.id,
        title: lr.title,
        subtitle: `Lecture recap · ${lr.dateLocal}`,
        targetTab: 'tasks',
        score,
      });
    }
  }

  return results
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, maxResults);
}

export function pushRecentSearch(list: string[], query: string, max: number = 8): string[] {
  const cleaned = query.trim().slice(0, 80);
  if (!cleaned) return list.slice(0, max);
  const filtered = list.filter((item) => item.toLowerCase() !== cleaned.toLowerCase());
  return [cleaned, ...filtered].slice(0, max);
}
