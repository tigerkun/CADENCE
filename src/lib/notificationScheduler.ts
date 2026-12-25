import type { AcademicEvent, Course, DailyMetric, TaskItem } from '../types/cadence';
import { dayOfWeekForLocalDate, getLocalDateParts } from '../lib/dates';

const DEFAULT_TIMEZONE = 'Asia/Kolkata';
const MORNING_BRIEF_HOUR = 8;
const DAY_RECAP_HOUR = 20;

// ---------------- LocalStorage keys (dedupe / per-type toggles / daily cap) ----------------

const DEDUPE_KEY = 'cadence_notif_deduped_v1'; // Record<kind:localDate, localDate> pruned >2 days
const PER_TYPE_KEY = 'cadence_notif_per_type_v1'; // Record<kind, boolean> default true
const FIRED_TODAY_KEY = 'cadence_notif_fired_today_v1'; // {dateLocal, count}

// ---------------- Time helpers ----------------

export function todayLocal(timeZone: string = DEFAULT_TIMEZONE): string {
  return getLocalDateParts(new Date(), timeZone).dateLocal;
}

export function dayOfWeek(dateLocal: string): number {
  return dayOfWeekForLocalDate(dateLocal);
}

export function dateOfUtc(isoUtc: string, timeZone: string = DEFAULT_TIMEZONE): string | null {
  try {
    return getLocalDateParts(new Date(isoUtc), timeZone).dateLocal;
  } catch {
    return null;
  }
}

export function hhmmNow(timeZone: string = DEFAULT_TIMEZONE): string {
  const { hour, minute } = getLocalDateParts(new Date(), timeZone);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

// ---------------- Visibility gating ----------------

export function isVisibleNow(): boolean {
  if (typeof document === 'undefined') return false;
  return document.visibilityState === 'visible';
}

// ---------------- Quiet hours ----------------

export function inQuietHours(quietHoursStart: string, quietHoursEnd: string, nowHhmm: string = hhmmNow()): boolean {
  if (!quietHoursStart || !quietHoursEnd) return false;
  const toMinutes = (hhmm: string): number => {
    const [h, m] = hhmm.split(':').map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const start = toMinutes(quietHoursStart);
  const end = toMinutes(quietHoursEnd);
  const now = toMinutes(nowHhmm);
  if (start === end) return false; // disabled / whole day ambiguous -> treat as off
  if (start < end) return now >= start && now < end;
  // overnight window, e.g. 22:30 -> 07:30
  return now >= start || now < end;
}

// ---------------- Dedupe (per-date, prune >2 days) ----------------

type DedupeMap = Record<string, string>; // kind:localDate -> localDate

export function loadDedupeMap(): DedupeMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(DEDUPE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as DedupeMap;
    return {};
  } catch {
    return {};
  }
}

export function saveDedupeMap(map: DedupeMap): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DEDUPE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage failures; dedupe is best-effort.
  }
}

/** True if this kind:localDate already fired today. */
export function shouldSuppress(key: string, map: DedupeMap): boolean {
  return Boolean(map[key]);
}

/** Record that key fired today; prune entries older than 2 days. */
export function recordDedupe(key: string, map: DedupeMap): DedupeMap {
  const next = { ...map, [key]: todayLocal() };
  const cutoff = Date.parse(`${todayLocal()}T00:00:00Z`) - 2 * 86_400_000;
  let changed = false;
  for (const [k, v] of Object.entries(next)) {
    const d = Date.parse(`${v}T00:00:00Z`);
    if (Number.isNaN(d) || d < cutoff) {
      delete next[k];
      changed = true;
    }
  }
  saveDedupeMap(next);
  return next;
}

// ---------------- Per-day fired counter (reset on localDate change) ----------------

interface FiredToday { dateLocal: string; count: number }

export function loadFiredToday(): FiredToday {
  if (typeof localStorage === 'undefined') return { dateLocal: todayLocal(), count: 0 };
  try {
    const raw = localStorage.getItem(FIRED_TODAY_KEY);
    if (!raw) return { dateLocal: todayLocal(), count: 0 };
    const parsed = JSON.parse(raw) as Partial<FiredToday>;
    const dateLocal = parsed.dateLocal ?? todayLocal();
    const count = Number.isFinite(parsed.count ?? 0) ? Math.max(0, parsed.count ?? 0) : 0;
    return dateLocal !== todayLocal() ? { dateLocal: todayLocal(), count: 0 } : { dateLocal, count };
  } catch {
    return { dateLocal: todayLocal(), count: 0 };
  }
}

