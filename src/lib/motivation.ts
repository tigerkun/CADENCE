/**
 * Context-aware motivational quotes for Cadence — picked from the user's real
 * patterns (upcoming exams, overdue/pending tasks) so the line on Today and in
 * notifications actually fits the moment. Tone: student-friendly, light Gen-Z.
 */

export interface MotivationContext {
  /** Soonest upcoming exam (type === 'exam'), if any. */
  nextExam?: { title: string; daysUntil: number; isToday: boolean } | null;
  overdueTasks: number;
  pendingTasks: number;
  completedTasksToday: number;
}

export interface MotivationQuote {
  text: string;
  tag: 'exam' | 'tasks' | 'streak' | 'calm';
}

const EXAM_TODAY: MotivationQuote[] = [
  { tag: 'exam', text: 'Exam day. Deep breaths — you revised, you slept, you ate. Now just execute.' },
  { tag: 'exam', text: 'No thoughts, just revised notes and main-character confidence.' },
  { tag: 'exam', text: 'This exam was never going to survive contact with your preparation. Go get it.' },
];

const EXAM_SOON: MotivationQuote[] = [
  { tag: 'exam', text: 'Exam arc loading. Past you said "start earlier" — present you is listening.' },
  { tag: 'exam', text: 'Future you is watching through old notes right now. Make it count.' },
  { tag: 'exam', text: 'Revision era: activated. Consistency is a love language — to your GPA.' },
];

const EXAM_WEEK: MotivationQuote[] = [
  { tag: 'exam', text: 'Exam week approaching. Villain arc? More like main-character grind arc.' },
  { tag: 'exam', text: 'The syllabus is long but so is your highlight reel. One chapter at a time.' },
];

const OVERDUE: MotivationQuote[] = [
  { tag: 'tasks', text: 'The deadline goblin is patient but not forever. One task, then another.' },
  { tag: 'tasks', text: 'Overdue tasks fear you now. Go say hi to them.' },
  { tag: 'tasks', text: 'Every task you finish is a tiny boss fight won. Keep the streak alive.' },
];

const BUSY: MotivationQuote[] = [
  { tag: 'tasks', text: 'Heavy week? Same. But you are literally built different — one thing at a time.' },
  { tag: 'tasks', text: 'Plot twist: the tasks were the side quest all along.' },
];

const CLEAR: MotivationQuote[] = [
  { tag: 'calm', text: 'Zero pending, zero stress. Certified main-character behavior.' },
  { tag: 'calm', text: 'Inbox zero, deadlines zero, vibes immaculate.' },
  { tag: 'calm', text: 'Nothing due, nothing to prove. Enjoy the calm — it is earned.' },
];

const DEFAULT_POOL: MotivationQuote[] = [
  { tag: 'calm', text: 'Small steps every day. That is literally the whole secret.' },
  { tag: 'calm', text: 'You do not have to be perfect — just consistent.' },
  { tag: 'calm', text: 'Chaos is temporary. Your timetable is not.' },
];

/** One-per-day wake-up lines — Cady the mascot being a menace. */
const WAKE_POOL: string[] = [
  'Good morning. Your GPA called — it wants to go outside today.',
  'Rise and grind? More like rise and gently revise.',
  'New day, same you — but with better deadlines managed.',
  'The syllabus feared this day. You showed up anyway. Iconic.',
  'Morning! Fun fact: students who open Cadence first statistically panic less. (Cady ran the numbers.)',
  'You woke up. That already puts you ahead of 40% of your excuses.',
  'Today is a fresh save file. Previous day’s stress does not carry over.',
  'Cady checked the timetable so you do not have to emotionally prepare for 9 AM.',
  'Plot: you are the main character and the deadline is the final boss. Hydrate.',
];

/** Pick today’s wake-up line — changes daily via `seed`. */
export function pickWakeQuote(seed = 0): string {
  return WAKE_POOL[Math.abs(seed) % WAKE_POOL.length];
}

function pick(pool: MotivationQuote[], seed: number): MotivationQuote {
  return pool[Math.abs(seed) % pool.length];
}

/**
 * Choose the quote that best fits right now. Priority: exam today > exam soon
 * > exam week > overdue > busy > clear > default. `seed` rotates within a pool
 * (pass a date-based number so it changes daily, not per render).
 */
export function pickMotivation(ctx: MotivationContext, seed = 0): MotivationQuote {
  if (ctx.nextExam?.isToday) return pick(EXAM_TODAY, seed);
  if (ctx.nextExam && ctx.nextExam.daysUntil <= 2) return pick(EXAM_SOON, seed);
  if (ctx.nextExam) return pick(EXAM_WEEK, seed);
  if (ctx.overdueTasks > 0) return pick(OVERDUE, seed + ctx.overdueTasks);
  if (ctx.pendingTasks > 6) return pick(BUSY, seed);
  if (ctx.pendingTasks === 0 && ctx.overdueTasks === 0) return pick(CLEAR, seed);
  return pick(DEFAULT_POOL, seed);
}

/** Compact one-liner for push notifications — shorter, punchier. */
export function motivationNotificationLine(ctx: MotivationContext): string {
  if (ctx.nextExam?.isToday) return 'Exam today — you have prepared for this. Go get it.';
  if (ctx.nextExam) {
    const d = ctx.nextExam.daysUntil;
    return d <= 1
      ? `${ctx.nextExam.title} is ${d === 0 ? 'TODAY' : 'tomorrow'} — final revision energy only.`
      : `${ctx.nextExam.title} in ${d} days. Start before the panic does it for you.`;
  }
  if (ctx.overdueTasks > 0) return `${ctx.overdueTasks} overdue task${ctx.overdueTasks === 1 ? '' : 's'} — the deadline goblin believes in you.`;
  return 'Small steps daily. That is the whole secret, honestly.';
}
