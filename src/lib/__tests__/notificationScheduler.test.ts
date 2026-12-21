import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AcademicEvent, Course, DailyMetric, TaskItem } from '../../types/cadence';
import {
  inQuietHours,
  isVisibleNow,
  loadDedupeMap,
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
    const oldMap = { 'class:2026-12-18': '2026-12-18', 'meal:2026-12-20': '2026-12-20' };
    const next = recordDedupe('exam:2026-12-21', oldMap);
    assert.strictEqual(next['class:2026-12-18'], undefined);
    assert.strictEqual(next['meal:2026-12-20'], '2026-12-20');
    assert.strictEqual(next['exam:2026-12-21'], todayLocal());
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