export function incrementFiredToday(stored: FiredToday): FiredToday {
  const next = { ...stored, count: stored.count + 1 };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(FIRED_TODAY_KEY, JSON.stringify(next));
    } catch {
      // Ignore.
    }
  }
  return next;
}

// ---------------- Per-type toggles ----------------

type PerTypeToggles = Record<string, boolean>;

export function loadPerTypeToggles(): PerTypeToggles {
  const defaults: Record<string, boolean> = {
    morning_brief: true,
    exam: true,
    day_recap: true,
    pre_class: true,
  };
  if (typeof localStorage === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(PER_TYPE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PerTypeToggles> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    return {
      morning_brief: parsed.morning_brief ?? true,
      exam: parsed.exam ?? true,
      day_recap: parsed.day_recap ?? true,
      pre_class: parsed.pre_class ?? true,
    };
  } catch {
    return defaults;
  }
}

export function isTypeEnabled(kind: string, toggles: PerTypeToggles): boolean {
  return toggles[kind] ?? true;
}

// ---------------- Composite notification builders ----------------

export interface NotificationItem {
  kind: string;
  title: string;
  body: string;
  atUtc: string;
  deepLink: string;
  /** Extra dedupe discriminator (e.g. exam id) so same-kind items on one date don't collide. */
  dedupeKey?: string;
}

export interface SchedulerPrefs {
  quietHoursStart?: string;
  quietHoursEnd?: string;
  kindToggles?: Record<string, boolean>;
  dailyPushCap?: number;
}

export interface SchedulerOpts {
  fetchPlan: () => Promise<{ entries: Array<{ kind: string; atUtc: string; title: string; body?: string; deepLink?: string }> }>;
  getCourses: () => Course[];
  getAcademicEvents: () => AcademicEvent[];
  getTasks: () => TaskItem[];
  getDailyMetrics: () => DailyMetric[];
  getPrefs: () => SchedulerPrefs;
  getToggles: () => PerTypeToggles;
  /** Test hook: override the local HH:mm used for composite windows/quiet hours. */
  nowHhmm?: string;
}

const POLL_MS = 60_000;
const FIRE_WINDOW_MS = 60_000; // fire entries due within the next minute

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
let onVisChange: (() => void) | null = null;

function msOf(isoUtc: string): number | null {
  const ms = Date.parse(isoUtc);
  return Number.isFinite(ms) ? ms : null;
}

function fireNotification(item: NotificationItem): void {
  if (typeof Notification === 'undefined') return;
  try {
    new Notification(item.title, {
      body: item.body,
      tag: item.kind,
      icon: '/mascot-192.png',
      badge: '/mascot-192.png',
      data: { deepLink: item.deepLink },
    });
  } catch {
    // Notification may be blocked; ignore and continue.
  }
}

function compositeNotifications(
  courses: Course[],
  academicEvents: AcademicEvent[],
  tasks: TaskItem[],
  dailyMetrics: DailyMetric[],
  today: string,
  nowHhmm: string,
): NotificationItem[] {
  const out: NotificationItem[] = [];
  // Windows (first tick at/after the hour, once per day via dedupe) — exact-minute
  // matching would miss the brief whenever the app opens a few minutes late.
  const hhmmToMin = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const nowMin = hhmmToMin(nowHhmm);
  if (nowMin >= hhmmToMin('08:00') && nowMin < hhmmToMin('12:00')) {
    const mb = buildMorningBrief(courses, academicEvents, today);
    if (mb) out.push(mb);
  }
  if (nowMin >= hhmmToMin('09:00') && nowMin < hhmmToMin('12:00')) {
    for (const n of buildExamNudges(academicEvents, today)) out.push(n);
  }
  if (nowMin >= hhmmToMin(`${String(DAY_RECAP_HOUR).padStart(2, '0')}:00`)) {
    const dr = buildDayRecap(tasks, dailyMetrics, today);
    if (dr) out.push(dr);
  }
  return out;
}

/** One tick: fire due entries + composites, gated by visibility/quiet-hours/dedupe/cap. */
export async function runNotificationTick(opts: SchedulerOpts): Promise<void> {
  if (!isVisibleNow()) return;
  const toggles = opts.getToggles();
  const dedupe = loadDedupeMap();
  let fired = loadFiredToday();
  const today = todayLocal();
  const nowMs = Date.now();
  const nowHhmm = opts.nowHhmm ?? hhmmNow();

  const candidates: NotificationItem[] = [];
  try {
    const plan = await opts.fetchPlan();
    const due = plan.entries.filter((e) => {
      const ms = msOf(e.atUtc);
      return ms !== null && ms >= nowMs && ms <= nowMs + FIRE_WINDOW_MS;
    });
    for (const e of due) {
      const local = dateOfUtc(e.atUtc);
      if (!local) continue;
      candidates.push({
        kind: e.kind,
        title: e.title,
        body: e.body ?? e.title,
        atUtc: e.atUtc,
        deepLink: e.deepLink ?? '/?tab=today',
      });
    }
  } catch {
    // Fetch failed; next tick retries.
  }
  // Read prefs AFTER fetchPlan so implementations that cache server prefs during
  // the fetch return fresh values on this tick.
  const prefs = opts.getPrefs();
  for (const n of compositeNotifications(opts.getCourses(), opts.getAcademicEvents(), opts.getTasks(), opts.getDailyMetrics(), today, nowHhmm)) {
    candidates.push(n);
  }

  const cap = prefs.dailyPushCap != null ? Math.max(1, Math.min(100, prefs.dailyPushCap)) : 30;
  for (const item of candidates) {
    const local = dateOfUtc(item.atUtc);
    if (!local) continue;
    const key = item.dedupeKey ? `${item.kind}:${item.dedupeKey}:${local}` : `${item.kind}:${local}`;
    // Plan 'class' entries are the pre-class reminders category.
    const toggleKind = item.kind === 'class' ? 'pre_class' : item.kind;
    if (!isTypeEnabled(toggleKind, toggles)) continue;
    if (inQuietHours(prefs.quietHoursStart ?? '', prefs.quietHoursEnd ?? '', nowHhmm)) continue;
    if (shouldSuppress(key, dedupe)) continue;
    if (fired.count >= cap) continue;
    fireNotification(item);
    recordDedupe(key, dedupe);
    fired = incrementFiredToday(fired);
  }
}

/** Start the 60s visibility-gated poll. Idempotent. */
export function startScheduler(opts: SchedulerOpts): void {
  if (running) return;
  running = true;
  const tick = () => void runNotificationTick(opts);
  if (isVisibleNow()) tick();
  timer = setInterval(tick, POLL_MS);
  timer.unref?.();
  if (typeof document !== 'undefined') {
    onVisChange = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisChange);
  }
}

