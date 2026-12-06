import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createActionDispatcher } from '../../actions/registry';
import type { CadenceStateSnapshot } from '../../actions/types';
import { ActionUndoStack } from '../../actions/undoStack';
import { createDefaultAcademicTerm, createDefaultProfile } from '../../data/sampleCampus';
import { SCHEMA_VERSION } from '../../types/cadence';
import {
  OVERWRITE_GUARDED_VOICE_ACTIONS,
  VOICE_ACTION_POLICY,
  executeVoiceCommandPlan,
  type VoiceCommandPlan,
} from '../../voice';

function makeF2Harness() {
  let state: CadenceStateSnapshot = {
    ownerId: 'u_f2',
    activeTab: 'today',
    profile: {
      ...createDefaultProfile('u_f2'),
      timeZone: 'Asia/Kolkata',
    },
    academicTerm: createDefaultAcademicTerm('u_f2'),
    courses: [
      {
        id: 'c_dbms',
        ownerId: 'u_f2',
        code: 'CS301',
        name: 'Database Management Systems',
        professor: 'Dr. Nair',
        professorEmail: 'nair@college.edu',
        professorPhone: '',
        location: 'LH-101',
        color: '#2563EB',
        targetAttendancePct: 75,
        scheduleBlocksById: {},
        schemaVersion: SCHEMA_VERSION,
      },
      {
        id: 'c_os',
        ownerId: 'u_f2',
        code: 'CS302',
        name: 'Operating Systems',
        professor: 'Prof. Mehta',
        professorEmail: '',
        location: 'LH-202',
        color: '#7C3AED',
        targetAttendancePct: 75,
        scheduleBlocksById: {},
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    attendanceLogs: [],
    tasks: [
      {
        id: 't_dbms_1',
        ownerId: 'u_f2',
        title: 'DBMS Normalization Sheet',
        source: 'manual',
        courseId: 'c_dbms',
        subjectLabel: 'CS301',
        dueAtUtc: '2026-08-22T12:30:00.000Z',
        hasDueTime: true,
        weightPct: 10,
        effort: 'medium',
        completed: false,
        subtasksById: {},
        updatedAtUtc: '2026-08-18T05:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
      {
        id: 't_empty_due',
        ownerId: 'u_f2',
        title: 'Read OS Chapter 5',
        source: 'manual',
        courseId: 'c_os',
        subjectLabel: 'CS302',
        dueAtUtc: null,
        hasDueTime: false,
        weightPct: null,
        effort: 'low',
        completed: false,
        subtasksById: {},
        updatedAtUtc: '2026-08-18T05:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    academicEvents: [
      {
        id: 'ae_midsem',
        ownerId: 'u_f2',
        type: 'exam',
        title: 'CS301 Midsem Exam',
        startDate: '2026-09-12',
        endDate: '2026-09-12',
        allDay: false,
        courseId: 'c_dbms',
        startTimeLocal: '09:30',
        room: 'LH-101',
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        isSample: false,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    dayOrderOverrides: [],
    messSchedule: {
      ownerId: 'u_f2',
      cycleWeeks: 1,
      cycleStartDate: '2026-08-03',
      days: {},
      offDates: [],
      skippedMealsByDate: {},
      schemaVersion: SCHEMA_VERSION,
    },
    gymDays: [],
    workoutLogs: [
      {
        id: '2026-08-18_1',
        ownerId: 'u_f2',
        dateLocal: '2026-08-18',
        sessionIndex: 1,
        dayOfWeek: 2,
        focusTitle: 'Push Day',
        durationMinutes: 50,
        exercises: [],
        notes: 'Solid bench press',
        loggedAtUtc: '2026-08-18T12:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    payments: [
      {
        id: 'pay_chai_1',
        ownerId: 'u_f2',
        amount: 60,
        currency: 'INR',
        merchant: 'Campus Canteen',
        category: 'food',
        paymentMethod: 'UPI',
        timestampUtc: '2026-08-18T06:30:00.000Z',
        notes: 'Morning chai',
        source: 'manual',
        schemaVersion: SCHEMA_VERSION,
      },
      {
        id: 'pay_chai_2',
        ownerId: 'u_f2',
        amount: 140,
        currency: 'INR',
        merchant: 'Campus Canteen Lunch',
        category: 'food',
        paymentMethod: 'UPI',
        timestampUtc: '2026-08-18T08:00:00.000Z',
        source: 'manual',
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    paymentReviewQueue: [],
    recurringDues: [],
    dailyMetrics: [
      {
        ownerId: 'u_f2',
        dateLocal: '2026-08-18',
        sleepHours: 6.5,
        steps: 5400,
        source: 'manual',
        updatedAtUtc: '2026-08-18T07:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    habits: [],
    calendarEvents: [],
    emailDigest: [],
    emailReviewQueue: [],
    processedEmailIds: [],
    processedPaymentEmailIds: [],
    studyBlocks: [],
    focusSessions: [],
    examPrepPlans: [],
    courseGrades: [
      {
        id: 'c_dbms',
        ownerId: 'u_f2',
        courseId: 'c_dbms',
        credits: 4,
        targetPct: 80,
        components: [
          { id: 'gc_mid', name: 'Midsem', weightPct: 30, maxScore: 50, score: 38 },
          { id: 'gc_end', name: 'Endsem', weightPct: 70, maxScore: 100, score: null },
        ],
        updatedAtUtc: '2026-08-18T07:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    personalReminders: [],
  };

  const fixedNow = new Date('2026-08-18T09:00:00.000Z');
  const undoStack = new ActionUndoStack(20);
  const dispatcher = createActionDispatcher(
    {
      getState: () => state,
      applyPatch: (patch) => {
        state = { ...state, ...patch };
      },
      persistDoc: async () => {},
      deleteDoc: async () => {},
      now: () => fixedNow,
    },
    undoStack
  );

  const run = (plan: VoiceCommandPlan, confirmedByUser = false, overrideSelections?: Record<string, string>) =>
    executeVoiceCommandPlan(
      plan,
      { getState: () => state, dispatcher },
      { now: fixedNow, confirmedByUser, overrideSelections }
    );

  return { getState: () => state, run, dispatcher };
}

describe('F2 — Voice Overwrite Confirmation Safety Gate (11 fixtures)', () => {
  it('lists all 7 overwrite-capable voice-safe actions in OVERWRITE_GUARDED_VOICE_ACTIONS', () => {
    assert.deepEqual(
      [...OVERWRITE_GUARDED_VOICE_ACTIONS].sort(),
      [
        'academicEvent.save',
        'course.updateContact',
        'courseGrade.save',
        'dailyMetric.save',
        'payment.save',
        'task.save',
        'workoutLog.save',
      ]
    );
    for (const action of OVERWRITE_GUARDED_VOICE_ACTIONS) {
      assert.equal(VOICE_ACTION_POLICY[action], 'safe');
    }
  });

  it('Fixture 1 (payment.save CREATE): creating a new payment executes directly without confirm', async () => {
    const h = makeF2Harness();
    const res = await h.run({
      transcript: 'Spent 95 rupees at Juice Corner for food',
      calls: [
        {
          id: 'f1',
          toolName: 'payment_save',
          args: { amountInr: 95, merchant: 'Juice Corner', category: 'food' },
        },
      ],
    });
    assert.equal(res.status, 'executed');
    assert.equal(h.getState().payments.length, 3);
  });

  it('Fixture 2 (payment.save OVERWRITE + AMBIGUOUS): ambiguous query disambiguates, replacing non-empty amount requires confirm with old/new', async () => {
    const h = makeF2Harness();
    // Ambiguous "Campus Canteen" matches two payments -> MUST NOT blindly overwrite
    const ambig = await h.run({
      transcript: 'Change Campus Canteen payment to 85 rupees',
      calls: [
        {
          id: 'f2a',
          toolName: 'payment_save',
          args: { paymentQuery: 'Campus Canteen', amountInr: 85 },
        },
      ],
    });
    assert.equal(ambig.status, 'needs_disambiguation');

    // Once uniquely identified (pay_chai_1), replacing 60 -> 85 triggers 1-tap confirm with old & new values
    const plan: VoiceCommandPlan = {
      transcript: 'Change morning chai payment to 85 rupees',
      calls: [
        {
          id: 'f2b',
          toolName: 'payment_save',
          args: { paymentQuery: 'Morning chai', amountInr: 85 },
        },
      ],
    };
    const gate = await h.run(plan, false);
    assert.equal(gate.status, 'needs_confirmation');
    if (gate.status === 'needs_confirmation') {
      assert.equal(gate.pendingActions[0].confirmationKind, 'overwrite');
      const diff = gate.pendingActions[0].overwriteDiffs?.find((d) => d.field === 'amount');
      assert.ok(diff);
      assert.equal(diff.oldValue, '60');
      assert.equal(diff.newValue, '85');
    }
    // State untouched before confirmation
    assert.equal(h.getState().payments.find((p) => p.id === 'pay_chai_1')?.amount, 60);

    // 1-tap confirmation applies the change cleanly
    const applied = await h.run(plan, true);
    assert.equal(applied.status, 'executed');
    assert.equal(h.getState().payments.find((p) => p.id === 'pay_chai_1')?.amount, 85);
  });

  it('Fixture 3 (workoutLog.save OVERWRITE): replacing existing workout duration/notes shows old/new confirm card', async () => {
    const h = makeF2Harness();
    const plan: VoiceCommandPlan = {
      transcript: 'Update today Push Day workout duration to 65 minutes',
      calls: [
        {
          id: 'f3',
          toolName: 'workoutLog_save',
          args: { logQuery: 'Push Day', durationMinutes: 65, notes: 'Hit PR on incline' },
        },
      ],
    };
    const gate = await h.run(plan, false);
    assert.equal(gate.status, 'needs_confirmation');
    if (gate.status === 'needs_confirmation') {
      const diffs = gate.pendingActions[0].overwriteDiffs ?? [];
      assert.ok(diffs.some((d) => d.field === 'durationMinutes' && d.oldValue === '50' && d.newValue === '65'));
      assert.ok(diffs.some((d) => d.field === 'notes' && d.oldValue === 'Solid bench press' && d.newValue === 'Hit PR on incline'));
    }
    assert.equal(h.getState().workoutLogs[0].durationMinutes, 50);

    const confirmed = await h.run(plan, true);
    assert.equal(confirmed.status, 'executed');
    assert.equal(h.getState().workoutLogs[0].durationMinutes, 65);
  });

  it('Fixture 4 (academicEvent.save OVERWRITE): changing existing exam room/date shows old/new confirm card', async () => {
    const h = makeF2Harness();
    const plan: VoiceCommandPlan = {
      transcript: 'Move CS301 Midsem Exam to LH-305 on 2026-09-14',
      calls: [
        {
          id: 'f4',
          toolName: 'academicEvent_save',
          args: { eventQuery: 'CS301 Midsem', room: 'LH-305', startDate: '2026-09-14', endDate: '2026-09-14' },
        },
      ],
    };
    const gate = await h.run(plan, false);
    assert.equal(gate.status, 'needs_confirmation');
    if (gate.status === 'needs_confirmation') {
      const diffs = gate.pendingActions[0].overwriteDiffs ?? [];
      assert.ok(diffs.some((d) => d.field === 'room' && d.oldValue === 'LH-101' && d.newValue === 'LH-305'));
      assert.ok(diffs.some((d) => d.field === 'startDate' && d.oldValue === '2026-09-12' && d.newValue === '2026-09-14'));
    }
    assert.equal(h.getState().academicEvents[0].room, 'LH-101');
  });

  it('Fixture 5 (dailyMetric.save FILL EMPTY): adding previously unset waterLiters runs immediately', async () => {
    const h = makeF2Harness();
    const res = await h.run({
      transcript: 'Log 2.5 liters of water today',
      calls: [
        {
          id: 'f5',
          toolName: 'dailyMetric_save',
          args: { dateLocal: '2026-08-18', waterLiters: 2.5 },
        },
      ],
    });
    assert.equal(res.status, 'executed');
    assert.equal(h.getState().dailyMetrics[0].waterLiters, 2.5);
    assert.equal(h.getState().dailyMetrics[0].sleepHours, 6.5);
  });

  it('Fixture 6 (dailyMetric.save OVERWRITE): replacing existing sleepHours (6.5 -> 8) requires confirm with old/new', async () => {
    const h = makeF2Harness();
    const plan: VoiceCommandPlan = {
      transcript: 'Change today sleep to 8 hours',
      calls: [
        {
          id: 'f6',
          toolName: 'dailyMetric_save',
          args: { dateLocal: '2026-08-18', sleepHours: 8 },
        },
      ],
    };
    const gate = await h.run(plan, false);
    assert.equal(gate.status, 'needs_confirmation');
    if (gate.status === 'needs_confirmation') {
      const diff = gate.pendingActions[0].overwriteDiffs?.find((d) => d.field === 'sleepHours');
      assert.ok(diff);
      assert.equal(diff.oldValue, '6.5');
      assert.equal(diff.newValue, '8');
    }
    assert.equal(h.getState().dailyMetrics[0].sleepHours, 6.5);

    const ok = await h.run(plan, true);
    assert.equal(ok.status, 'executed');
    assert.equal(h.getState().dailyMetrics[0].sleepHours, 8);
  });

  it('Fixture 7 (task.save FILL EMPTY vs OVERWRITE): filling null weightPct runs immediately; replacing weightPct 10 -> 20 requires confirm', async () => {
    const h = makeF2Harness();
    // Fill null weightPct on t_empty_due -> immediate execution
    const fill = await h.run({
      transcript: 'Set Read OS Chapter 5 weight to 5 percent',
      calls: [
        {
          id: 'f7a',
          toolName: 'task_save',
          args: { taskQuery: 'Read OS Chapter 5', weightPct: 5 },
        },
      ],
    });
    assert.equal(fill.status, 'executed');
    assert.equal(h.getState().tasks.find((t) => t.id === 't_empty_due')?.weightPct, 5);

    // Replace existing non-empty weightPct 10 -> 20 on t_dbms_1 -> needs_confirmation with old/new
    const overwritePlan: VoiceCommandPlan = {
      transcript: 'Change DBMS Normalization Sheet weight to 20 percent',
      calls: [
        {
          id: 'f7b',
          toolName: 'task_save',
          args: { taskQuery: 'DBMS Normalization Sheet', weightPct: 20 },
        },
      ],
    };
    const gate = await h.run(overwritePlan, false);
    assert.equal(gate.status, 'needs_confirmation');
    if (gate.status === 'needs_confirmation') {
      const diff = gate.pendingActions[0].overwriteDiffs?.find((d) => d.field === 'weightPct');
      assert.ok(diff);
      assert.equal(diff.oldValue, '10');
      assert.equal(diff.newValue, '20');
    }
    assert.equal(h.getState().tasks.find((t) => t.id === 't_dbms_1')?.weightPct, 10);
  });

  it('Fixture 8 (course.updateContact FILL EMPTY vs OVERWRITE): filling empty email runs directly; replacing existing email requires confirm', async () => {
    const h = makeF2Harness();
    // CS302 has empty professorEmail -> filling runs directly
    const fill = await h.run({
      transcript: 'Set CS302 professor email to mehta@college.edu',
      calls: [
        {
          id: 'f8a',
          toolName: 'course_updateContact',
          args: { courseId: 'CS302', professorEmail: 'mehta@college.edu' },
        },
      ],
    });
    assert.equal(fill.status, 'executed');
    assert.equal(h.getState().courses.find((c) => c.id === 'c_os')?.professorEmail, 'mehta@college.edu');

    // CS301 already has nair@college.edu -> replacing requires confirm with old/new
    const gate = await h.run({
      transcript: 'Change CS301 professor email to nair.new@college.edu',
      calls: [
        {
          id: 'f8b',
          toolName: 'course_updateContact',
          args: { courseId: 'CS301', professorEmail: 'nair.new@college.edu' },
        },
      ],
    });
    assert.equal(gate.status, 'needs_confirmation');
    if (gate.status === 'needs_confirmation') {
      const diff = gate.pendingActions[0].overwriteDiffs?.find((d) => d.field === 'professorEmail');
      assert.ok(diff);
      assert.equal(diff.oldValue, 'nair@college.edu');
      assert.equal(diff.newValue, 'nair.new@college.edu');
    }
  });

  it('Fixture 9 (courseGrade.save FILL NULL SCORE vs OVERWRITE SCORE): filling ungraded Endsem runs directly; replacing graded Midsem 38 -> 44 requires confirm', async () => {
    const h = makeF2Harness();
    // Endsem score is null -> filling runs directly
    const fill = await h.run({
      transcript: 'I scored 88 out of 100 in CS301 Endsem',
      calls: [
        {
          id: 'f9a',
          toolName: 'courseGrade_save',
          args: { courseId: 'CS301', componentName: 'Endsem', score: 88, maxScore: 100, weightPct: 70 },
        },
      ],
    });
    assert.equal(fill.status, 'executed');
    assert.equal(
      h.getState().courseGrades?.find((g) => g.courseId === 'c_dbms')?.components.find((c) => c.name === 'Endsem')?.score,
      88
    );

    // Midsem score is already 38 -> replacing with 44 requires confirm with old/new
    const overwritePlan: VoiceCommandPlan = {
      transcript: 'Change CS301 Midsem score to 44 out of 50',
      calls: [
        {
          id: 'f9b',
          toolName: 'courseGrade_save',
          args: { courseId: 'CS301', componentName: 'Midsem', score: 44, maxScore: 50, weightPct: 30 },
        },
      ],
    };
    const gate = await h.run(overwritePlan, false);
    assert.equal(gate.status, 'needs_confirmation');
    if (gate.status === 'needs_confirmation') {
      const diff = gate.pendingActions[0].overwriteDiffs?.find((d) => d.field === 'component:Midsem:score');
      assert.ok(diff);
      assert.equal(diff.oldValue, '38/50');
      assert.equal(diff.newValue, '44/50');
    }
    assert.equal(
      h.getState().courseGrades?.find((g) => g.courseId === 'c_dbms')?.components.find((c) => c.name === 'Midsem')?.score,
      38
    );

    const confirmed = await h.run(overwritePlan, true);
    assert.equal(confirmed.status, 'executed');
    assert.equal(
      h.getState().courseGrades?.find((g) => g.courseId === 'c_dbms')?.components.find((c) => c.name === 'Midsem')?.score,
      44
    );
  });

  it('Fixture 10 (unknown update target rejected): unknown paymentQuery/eventQuery/logQuery never silently creates or mutates', async () => {
    const h = makeF2Harness();
    const res = await h.run({
      transcript: 'Change nonexistent canteen payment to 500',
      calls: [
        {
          id: 'f10',
          toolName: 'payment_save',
          args: { paymentQuery: 'Nonexistent Cafe XYZ', amountInr: 500 },
        },
      ],
    });
    assert.equal(res.status, 'rejected');
    assert.equal(h.getState().payments.length, 2);
  });
});
