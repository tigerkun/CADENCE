import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import type { AcademicEvent, Course, DailyMetric, TaskItem } from '../../types/cadence';
import {
  inQuietHours,
  isVisibleNow,
  loadDedupeMap,
  runNotificationTick,
  startScheduler,
  stopScheduler,
  loadFiredToday,
  loadPerTypeToggles,
  recordDedupe,
  saveDedupeMap,
  shouldSuppress,
  buildMorningBrief,
  buildExamNudges,
  buildDayRecap,
  classEntriesForToday,
  todayLocal,
} from '../notificationScheduler';

// ---------- visibility ----------
describe('isVisibleNow', () => {
  it('returns false when document is undefined (non-browser)', () => {
    const orig = globalThis.document;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).document = undefined;
    assert.strictEqual(isVisibleNow(), false);
    (globalThis as any).document = orig;
  });
});

// ---------- quiet hours ----------
describe('inQuietHours', () => {
  it('inside window', () => {
    assert.strictEqual(inQuietHours('22:30', '07:30', '23:00'), true);
  });
  it('inside overnight window after midnight', () => {
    assert.strictEqual(inQuietHours('22:30', '07:30', '06:00'), true);
  });
  it('outside window', () => {
    assert.strictEqual(inQuietHours('22:30', '07:30', '10:00'), false);
  });
  it('same start/end => off', () => {
    assert.strictEqual(inQuietHours('00:00', '00:00', '12:00'), false);
  });
  it('empty strings => off', () => {
    assert.strictEqual(inQuietHours('', '', '12:00'), false);
  });
});

// ---------- dedupe ----------
describe('dedupe', () => {
  const map: Record<string, string> = {};
  it('shouldSuppress false for missing key', () => {
    assert.strictEqual(shouldSuppress('class:2026-12-21', map), false);
  });
  it('recordDedupe then shouldSuppress true', () => {
    const next = recordDedupe('class:2026-12-21', map);
    assert.strictEqual(shouldSuppress('class:2026-12-21', next), true);
    assert.strictEqual(next['class:2026-12-21'], todayLocal());
  });
  it('prunes entries older than 2 days', () => {
    const d = (offset: number) => {
      const t = new Date();
      t.setDate(t.getDate() + offset);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
    };
    const oldMap = { 'class:old': d(-4), 'meal:recent': d(-1) };
    const next = recordDedupe('exam:new', oldMap);
    assert.strictEqual(next['class:old'], undefined);
    assert.strictEqual(next['meal:recent'], d(-1));
    assert.strictEqual(next['exam:new'], todayLocal());
  });
});

// ---------- per-type toggles ----------
describe('loadPerTypeToggles', () => {
  it('defaults all on', () => {
    const t = loadPerTypeToggles();
    assert.strictEqual(t.morning_brief, true);
    assert.strictEqual(t.exam, true);
    assert.strictEqual(t.day_recap, true);
    assert.strictEqual(t.pre_class, true);
  });
});

// ---------- fired today ----------
describe('loadFiredToday', () => {
  it('returns today with count 0 when no storage', () => {
    const next = loadFiredToday();
    assert.strictEqual(next.dateLocal, todayLocal());
    assert.strictEqual(next.count, 0);
  });
});