/** Stop the poll. */
export function stopScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (onVisChange && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    document.removeEventListener('visibilitychange', onVisChange);
    onVisChange = null;
  }
  running = false;
}


function courseName(courses: Course[], courseId: string): string {
  const c = courses.find((x) => x.id === courseId);
  return c ? c.name : (courses.find((x) => x.code === courseId)?.name ?? 'Class');
}

function blocksForDay(courses: Course[], dateLocal: string): Array<{ courseId: string; startLocal: string; endLocal: string }> {
  const dow = dayOfWeek(dateLocal);
  const out: Array<{ courseId: string; startLocal: string; endLocal: string }> = [];
  for (const c of courses) {
    for (const b of Object.values(c.scheduleBlocksById ?? {})) {
      if (b.dayOfWeek === dow) {
        out.push({ courseId: c.id, startLocal: b.startLocal, endLocal: b.endLocal });
      }
    }
  }
  out.sort((a, b) => a.startLocal.localeCompare(b.startLocal));
  return out;
}

function nearestExam(academicEvents: AcademicEvent[], todayLocal: string): AcademicEvent | null {
  const todayMs = Date.parse(`${todayLocal}T00:00:00Z`);
  let best: AcademicEvent | null = null;
  let bestMs = Infinity;
  for (const ev of academicEvents) {
    if (ev.type !== 'exam') continue;
    const startMs = Date.parse(`${ev.startDate}T00:00:00Z`);
    if (!Number.isFinite(startMs)) continue;
    if (startMs < todayMs) continue; // already passed
    const days = Math.round((startMs - todayMs) / 86_400_000);
    if (days < bestMs) {
      bestMs = days;
      best = ev;
    }
  }
  return best;
}

