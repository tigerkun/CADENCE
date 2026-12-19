import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';

import { ActionUndoStack, createActionDispatcher } from '../../actions';
import {
  BULK_CONFIRM_THRESHOLD,
  executeVoiceCommandPlan,
  type VoiceCommandPlan,
} from '../../voice';
import {
  createDefaultAcademicTerm,
  createDefaultProfile,
  createSampleCampusData,
} from '../../data/sampleCampus';
import { createStarterGymDays } from '../../data/exercises';
import { SCHEMA_VERSION, type DailyHabit, type Course } from '../../types/cadence';

function createFixtureHarness() {
  const courses: Course[] = [
    {
      ownerId: 'u_test',
      id: 'c_dbms',
      code: 'CS301',
      name: 'Database Management Systems',
      professor: 'Dr. Nair',
      location: 'LH-102',
      targetAttendancePct: 75,
      color: '#2563EB',
      scheduleBlocksById: {
        blk_1: { blockId: 'blk_1', dayOfWeek: 1, startLocal: '10:00', endLocal: '11:00' },
      },
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId: 'u_test',
      id: 'c_os',
      code: 'CS302',
      name: 'Operating Systems',
      professor: 'Dr. Rao',
      location: 'LH-204',
      targetAttendancePct: 75,
      color: '#0D9488',
      scheduleBlocksById: {
        blk_1: { blockId: 'blk_1', dayOfWeek: 1, startLocal: '14:00', endLocal: '15:30' },
      },
      schemaVersion: SCHEMA_VERSION,
    },
  ];

  const habits: DailyHabit[] = [
    { ownerId: 'u_test', id: 'h_hw', title: 'Homework', category: 'academic', completedDates: [], createdAtUtc: '2026-08-01T00:00:00.000Z', updatedAtUtc: '2026-08-01T00:00:00.000Z', schemaVersion: SCHEMA_VERSION },
    { ownerId: 'u_test', id: 'h_gym', title: 'Gym', category: 'fitness', completedDates: [], createdAtUtc: '2026-08-01T00:00:00.000Z', updatedAtUtc: '2026-08-01T00:00:00.000Z', schemaVersion: SCHEMA_VERSION },
    { ownerId: 'u_test', id: 'h_read', title: 'Read 20m', category: 'academic', completedDates: [], createdAtUtc: '2026-08-01T00:00:00.000Z', updatedAtUtc: '2026-08-01T00:00:00.000Z', schemaVersion: SCHEMA_VERSION },
    { ownerId: 'u_test', id: 'h_water', title: 'Hydrate', category: 'wellness', completedDates: [], createdAtUtc: '2026-08-01T00:00:00.000Z', updatedAtUtc: '2026-08-01T00:00:00.000Z', schemaVersion: SCHEMA_VERSION },
  ];

  const sample = createSampleCampusData('u_test');
  let state: any = {
    ownerId: 'u_test',
    profile: createDefaultProfile('u_test'),
    settings: {},
    academicTerm: { ...createDefaultAcademicTerm('u_test'), semesterStartDate: '2026-08-01', semesterEndDate: '2026-12-15' },
    academicEvents: [],
    dayOrderOverrides: [],
    courses,
    attendanceLogs: [],
    tasks: [],
    messSchedule: sample.messSchedule,
    gymDays: createStarterGymDays('u_test'),
    workoutLogs: [],
    payments: [],
    paymentReviewQueue: [],
    recurringDues: [],
    dailyMetrics: [],
    habits,
    calendarEvents: [],
    emailDigest: [],
    activeTab: 'today',
    subtabHint: '',
    activeRestTimer: null,
    activeFocusTimer: null,
    activeWorkout: null,
    commandHistory: [],
  };

  let persistCalls = 0;
  const undoStack = new ActionUndoStack();
  const fixedNow = new Date('2026-08-17T03:30:00.000Z');

  const dispatcher = createActionDispatcher(
    {
      getState: () => state,
      applyPatch: (patch: any) => {
        state = { ...state, ...patch };
      },
      persistDoc: async () => { persistCalls += 1; },
      deleteDoc: async () => { persistCalls += 1; },
      persistHabitsBatch: async () => { persistCalls += 1; },
      now: () => fixedNow,
    },
    undoStack
  );

  return { getState: () => state, dispatcher, undoStack, fixedNow, getPersistCalls: () => persistCalls };
}

