import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildAttendanceLogId,
  computeAttendanceMetrics,
  computeCourseAttendance,
} from '../attendance';
import {
  extractShortcutSecretHeader,
  verifyShortcutSecretConstantTime,
} from '../personalAuth';
import {
  convertClassroomDueDate,
  resolveRelativeDateExpression,
} from '../dates';
import { courseLabelText } from '../courseLabels';
import {
  clampSubtaskDeadlines,
  computeTaskPriority,
  partitionAndRankTasks,
} from '../priority';
import { detectStudyGaps } from '../timeline';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
  type AttendanceLog,
  type Course,
  type TaskItem,
} from '../../types/cadence';

const BASE_NOW = new Date('2026-11-29T06:00:00.000Z'); // Sun Nov 29 2026 11:30 AM IST

function makeTask(overrides: Partial<TaskItem>): TaskItem {
  return {
    ownerId: 'u1',
    id: 't1',
    title: 'Test Task',
    source: 'manual',
    hasDueTime: true,
    effort: 'medium',
    completed: false,
    subtasksById: {},
    updatedAtUtc: BASE_NOW.toISOString(),
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

describe('1. Urgency & Priority Score Edges (L1, L2)', () => {
  const addHours = (h: number) => new Date(BASE_NOW.getTime() + h * 3600 * 1000).toISOString();
  const addDays = (d: number) => new Date(BASE_NOW.getTime() + d * 86400 * 1000).toISOString();

  it('enforces exact inclusive-exclusive urgency boundaries', () => {
    assert.equal(computeTaskPriority(makeTask({ dueAtUtc: addHours(-1) }), BASE_NOW).urgencyPts, 50); // Overdue
    assert.equal(computeTaskPriority(makeTask({ dueAtUtc: addHours(0) }), BASE_NOW).urgencyPts, 46); // 0h -> 0 <= x < 12h
    assert.equal(computeTaskPriority(makeTask({ dueAtUtc: addHours(11.99) }), BASE_NOW).urgencyPts, 46);
    assert.equal(computeTaskPriority(makeTask({ dueAtUtc: addHours(12) }), BASE_NOW).urgencyPts, 36); // exactly 12h -> 12 <= x < 48h
    assert.equal(computeTaskPriority(makeTask({ dueAtUtc: addHours(47.99) }), BASE_NOW).urgencyPts, 36);
    assert.equal(computeTaskPriority(makeTask({ dueAtUtc: addHours(48) }), BASE_NOW).urgencyPts, 24); // exactly 48h -> 48h <= x < 7d
    assert.equal(computeTaskPriority(makeTask({ dueAtUtc: addDays(7) }), BASE_NOW).urgencyPts, 12); // exactly 7d -> 7d <= x < 14d
    assert.equal(computeTaskPriority(makeTask({ dueAtUtc: addDays(14) }), BASE_NOW).urgencyPts, 5); // exactly 14d -> x >= 14d
    assert.equal(computeTaskPriority(makeTask({ dueAtUtc: null }), BASE_NOW).urgencyPts, 10); // No due date
  });

  it('matches exact math for weight 0% vs null and dashboard example (46+15+20=81)', () => {
    const algo = makeTask({ dueAtUtc: addHours(6), weightPct: 15, effort: 'high' });
    const pAlgo = computeTaskPriority(algo, BASE_NOW);
    assert.equal(pAlgo.total, 81);
    assert.equal(pAlgo.urgencyPts, 46);
    assert.equal(pAlgo.weightPts, 15);
    assert.equal(pAlgo.effortPts, 20);

    const zeroWeight = makeTask({ dueAtUtc: addHours(6), weightPct: 0, effort: 'low' });
    assert.equal(computeTaskPriority(zeroWeight, BASE_NOW).weightPts, 0);
    assert.equal(computeTaskPriority(zeroWeight, BASE_NOW).total, 52);

    const unknownWeight = makeTask({ dueAtUtc: addHours(6), weightPct: null, effort: 'low' });
    assert.equal(computeTaskPriority(unknownWeight, BASE_NOW).weightPts, 10);
    assert.equal(computeTaskPriority(unknownWeight, BASE_NOW).total, 62);
  });

  it('excludes completed/TURNED_IN tasks and partitions 14d+ overdue into Stale', () => {
    const tasks: TaskItem[] = [
      makeTask({ id: 'active', dueAtUtc: addHours(5), weightPct: 10, effort: 'medium' }),
      makeTask({ id: 'done', completed: true, dueAtUtc: addHours(1) }),
      makeTask({ id: 'turned_in', classroomSubmissionState: 'TURNED_IN', dueAtUtc: addHours(1) }),
      makeTask({ id: 'stale', dueAtUtc: addDays(-15), weightPct: 20, effort: 'high' }),
    ];
    const parts = partitionAndRankTasks(tasks, BASE_NOW);
    assert.deepEqual(parts.activeRanked.map((x) => x.task.id), ['active']);
    assert.deepEqual(parts.staleOverdue.map((x) => x.task.id), ['stale']);
    assert.deepEqual(parts.completed.map((x) => x.task.id).sort(), ['done', 'turned_in']);
  });

  it('Bug H: pending count excludes overdue tasks so Today and Tasks views agree', () => {
    const tasks: TaskItem[] = [
      makeTask({ id: 'due_soon', dueAtUtc: addHours(5), weightPct: 10, effort: 'medium' }),
      // Overdue by 2 days but not 14d+ stale -> active but isOverdue -> NOT pending.
      makeTask({ id: 'overdue_2d', dueAtUtc: addDays(-2), weightPct: 10, effort: 'medium' }),
      makeTask({ id: 'also_overdue', dueAtUtc: addDays(-1), weightPct: 20, effort: 'high' }),
    ];
    const parts = partitionAndRankTasks(tasks, BASE_NOW);
    // Both overdue tasks live in activeRanked (not stale, not completed).
    assert.deepEqual(
      parts.activeRanked.map((x) => x.task.id).sort(),
      ['also_overdue', 'due_soon', 'overdue_2d']
    );
    assert.equal(parts.activeRanked.find((x) => x.task.id === 'overdue_2d')!.priority.isOverdue, true);
    assert.equal(parts.activeRanked.find((x) => x.task.id === 'also_overdue')!.priority.isOverdue, true);
    // The "pending" count (what Today and Tasks must both show) excludes overdue.
    const pendingCount = parts.activeRanked.filter((x) => !x.priority.isOverdue).length;
    assert.equal(pendingCount, 1);
  });

  it('clamps subtask mini-deadlines to never exceed parent due date (L2)', () => {
    const parentDue = addDays(3);
    const clamped = clampSubtaskDeadlines(
      [
        { id: 's1', title: 'Early', dueAtUtc: addDays(1), done: false },
        { id: 's2', title: 'Too late', dueAtUtc: addDays(5), done: false },
      ],
      parentDue
    );
    assert.equal(clamped[0].dueAtUtc, addDays(1));
    assert.equal(clamped[1].dueAtUtc, parentDue);
  });

  it('Bug I: course label dedupes code when it is already part of the title', () => {
    // code === name -> single label, not "CSE2003 CSE2003"
    assert.equal(courseLabelText('CSE2003', 'CSE2003'), 'CSE2003');
    // code is a prefix of name (e.g. section appended) -> name once
    assert.equal(courseLabelText('CSE2003', 'CSE2003 (LT)'), 'CSE2003 (LT)');
    // distinct code and name -> both shown once
    assert.equal(courseLabelText('CSE2003', 'Computer Architecture'), 'CSE2003 Computer Architecture');
    assert.equal(courseLabelText('', 'Computer Architecture'), 'Computer Architecture');
    assert.equal(courseLabelText('CSE2003', ''), 'CSE2003');
  });
});

describe('2. Attendance Formulas, Holidays, Cancellations & Undo (B6)', () => {
  it('matches all three worked examples from B6 exactly', () => {
    // Semester-total: T=40, p=0.75 -> required 30, max misses 10; M=4 -> can skip 6
    const sem = computeAttendanceMetrics({
      attended: 20,
      missed: 4,
      cancelled: 2,
      totalTermOccurrences: 40,
      targetPct: 75,
      mode: 'semester_total',
    });
    assert.equal(sem.canSkip, 6);

    // To-date: A=18, M=4, p=0.75 -> floor(24 - 22) = 2
    const toDate = computeAttendanceMetrics({
      attended: 18,
      missed: 4,
      cancelled: 0,
      totalTermOccurrences: 40,
      targetPct: 75,
      mode: 'to_date',
    });
    assert.equal(toDate.canSkip, 2);
    assert.equal(toDate.mustAttendNext, 0);

    // Must attend next n: A=15, M=6, p=0.75 -> n = 3 (18/24 = 75%)
    const below = computeAttendanceMetrics({
      attended: 15,
      missed: 6,
      cancelled: 0,
      totalTermOccurrences: 40,
      targetPct: 75,
      mode: 'to_date',
    });
    assert.equal(below.mustAttendNext, 3);
    assert.equal(below.canSkip, 0);
  });

  it('excludes holidays and cancelled logs from denominator and supports undo', () => {
    const course: Course = {
      ownerId: 'u1',
      id: 'c1',
      code: 'CS301',
      name: 'Algorithms',
      color: '#2563EB',
      scheduleBlocksById: {
        b1: { blockId: 'b1', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' }, // Mondays
      },
      schemaVersion: SCHEMA_VERSION,
    };
    const term: AcademicTerm = {
      ownerId: 'u1',
      semesterStartDate: '2026-11-02', // Mon
      semesterEndDate: '2026-11-30', // Mon -> 5 Mondays: 2, 9, 16, 23, 30
      schemaVersion: SCHEMA_VERSION,
      updatedAtUtc: BASE_NOW.toISOString(),
    };
    const holidayEvents: AcademicEvent[] = [
      {
        ownerId: 'u1',
        id: 'ae_campus_holiday',
        type: 'holiday',
        title: 'Campus Holiday',
        startDate: '2026-11-09',
        endDate: '2026-11-09',
        allDay: true,
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        schemaVersion: SCHEMA_VERSION,
      },
    ];
    const logs: AttendanceLog[] = [
      { ownerId: 'u1', id: buildAttendanceLogId('c1', 'b1', '2026-11-02'), courseId: 'c1', blockId: 'b1', dateLocal: '2026-11-02', status: 'attended', updatedAtUtc: BASE_NOW.toISOString(), schemaVersion: SCHEMA_VERSION },
      { ownerId: 'u1', id: buildAttendanceLogId('c1', 'b1', '2026-11-16'), courseId: 'c1', blockId: 'b1', dateLocal: '2026-11-16', status: 'cancelled', updatedAtUtc: BASE_NOW.toISOString(), schemaVersion: SCHEMA_VERSION },
      { ownerId: 'u1', id: buildAttendanceLogId('c1', 'b1', '2026-11-23'), courseId: 'c1', blockId: 'b1', dateLocal: '2026-11-23', status: 'missed', updatedAtUtc: BASE_NOW.toISOString(), schemaVersion: SCHEMA_VERSION },
    ];
    // 5 Mondays - 1 holiday - 1 cancelled = 3 total occurrences
    const res = computeCourseAttendance(course, term, logs, 'semester_total', 75, holidayEvents);
    assert.equal(res.totalTermOccurrences, 3);
    assert.equal(res.attended, 1);
    assert.equal(res.missed, 1);
    assert.equal(res.cancelled, 1);

    // Undo the missed log by removing it
    const afterUndo = computeCourseAttendance(course, term, logs.slice(0, 2), 'semester_total', 75, holidayEvents);
    assert.equal(afterUndo.missed, 0);
    assert.equal(afterUndo.currentPct, 100);
  });
});

describe('3. Study-Gap Detection with Walk Buffers, Meals & Movable Gym (L3)', () => {
  it('subtracts walk time on both sides, excludes meal windows, and flags movable gym overlaps', () => {
    const gaps = detectStudyGaps({
      hardClassRanges: [
        { startMin: 9 * 60, endMin: 10 * 60 }, // 09:00-10:00 -> buffered 08:50-10:10
        { startMin: 14 * 60 + 30, endMin: 16 * 60 }, // 14:30-16:00 -> buffered 14:20-16:10
      ],
      softMealRanges: [
        { startMin: 7 * 60 + 30, endMin: 8 * 60 + 45 }, // Breakfast
        { startMin: 12 * 60 + 30, endMin: 14 * 60 + 15 }, // Lunch
        { startMin: 20 * 60, endMin: 21 * 60 + 45 }, // Dinner
      ],
      walkTimeMinutes: 10,
      gymRange: { startMin: 17 * 60 + 30, endMin: 18 * 60 + 45, focusTitle: 'Push Day' },
      dayStartMin: 8 * 60,
      dayEndMin: 22 * 60,
    });

    // Gap 1: 10:10 to 12:30 (140 min, no gym overlap)
    // Gap 2: 16:10 to 20:00 (230 min, overlaps movable gym 17:30-18:45!)
    assert.equal(gaps.length, 2);
    assert.equal(gaps[0].startLocal, '10:10');
    assert.equal(gaps[0].endLocal, '12:30');
    assert.equal(gaps[0].overlapsGym, false);

    assert.equal(gaps[1].startLocal, '16:10');
    assert.equal(gaps[1].endLocal, '20:00');
    assert.equal(gaps[1].overlapsGym, true);
    assert.ok(gaps[1].conflictHint?.includes('Push Day'));
  });

  it('rejects gaps under 45 minutes after walk buffers', () => {
    const gaps = detectStudyGaps({
      hardClassRanges: [
        { startMin: 9 * 60, endMin: 10 * 60 },
        { startMin: 11 * 60, endMin: 12 * 60 }, // 60m raw gap -> minus 10m walk each side = 40m (< 45m)
      ],
      softMealRanges: [],
      walkTimeMinutes: 10,
      dayStartMin: 9 * 60,
      dayEndMin: 12 * 60,
    });
    assert.equal(gaps.length, 0);
  });
});

describe('4. Deterministic Relative-Date Resolver (L6, L7)', () => {
  // Nov 29 2026 11:30 AM IST is a Sunday (month end is Nov 30!)
  const tz = 'Asia/Kolkata';

  it('resolves "next Tuesday" across month end cleanly', () => {
    const res = resolveRelativeDateExpression(
      { kind: 'weekday', weekday: 2, weekOffset: 1, timeLocal: '17:00' },
      BASE_NOW,
      tz
    );
    assert.equal(res.rejectedPast, false);
    assert.equal(res.dateLocal, '2026-12-01'); // Tue Dec 1, 2026
    assert.equal(res.timeLocal, '17:00');
  });

  it('resolves "Friday midnight" to Friday 23:59 (L6)', () => {
    const res = resolveRelativeDateExpression(
      { kind: 'weekday', weekday: 5, weekOffset: 0, isMidnightPhrase: true },
      BASE_NOW,
      tz
    );
    assert.equal(res.rejectedPast, false);
    assert.equal(res.dateLocal, '2026-12-04'); // Fri Dec 4, 2026
    assert.equal(res.timeLocal, '23:59');
    assert.equal(res.hasDueTime, true);
  });

  it('resolves "tomorrow before lab" using matched course schedule across month end', () => {
    const dbms: Course = {
      ownerId: 'u1',
      id: 'c_dbms',
      code: 'CS304',
      name: 'DBMS Lab',
      color: '#0D9488',
      scheduleBlocksById: {
        b1: { blockId: 'b1', dayOfWeek: 1, startLocal: '14:30', endLocal: '16:00' }, // Monday
      },
      schemaVersion: SCHEMA_VERSION,
    };
    const res = resolveRelativeDateExpression(
      { kind: 'beforeNextClass', daysOffset: 1 },
      BASE_NOW,
      tz,
      dbms
    );
    assert.equal(res.rejectedPast, false);
    assert.equal(res.dateLocal, '2026-11-30'); // Mon Nov 30
    assert.equal(res.timeLocal, '14:30');
  });

  it('rejects resolved dates in the past (L7)', () => {
    const res = resolveRelativeDateExpression(
      { kind: 'absolute', isoDate: '2026-11-28', timeLocal: '18:00' },
      BASE_NOW,
      tz
    );
    assert.equal(res.rejectedPast, true);
    assert.equal(res.dueAtUtc, null);
    assert.ok(res.errorReason?.includes('past'));
  });
});

describe('5. N3 Shortcut Secret Constant-Time Verification', () => {
  it('validates long random Shortcut secrets in constant time and rejects short, missing, or mismatched values', () => {
    const expected = 'cadence_personal_shortcut_secret_9f8e7d6c5b4a3210';

    assert.equal(verifyShortcutSecretConstantTime(expected, expected), true);
    assert.equal(verifyShortcutSecretConstantTime(`  ${expected}  `, expected), true);
    // Wrong secret of same length
    assert.equal(
      verifyShortcutSecretConstantTime('cadence_personal_shortcut_secret_9f8e7d6c5b4a3211', expected),
      false
    );
    // Different length rejected safely
    assert.equal(verifyShortcutSecretConstantTime('short_but_wrong_value', expected), false);
    // Secrets shorter than 16 chars rejected even if identical
    assert.equal(verifyShortcutSecretConstantTime('too_short', 'too_short'), false);
    assert.equal(verifyShortcutSecretConstantTime(undefined, expected), false);
    assert.equal(verifyShortcutSecretConstantTime(expected, ''), false);

    // Header extraction prefers X-Shortcut-Secret and falls back to Bearer
    assert.equal(
      extractShortcutSecretHeader('Bearer from_bearer_secret_1234', 'from_header_secret_5678'),
      'from_header_secret_5678'
    );
    assert.equal(
      extractShortcutSecretHeader('Bearer from_bearer_secret_1234', undefined),
      'from_bearer_secret_1234'
    );
    assert.equal(extractShortcutSecretHeader('Basic abc', undefined), '');
  });
});

describe('6. Classroom UTC Due-Date Conversion (L6)', () => {
  it('converts UTC dueDate + dueTime accurately', () => {
    const res = convertClassroomDueDate(
      { dueDate: { year: 2026, month: 12, day: 2 }, dueTime: { hours: 12, minutes: 30 } },
      'Asia/Kolkata'
    );
    assert.equal(res.hasDueTime, true);
    assert.equal(res.dueAtUtc, '2026-12-02T12:30:00.000Z');
  });

  it('converts no-time Classroom dueDate to 23:59 IST with hasDueTime = false', () => {
    const res = convertClassroomDueDate(
      { dueDate: { year: 2026, month: 12, day: 2 } },
      'Asia/Kolkata'
    );
    assert.equal(res.hasDueTime, false);
    // 23:59 IST (+05:30) == 18:29 UTC same day
    assert.equal(res.dueAtUtc, '2026-12-02T18:29:00.000Z');
  });
});