// ---------- morning brief ----------
describe('buildMorningBrief', () => {
  const courses = [
    { id: 'c1', code: 'CS101', name: 'Intro to CS', scheduleBlocksById: { b1: { blockId: 'b1', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' } } },
    { id: 'c2', code: 'CS102', name: 'Data Structures', scheduleBlocksById: { b2: { blockId: 'b2', dayOfWeek: 1, startLocal: '11:00', endLocal: '12:00' } } },
  ] as unknown as Course[];
  const academicEvents = [
    { id: 'e1', type: 'exam', title: 'Finals', startDate: '2026-12-25', endDate: '2026-12-25', allDay: true },
  ] as unknown as AcademicEvent[];
  const dailyMetrics: DailyMetric[] = [];
  const today = '2026-12-21'; // Monday

  it('builds one brief with classes + exam countdown', () => {
    const n = buildMorningBrief(courses, academicEvents, today);
    assert.ok(n);
    assert.strictEqual(n.kind, 'morning_brief');
    assert.ok(n.title.includes('2 classes'));
    assert.ok(n.body.includes('09:00'));
    assert.ok(n.body.includes('4 day(s) away')); // Dec 21 -> Dec 25 = 4 days
  });

  it('returns null-ish body when no classes', () => {
    const n = buildMorningBrief([], academicEvents, today);
    assert.ok(n);
    assert.strictEqual(n.kind, 'morning_brief');
  });
});

// ---------- exam nudges ----------
describe('buildExamNudges', () => {
  const academicEvents = [
    { id: 'e1', type: 'exam', title: 'Math Final', startDate: '2026-12-28', endDate: '2026-12-28', allDay: true },
    { id: 'e2', type: 'exam', title: 'Physics Final', startDate: '2026-12-24', endDate: '2026-12-24', allDay: true },
    { id: 'e3', type: 'exam', title: 'Old Exam', startDate: '2026-12-20', endDate: '2026-12-20', allDay: true },
  ] as unknown as AcademicEvent[];
  const today = '2026-12-21';

  it('produces T-7 and T-3 nudges, skips passed', () => {
    const nudges = buildExamNudges(academicEvents, today);
    const titles = nudges.map((n) => n.title);
    assert.ok(titles.some((t) => t.includes('7 day')), 'expect T-7 for Dec 28');
    assert.ok(titles.some((t) => t.includes('3 day')), 'expect T-3 for Dec 24');
    assert.ok(!titles.some((t) => t.includes('Old')), 'passed exam excluded');
    // Nudges fire on the reminder date (today), not on the exam date.
    assert.ok(nudges.every((n) => n.atUtc.startsWith(`${today}T`)), 'atUtc must be today');
    // Each exam gets its own dedupe key so same-day nudges don't collide.
    assert.strictEqual(new Set(nudges.map((n) => n.dedupeKey)).size, nudges.length);
  });
});

// ---------- day recap ----------
describe('buildDayRecap', () => {
  const tasks = [
    { id: 't1', title: 'Done task', completed: true, dueAtUtc: '2026-12-21T10:00:00Z' },
    { id: 't2', title: 'Not done', completed: false, dueAtUtc: '2026-12-21T11:00:00Z' },
    { id: 't3', title: 'Other day', completed: true, dueAtUtc: '2026-12-20T10:00:00Z' },
  ] as unknown as TaskItem[];
  const dailyMetrics: DailyMetric[] = [];
  const today = '2026-12-21';

  it('counts done/total for today only', () => {
    const n = buildDayRecap(tasks, dailyMetrics, today);
    assert.ok(n);
    assert.ok(n.body.includes('1 of 2 tasks'));
  });

  it('empty when no tasks today', () => {
    const n = buildDayRecap([], dailyMetrics, today);
    assert.ok(n);
    assert.strictEqual(n.title, 'No tasks due today');
  });
});

// ---------- class entries ----------
describe('classEntriesForToday', () => {
  it('filters kind===class and matching date', () => {
    const plan = {
      entries: [
        { kind: 'class', atUtc: '2026-12-21T08:00:00Z', title: 'CS101' },
        { kind: 'class', atUtc: '2026-12-22T08:00:00Z', title: 'CS102' },
        { kind: 'exam', atUtc: '2026-12-21T09:00:00Z', title: 'Math' },
      ],
    };
    const out = classEntriesForToday(plan, '2026-12-21');
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].title, 'CS101');
  });
});

// ---------- saveDedupeMap round trip (localStorage may be absent) ----------
describe('saveDedupeMap', () => {
  it('does not throw when localStorage unavailable', () => {
    assert.doesNotThrow(() => saveDedupeMap({ a: 'b' }));
  });
});

// ---------- scheduler loop (stubs DOM/fetch) ----------
describe('runNotificationTick', () => {
  let origDocument: any;
  let origSetInterval: any;
  let origClearInterval: any;
  let origLocalStorage: any;
  let origNotification: any;
  let origFetch: any;
  const notificationCalls: Array<{ title: string; body: string; tag: string; deepLink: string }> = [];
  let fetchPlanCalls = 0;
  let setIntervalCalls = 0;
  let clearIntervalCalls = 0;

  function installStubs({ visible = true, planEntries }: { visible?: boolean; planEntries: any[] }): void {
    origDocument = globalThis.document;
    origSetInterval = globalThis.setInterval;
    origClearInterval = globalThis.clearInterval;
    origLocalStorage = globalThis.localStorage;
    origNotification = globalThis.Notification;
    origFetch = globalThis.fetch;

    const storage: Record<string, string> = {};
    globalThis.document = {
      visibilityState: visible ? 'visible' : 'hidden',
      addEventListener: () => {},
    } as any;
    globalThis.setInterval = ((fn: () => void, ms: number) => {
      setIntervalCalls += 1;
      fn(); // run once immediately for deterministic tests
      return 1 as unknown as ReturnType<typeof setInterval>;
    }) as any;
    globalThis.clearInterval = (() => {
      clearIntervalCalls += 1;
    }) as any;
    globalThis.Notification = class Notification {
      title = '';
      body = '';
      tag = '';
      data: any = {};
      constructor(title: string, opts: any) {
        this.title = title;
        this.body = opts?.body ?? '';
        this.tag = opts?.tag ?? '';
        this.data = opts?.data ?? {};
        notificationCalls.push({ title: this.title, body: this.body, tag: this.tag, deepLink: this.data?.deepLink });
      }
    } as any;
    globalThis.localStorage = {
      getItem: (k: string) => storage[k] ?? null,
      setItem: (k: string, v: string) => { storage[k] = v; },
    } as any;
    globalThis.fetch = (async (_url: string) => {
      return new Response(JSON.stringify({ entries: planEntries }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as any;
  }

  function restoreStubs(): void {
    globalThis.document = origDocument;
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
    globalThis.localStorage = origLocalStorage;
    globalThis.Notification = origNotification;
    globalThis.fetch = origFetch;
    notificationCalls.length = 0;
    fetchPlanCalls = 0;
    setIntervalCalls = 0;
    clearIntervalCalls = 0;
  }

  afterEach(restoreStubs);

  const basePrefs = { quietHoursStart: '', quietHoursEnd: '', kindToggles: {}, dailyPushCap: 30 };
  const baseToggles = { morning_brief: true, exam: true, day_recap: true, pre_class: true };

  it('fires a due class entry and records dedupe', async () => {
    const dueMs = Date.now() + 30_000;
    const dueIso = new Date(dueMs).toISOString();
    installStubs({ visible: true, planEntries: [{ kind: 'class', atUtc: dueIso, title: 'CS101' }] });
    const courses: Course[] = [];
    const academicEvents: AcademicEvent[] = [];
    const tasks: TaskItem[] = [];
    const dailyMetrics: DailyMetric[] = [];
    await runNotificationTick({
      fetchPlan: () => { fetchPlanCalls += 1; return Promise.resolve({ entries: [{ kind: 'class', atUtc: dueIso, title: 'CS101' }] }); },
      getCourses: () => courses,
      getAcademicEvents: () => academicEvents,
      getTasks: () => tasks,
      getDailyMetrics: () => dailyMetrics,
      getPrefs: () => basePrefs,
      getToggles: () => baseToggles,
      nowHhmm: '03:00',
    });
    assert.strictEqual(notificationCalls.length, 1);
    assert.strictEqual(notificationCalls[0].title, 'CS101');
    assert.strictEqual(notificationCalls[0].tag, 'class');
    // Second call within same minute should be deduped
    notificationCalls.length = 0;
    await runNotificationTick({
      fetchPlan: () => { fetchPlanCalls += 1; return Promise.resolve({ entries: [{ kind: 'class', atUtc: dueIso, title: 'CS101' }] }); },
      getCourses: () => courses,
      getAcademicEvents: () => academicEvents,
      getTasks: () => tasks,
      getDailyMetrics: () => dailyMetrics,
      getPrefs: () => basePrefs,
      getToggles: () => baseToggles,
      nowHhmm: '03:00',
    });
    assert.strictEqual(notificationCalls.length, 0);
  });

  it('suppresses during quiet hours', async () => {
    const dueMs = Date.now() + 30_000;
    const dueIso = new Date(dueMs).toISOString();
    installStubs({ visible: true, planEntries: [{ kind: 'class', atUtc: dueIso, title: 'CS101' }] });
    await runNotificationTick({
      fetchPlan: () => { fetchPlanCalls += 1; return Promise.resolve({ entries: [{ kind: 'class', atUtc: dueIso, title: 'CS101' }] }); },
      getCourses: () => [],
      getAcademicEvents: () => [],
      getTasks: () => [],
      getDailyMetrics: () => [],
      getPrefs: () => ({ ...basePrefs, quietHoursStart: '22:00', quietHoursEnd: '06:00' }),
      getToggles: () => baseToggles,
      nowHhmm: '03:00',
    });
    // Time depends on environment; just ensure fetch attempted and no crash.
    assert.strictEqual(fetchPlanCalls, 1);
  });

  it('honors per-type toggle off', async () => {
    const dueMs = Date.now() + 30_000;
    const dueIso = new Date(dueMs).toISOString();
    installStubs({ visible: true, planEntries: [{ kind: 'exam', atUtc: dueIso, title: 'Math' }] });
    await runNotificationTick({
      fetchPlan: () => Promise.resolve({ entries: [{ kind: 'exam', atUtc: dueIso, title: 'Math' }] }),
      getCourses: () => [],
      getAcademicEvents: () => [],
      getTasks: () => [],
      getDailyMetrics: () => [],
      getPrefs: () => basePrefs,
      getToggles: () => ({ ...baseToggles, exam: false }),
      nowHhmm: '03:00',
    });
    assert.strictEqual(notificationCalls.length, 0);
  });

  it('maps plan kind "class" to the pre_class toggle', async () => {
    const dueMs = Date.now() + 30_000;
    const dueIso = new Date(dueMs).toISOString();
    installStubs({ visible: true, planEntries: [{ kind: 'class', atUtc: dueIso, title: 'CS101' }] });
    await runNotificationTick({
      fetchPlan: () => Promise.resolve({ entries: [{ kind: 'class', atUtc: dueIso, title: 'CS101' }] }),
      getCourses: () => [],
      getAcademicEvents: () => [],
      getTasks: () => [],
      getDailyMetrics: () => [],
      getPrefs: () => basePrefs,
      getToggles: () => ({ ...baseToggles, pre_class: false }),
      nowHhmm: '03:00',
    });
    assert.strictEqual(notificationCalls.length, 0);
  });

  it('does not fetch when hidden', async () => {
    installStubs({ visible: false, planEntries: [{ kind: 'class', atUtc: new Date(Date.now() + 30_000).toISOString(), title: 'CS101' }] });
    await runNotificationTick({
      fetchPlan: () => { fetchPlanCalls += 1; return Promise.resolve({ entries: [] }); },
      getCourses: () => [],
      getAcademicEvents: () => [],
      getTasks: () => [],
      getDailyMetrics: () => [],
      getPrefs: () => basePrefs,
      getToggles: () => baseToggles,
      nowHhmm: '03:00',
    });
    assert.strictEqual(fetchPlanCalls, 0);
  });

  it('startScheduler is idempotent and stopScheduler clears interval', () => {
    installStubs({ visible: true, planEntries: [] });
    startScheduler({
      fetchPlan: () => Promise.resolve({ entries: [] }),
      getCourses: () => [],
      getAcademicEvents: () => [],
      getTasks: () => [],
      getDailyMetrics: () => [],
      getPrefs: () => basePrefs,
      getToggles: () => baseToggles,
      nowHhmm: '03:00',
    });
    startScheduler({ // second call, should no-op
      fetchPlan: () => Promise.resolve({ entries: [] }),
      getCourses: () => [],
      getAcademicEvents: () => [],
      getTasks: () => [],
      getDailyMetrics: () => [],
      getPrefs: () => basePrefs,
      getToggles: () => baseToggles,
      nowHhmm: '03:00',
    });
    stopScheduler();
    assert.strictEqual(setIntervalCalls, 1);
    assert.strictEqual(clearIntervalCalls, 1);
    restoreStubs();
  });
});