describe('PR 6 — test coverage gaps', () => {
  it('undo stack evicts beyond the 20-cap (FIFO)', () => {
    const stack = new ActionUndoStack();
    for (let i = 1; i <= 25; i++) {
      stack.push({ id: `e${i}`, actionName: 'logWater', summary: `s${i}`, riskLevel: 'low', executedAtUtc: '2026-08-01T00:00:00.000Z', undo: async () => {} });
    }
    assert.equal(stack.size(), 20);
    assert.equal(stack.peek()?.id, 'e25');
    assert.equal(stack.has('e1'), false);
    assert.equal(stack.has('e5'), false);
    assert.equal(stack.has('e20'), true);
  });

  it('bulk-confirm: habit.setAllForDate over 3 habits yields confirmationKind bulk', async () => {
    const h = createFixtureHarness();
    assert.equal(h.getState().habits.length, 4, 'fixture has 4 habits > bulk threshold 3');
    const plan: VoiceCommandPlan = {
      transcript: 'Check off all my daily habits',
      calls: [{ id: 'b1', toolName: 'habit.setAllForDate', args: { dateLocal: '2026-08-17', completed: true } }],
    };
    const res = await executeVoiceCommandPlan(plan, h, { now: h.fixedNow });
    assert.equal(res.status, 'needs_confirmation');
    if (res.status === 'needs_confirmation') {
      const bulk = res.pendingActions.find((a) => a.actionName === 'habit.setAllForDate');
      assert.ok(bulk, 'habit.setAllForDate pending action present');
      assert.equal(bulk.confirmationKind, 'bulk');
      assert.equal(bulk.affectedItemCount, 4);
    }
    // No mutation happened before confirmation.
    assert.equal((h.getState().habits as DailyHabit[]).every((hb: DailyHabit) => hb.completedDates.length === 0), true);
  });

  it('concurrent executeVoiceCommandPlan on the same task does not crash or double-apply', async () => {
    const h = createFixtureHarness();
    const plan: VoiceCommandPlan = {
      transcript: 'Log 500ml water',
      calls: [{ id: 'w1', toolName: 'logWater', args: { ml: 500, dateLocal: '2026-08-17' } }],
    };
    const [a, b] = await Promise.all([
      executeVoiceCommandPlan(plan, h, { now: h.fixedNow }),
      executeVoiceCommandPlan(plan, h, { now: h.fixedNow }),
    ]);
    assert.equal(a.status, 'executed');
    assert.equal(b.status, 'executed');
    const metrics = h.getState().dailyMetrics;
    assert.equal(metrics.length, 1);
    assert.equal(metrics[0].waterLiters, 1.0, 'two concurrent 500ml logs accumulate to 1.0L');
  });

  it('answer cards are returned for empty query results', async () => {
    const h = createFixtureHarness();
    const plan: VoiceCommandPlan = {
      transcript: 'Pending tasks',
      calls: [{ id: 'q1', toolName: 'queryPendingTasks', args: {} }],
    };
    const res = await executeVoiceCommandPlan(plan, h, { now: h.fixedNow });
    assert.equal(res.status, 'answered');
    if (res.status === 'answered') {
      assert.equal(res.answerCards.length, 1, 'an answer card is still rendered for empty results');
      assert.equal(res.answerCards[0].rows.length, 0);
    }
  });

  it('scheduler uses recursive setTimeout, not setInterval (source-level)', () => {
    const src = fs.readFileSync(new URL('../../../server.ts', import.meta.url), 'utf8');
    assert.equal(src.includes('setInterval('), false, 'no setInterval in the alert scheduler');
    assert.ok(src.includes('scheduleNextAlertTick'), 'scheduler has a scheduleNextAlertTick');
    assert.ok(
      src.includes('setTimeout(() => {') && src.includes('scheduleNextAlertTick();'),
      'scheduleNextAlertTick re-schedules itself via recursive setTimeout'
    );
  });
});