export function buildMorningBrief(
  courses: Course[],
  academicEvents: AcademicEvent[],
  todayLocal: string,
): NotificationItem | null {
  const blocks = blocksForDay(courses, todayLocal);
  const exam = nearestExam(academicEvents, todayLocal);
  const examLine = exam ? ` · ${Math.round((Date.parse(`${exam.startDate}T00:00:00Z`) - Date.parse(`${todayLocal}T00:00:00Z`)) / 86_400_000)} day(s) away` : '';
  const title = blocks.length ? `Today: ${blocks.length} class${blocks.length === 1 ? '' : 'es'}` : 'No classes today';
  const body = blocks
    .slice(0, 5)
    .map((b) => `${courseName(courses, b.courseId)} ${b.startLocal}`)
    .join(', ') + (blocks.length > 5 ? ` +${blocks.length - 5} more` : '') + examLine;
  return {
    kind: 'morning_brief',
    title,
    body: body.trim() || 'No classes scheduled today.',
    atUtc: `${todayLocal}T${String(MORNING_BRIEF_HOUR).padStart(2, '0')}:00:00Z`,
    deepLink: '/?tab=today',
  };
}

export function buildExamNudges(
  academicEvents: AcademicEvent[],
  todayLocal: string,
): NotificationItem[] {
  const out: NotificationItem[] = [];
  const todayMs = Date.parse(`${todayLocal}T00:00:00Z`);
  for (const ev of academicEvents) {
    if (ev.type !== 'exam') continue;
    const startMs = Date.parse(`${ev.startDate}T00:00:00Z`);
    if (!Number.isFinite(startMs) || startMs < todayMs) continue;
    const daysAway = Math.round((startMs - todayMs) / 86_400_000);
    if (daysAway !== 7 && daysAway !== 3 && daysAway !== 1) continue;
    out.push({
      kind: 'exam',
      title: `Exam in ${daysAway} day${daysAway === 1 ? '' : 's'}`,
      body: `${ev.title}${ev.courseId ? ` · ${ev.courseId}` : ''}`,
      atUtc: `${todayLocal}T09:00:00Z`,
      deepLink: '/?tab=today',
      dedupeKey: ev.id ?? ev.startDate,
    });
  }
  return out;
}

export function buildDayRecap(
  tasks: TaskItem[],
  dailyMetrics: DailyMetric[],
  todayLocal: string,
): NotificationItem | null {
  const todayTasks = tasks.filter((t) => {
    if (!t.dueAtUtc) return false;
    const d = dateOfUtc(t.dueAtUtc);
    return d === todayLocal;
  });
  const done = todayTasks.filter((t) => t.completed).length;
  const total = todayTasks.length;
  // Streak: consecutive days (incl. today) with >=1 completed task, from dailyMetrics if present else tasks.
  let streak = 0;
  let checkMs = Date.parse(`${todayLocal}T00:00:00Z`);
  while (true) {
    const checkLocal = new Date(checkMs).toISOString().slice(0, 10);
    const hasDone = tasks.some(
      (t) => t.completed && t.dueAtUtc && dateOfUtc(t.dueAtUtc) === checkLocal,
    );
    if (!hasDone) break;
    streak += 1;
    checkMs -= 86_400_000;
    if (streak > 365) break; // safety
  }
  const title = total === 0 ? 'No tasks due today' : `Today: ${done}/${total} tasks done`;
  const parts: string[] = [];
  if (streak) parts.push(`Streak: ${streak} day${streak === 1 ? '' : 's'}`);
  parts.push(`Completed ${done} of ${total} task${total === 1 ? '' : 's'} today.`);
  return {
    kind: 'day_recap',
    title,
    body: parts.join(' · '),
    atUtc: `${todayLocal}T${String(DAY_RECAP_HOUR).padStart(2, '0')}:00:00Z`,
    deepLink: '/?tab=today',
  };
}

export function classEntriesForToday(plan: { entries: Array<{ kind: string; atUtc: string; title: string; body?: string; deepLink?: string }> }, todayLocal: string) {
  return plan.entries.filter(
    (e) => e.kind === 'class' && dateOfUtc(e.atUtc) === todayLocal,
  );
}

/**
 * In-app / push body text for the evening at-risk streak nudge.
 * Respects profile.notifications.habitsNudgeTimeLocal (default 20:00).
 */
export function streakAtRiskNudgeText(streakDays: number): string {
  if (streakDays === 0) return "Your streak is broken. Check off today's habits to start again.";
  return `Finish today to keep your ${streakDays}-day streak alive.`;
}
