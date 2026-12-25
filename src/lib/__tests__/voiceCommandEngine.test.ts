import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ACTION_REGISTRY,
  ActionUndoStack,
  QUERY_REGISTRY,
  createActionDispatcher,
  type CadenceStateSnapshot,
} from '../../actions';
import {
  BULK_CONFIRM_THRESHOLD,
  LOW_CONFIDENCE_THRESHOLD,
  MAX_VOICE_CALLS_PER_UTTERANCE,
  VOICE_ACTION_POLICY,
  executeVoiceCommandPlan,
  generateGeminiFunctionDeclarations,
  generateVoiceToolDeclarations,
  isVoiceToolAllowed,
  listVoiceBlockedActionNames,
  resolveCourseReference,
  resolveTaskReference,
  resolveVoiceDateString,
  type VoiceCommandPlan,
} from '../../voice';
import { createStarterGymDays } from '../../data/exercises';
import {
  createDefaultAcademicTerm,
  createDefaultProfile,
  createSampleCampusData,
} from '../../data/sampleCampus';
import {
  SCHEMA_VERSION,
  type Course,
  type DailyHabit,
  type TaskItem,
} from '../../types/cadence';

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
    {
      ownerId: 'u_test',
      id: 'c_dbms_lab',
      code: 'CS391',
      name: 'Database Lab',
      professor: 'Prof. Iyer',
      location: 'Lab-2',
      targetAttendancePct: 80,
      color: '#7C3AED',
      scheduleBlocksById: {
        blk_1: { blockId: 'blk_1', dayOfWeek: 1, startLocal: '16:00', endLocal: '17:30' },
      },
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId: 'u_test',
      id: 'c_os_lab',
      code: 'CS392',
      name: 'Systems Lab',
      professor: 'Prof. Sen',
      location: 'Lab-3',
      targetAttendancePct: 80,
      color: '#EA580C',
      scheduleBlocksById: {
        blk_1: { blockId: 'blk_1', dayOfWeek: 2, startLocal: '16:00', endLocal: '17:30' },
      },
      schemaVersion: SCHEMA_VERSION,
    },
  ];

  const tasks: TaskItem[] = [
    {
      ownerId: 'u_test',
      id: 't_dbms_1',
      title: 'DBMS Normalization Worksheet',
      source: 'manual',
      courseId: 'c_dbms',
      subjectLabel: 'CS301',
      dueAtUtc: '2026-08-21T11:30:00.000Z',
      hasDueTime: true,
      weightPct: 10,
      effort: 'medium',
      completed: false,
      subtasksById: {},
      updatedAtUtc: '2026-08-17T05:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId: 'u_test',
      id: 't_lab_1',
      title: 'Lab Report 4',
      source: 'manual',
      courseId: 'c_dbms_lab',
      subjectLabel: 'CS391',
      dueAtUtc: '2026-08-22T11:30:00.000Z',
      hasDueTime: true,
      weightPct: 15,
      effort: 'high',
      completed: false,
      subtasksById: {},
      updatedAtUtc: '2026-08-17T05:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId: 'u_test',
      id: 't_lab_2',
      title: 'Lab Report 5',
      source: 'manual',
      courseId: 'c_os_lab',
      subjectLabel: 'CS392',
      dueAtUtc: '2026-08-23T11:30:00.000Z',
      hasDueTime: true,
      weightPct: 15,
      effort: 'high',
      completed: false,
      subtasksById: {},
      updatedAtUtc: '2026-08-17T05:00:00.000Z',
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
  let state: CadenceStateSnapshot = {
    ownerId: 'u_test',
    profile: { ...createDefaultProfile('u_test'), timeZone: 'Asia/Kolkata' },
    academicTerm: {
      ...createDefaultAcademicTerm('u_test'),
      semesterStartDate: '2026-08-01',
      semesterEndDate: '2026-12-15',
    },
    academicEvents: [],
    dayOrderOverrides: [],
    courses,
    attendanceLogs: [],
    tasks,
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
  let failPersistOnCall: number | null = null;
  const undoStack = new ActionUndoStack();
  const fixedNow = new Date('2026-08-17T03:30:00.000Z'); // Monday 2026-08-17 09:00 IST

  const dispatcher = createActionDispatcher(
    {
      getState: () => state,
      applyPatch: (patch) => {
        state = { ...state, ...patch };
      },
      persistDoc: async () => {
        persistCalls += 1;
        if (failPersistOnCall !== null && persistCalls === failPersistOnCall) {
          throw new Error('Simulated Firestore write failure');
        }
      },
      deleteDoc: async () => {
        persistCalls += 1;
      },
      persistHabitsBatch: async () => {
        persistCalls += 1;
      },
      now: () => fixedNow,
    },
    undoStack
  );

  return {
    getState: () => state,
    dispatcher,
    undoStack,
    fixedNow,
    getPersistCalls: () => persistCalls,
    setFailPersistOnCall: (n: number | null) => {
      failPersistOnCall = n;
    },
  };
}

describe('S3b Part A — Voice Command Declarations & Execution Engine', () => {
  it('generates function declarations directly from ACTION_REGISTRY & QUERY_REGISTRY with dangerous actions blocked', () => {
    const declarations = generateVoiceToolDeclarations();
    const geminiDecls = generateGeminiFunctionDeclarations();

    assert.equal(declarations.length, geminiDecls.length);
    // All 12 read-only queries present
    const queryNames = Object.keys(QUERY_REGISTRY);
    for (const q of queryNames) {
      assert.ok(
        declarations.some((d) => d.kind === 'query' && d.registryName === q),
        `Missing query declaration for ${q}`
      );
    }

    // No blocked action appears in generated declarations
    const blocked = listVoiceBlockedActionNames();
    assert.ok(blocked.includes('sampleData.clear'));
    assert.ok(blocked.includes('course.delete'));
    assert.ok(blocked.includes('profile.update'));
    for (const b of blocked) {
      assert.equal(
        declarations.some((d) => d.registryName === b),
        false,
        `Blocked action ${b} leaked into declarations`
      );
      assert.equal(isVoiceToolAllowed(b), false);
    }

    // task.delete is explicitly confirm-level
    assert.equal(VOICE_ACTION_POLICY['task.delete'], 'confirm');
    const delDecl = declarations.find((d) => d.registryName === 'task.delete');
    assert.ok(delDecl && delDecl.policy === 'confirm');

    // Gemini tool names contain zero dots
    for (const gd of geminiDecls) {
      assert.ok(gd.name && /^[a-zA-Z0-9_-]+$/.test(gd.name), `Invalid Gemini tool name: ${gd.name}`);
    }

    // Every registered action has an explicit policy entry (zero drift)
    for (const name of Object.keys(ACTION_REGISTRY)) {
      assert.ok(name in VOICE_ACTION_POLICY, `Missing voice policy for action ${name}`);
    }
  });

  it('fuzzy-resolves courses by acronym/code/professor, flags ambiguity with choice chips, and rejects unknown IDs', async () => {
    const h = createFixtureHarness();

    // Acronym DBMS -> CS301
    const dbmsRes = resolveCourseReference('DBMS', h.getState().courses);
    assert.equal(dbmsRes.status, 'resolved');
    if (dbmsRes.status === 'resolved') assert.equal(dbmsRes.item.id, 'c_dbms');

    // Professor match -> CS302
    const profRes = resolveCourseReference('Dr. Rao', h.getState().courses);
    assert.equal(profRes.status, 'resolved');
    if (profRes.status === 'resolved') assert.equal(profRes.item.id, 'c_os');

    // Ambiguous "Lab" matches both Database Lab and Systems Lab
    const ambigPlan: VoiceCommandPlan = {
      transcript: 'Mark Lab present today',
      calls: [
        {
          id: 'call_1',
          toolName: 'attendance_setStatus',
          args: { courseId: 'Lab', dateLocal: 'today', status: 'present' },
        },
      ],
    };
    const ambigResult = await executeVoiceCommandPlan(ambigPlan, h, { now: h.fixedNow });
    assert.equal(ambigResult.status, 'needs_disambiguation');
    if (ambigResult.status === 'needs_disambiguation') {
      assert.equal(ambigResult.disambiguation.field, 'courseId');
      assert.ok(ambigResult.disambiguation.options.length >= 2);
      // Pick first choice chip and resume cleanly
      const pickedId = ambigResult.disambiguation.options[0].id;
      const resumed = await executeVoiceCommandPlan(ambigPlan, h, {
        now: h.fixedNow,
        overrideSelections: { '0:courseId': pickedId },
      });
      assert.equal(resumed.status, 'executed');
      assert.equal(h.getState().attendanceLogs.length, 1);
      assert.equal(h.getState().attendanceLogs[0].courseId, pickedId);
    }

    // Unknown course ID rejected cleanly without mutating state
    const unknownResult = await executeVoiceCommandPlan(
      {
        transcript: 'Mark Quantum Physics present',
        calls: [
          {
            id: 'call_u',
            toolName: 'attendance_setStatus',
            args: { courseId: 'course_nonexistent_999', dateLocal: 'today', status: 'present' },
          },
        ],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(unknownResult.status, 'rejected');
    assert.match(unknownResult.status === 'rejected' ? unknownResult.error : '', /Unknown course/i);
  });

  it('rejects blocked actions and utterances exceeding max 5 calls', async () => {
    const h = createFixtureHarness();

    const blockedRes = await executeVoiceCommandPlan(
      {
        transcript: 'Clear all sample data',
        calls: [{ id: 'c1', toolName: 'sampleData_clear', args: {} }],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(blockedRes.status, 'rejected');
    assert.match(blockedRes.status === 'rejected' ? blockedRes.error : '', /blocked/i);

    const sixCalls = Array.from({ length: MAX_VOICE_CALLS_PER_UTTERANCE + 1 }, (_, i) => ({
      id: `c_${i}`,
      toolName: 'logWater',
      args: { ml: 250 },
    }));
    const overLimit = await executeVoiceCommandPlan(
      { transcript: 'Log water six times', calls: sixCalls },
      h,
      { now: h.fixedNow }
    );
    assert.equal(overLimit.status, 'rejected');
    assert.match(overLimit.status === 'rejected' ? overLimit.error : '', /Maximum is 5/);
    assert.equal(h.getState().dailyMetrics.length, 0);
  });

  it('executes read-only queries into Answer Cards with zero state mutations and zero undo entries', async () => {
    const h = createFixtureHarness();

    const res = await executeVoiceCommandPlan(
      {
        transcript: 'Am I free today and how heavy is this week?',
        calls: [
          { id: 'q1', toolName: 'queryFreeSlots', args: { dateLocal: 'today', minMinutes: 60 } },
          { id: 'q2', toolName: 'queryWeekWorkload', args: {} },
          { id: 'q3', toolName: 'queryAttendanceSummary', args: { courseId: 'DBMS' } },
        ],
      },
      h,
      { now: h.fixedNow }
    );

    assert.equal(res.status, 'answered');
    if (res.status === 'answered') {
      assert.equal(res.answerCards.length, 3);
      assert.equal(res.answerCards[0].queryName, 'queryFreeSlots');
      assert.ok(res.answerCards[0].rows.length >= 2);
      assert.equal(res.answerCards[1].queryName, 'queryWeekWorkload');
      assert.equal(res.answerCards[2].queryName, 'queryAttendanceSummary');
      assert.match(res.answerCards[2].headline, /Database Management Systems: 100%/);
      assert.equal(res.undoEntryIds.length, 0);
    }
    assert.equal(h.undoStack.size(), 0);
    assert.equal(h.getPersistCalls(), 0);
  });

  it('runs safe undoable mutations immediately with Done toast, resolves relative dates in code, and undoes cleanly', async () => {
    const h = createFixtureHarness();

    // Check deterministic relative date resolution
    assert.equal(resolveVoiceDateString('tomorrow', 'Asia/Kolkata', h.fixedNow), '2026-08-18');
    assert.equal(resolveVoiceDateString('next Tuesday', 'Asia/Kolkata', h.fixedNow), '2026-08-25');

    const res = await executeVoiceCommandPlan(
      {
        transcript: 'Add DBMS lab record due Friday 5pm, log 500ml water, start 90 second rest, open timetable',
        calls: [
          {
            id: 'a1',
            toolName: 'task_save',
            args: { title: 'DBMS lab record', courseId: 'DBMS', dueDateLocal: 'friday', dueTimeLocal: '5pm' },
          },
          { id: 'a2', toolName: 'logWater', args: { ml: 500, dateLocal: 'today' } },
          { id: 'a3', toolName: 'startRestTimer', args: { seconds: 90, label: 'Bench rest' } },
        ],
      },
      h,
      { now: h.fixedNow }
    );

    assert.equal(res.status, 'executed');
    if (res.status === 'executed') {
      assert.match(res.toastMessage, /^Done:/);
      assert.equal(res.undoEntryIds.length, 3);
      assert.equal(h.getState().tasks.length, 4);
      const added = h.getState().tasks.find((t) => t.title === 'DBMS lab record');
      assert.ok(added);
      assert.equal(added?.courseId, 'c_dbms');
      assert.equal(added?.dueAtUtc, '2026-08-21T11:30:00.000Z'); // Fri 2026-08-21 17:00 IST
      assert.equal(h.getState().dailyMetrics[0]?.waterLiters, 0.5);
      assert.equal(h.getState().activeRestTimer?.durationSec, 90);

      // Undo all 3 in reverse order
      for (const uid of [...res.undoEntryIds].reverse()) {
        const u = await h.dispatcher.undoById(uid);
        assert.equal(u.ok, true);
      }
      assert.equal(h.getState().tasks.length, 3);
      assert.equal(h.getState().dailyMetrics.length, 0);
      assert.equal(h.getState().activeRestTimer, null);
    }
  });

  it('requires 1-tap confirmation for task.delete and for bulk changes affecting > 3 items', async () => {
    const h = createFixtureHarness();

    // 1) Confirm-level task.delete
    const delPlan: VoiceCommandPlan = {
      transcript: 'Delete normalization worksheet',
      calls: [{ id: 'd1', toolName: 'task_delete', args: { id: 'Normalization Worksheet' } }],
    };
    const gate = await executeVoiceCommandPlan(delPlan, h, { now: h.fixedNow });
    assert.equal(gate.status, 'needs_confirmation');
    assert.equal(h.getState().tasks.length, 3); // Not deleted yet!

    const confirmed = await executeVoiceCommandPlan(delPlan, h, {
      now: h.fixedNow,
      confirmedByUser: true,
    });
    assert.equal(confirmed.status, 'executed');
    assert.equal(h.getState().tasks.length, 2);

    // Undo restores deleted task
    if (confirmed.status === 'executed') {
      await h.dispatcher.undoById(confirmed.undoEntryIds[0]);
      assert.equal(h.getState().tasks.length, 3);
    }

    // 2) Bulk > 3 items via habit.setAllForDate (4 habits > BULK_CONFIRM_THRESHOLD=3)
    assert.ok(h.getState().habits.length > BULK_CONFIRM_THRESHOLD);
    const bulkPlan: VoiceCommandPlan = {
      transcript: 'Check off all my habits today',
      calls: [{ id: 'b1', toolName: 'habit_setAllForDate', args: { dateLocal: 'today', completed: true } }],
    };
    const bulkGate = await executeVoiceCommandPlan(bulkPlan, h, { now: h.fixedNow });
    assert.equal(bulkGate.status, 'needs_confirmation');
    assert.match(bulkGate.status === 'needs_confirmation' ? bulkGate.reason : '', /4 items/);

    const bulkConfirmed = await executeVoiceCommandPlan(bulkPlan, h, {
      now: h.fixedNow,
      confirmedByUser: true,
    });
    assert.equal(bulkConfirmed.status, 'executed');
    assert.ok(h.getState().habits.every((hb) => hb.completedDates.includes('2026-08-17')));
  });

  it('shows editable review card on low confidence before mutating', async () => {
    const h = createFixtureHarness();

    const lowConfPlan: VoiceCommandPlan = {
      transcript: 'uh maybe log 40g protein',
      overallConfidence: LOW_CONFIDENCE_THRESHOLD - 0.15,
      calls: [{ id: 'lc1', toolName: 'logProtein', args: { grams: 40 }, confidence: 0.55 }],
    };

    const reviewRes = await executeVoiceCommandPlan(lowConfPlan, h, { now: h.fixedNow });
    assert.equal(reviewRes.status, 'needs_review');
    assert.equal(h.getState().dailyMetrics.length, 0);

    const applied = await executeVoiceCommandPlan(lowConfPlan, h, {
      now: h.fixedNow,
      confirmedByUser: true,
    });
    assert.equal(applied.status, 'needs_review');
    assert.equal(applied.confidence, 57);
    assert.equal(h.getState().dailyMetrics.length, 0);
  });

  it('stops sequentially on first runtime failure and reports completed, failed, and skipped steps clearly', async () => {
    const h = createFixtureHarness();
    // Call 1 (logWater) succeeds (persist call #1). Call 2 (logProtein) throws on persist call #2. Call 3 (startRestTimer) must be skipped!
    h.setFailPersistOnCall(2);

    const plan: VoiceCommandPlan = {
      transcript: 'Log 500ml water, log 30g protein, start 60s rest',
      calls: [
        { id: 's1', toolName: 'logWater', args: { ml: 500, dateLocal: 'today' } },
        { id: 's2', toolName: 'logProtein', args: { grams: 30, dateLocal: 'today' } },
        { id: 's3', toolName: 'startRestTimer', args: { seconds: 60 } },
      ],
    };

    const res = await executeVoiceCommandPlan(plan, h, { now: h.fixedNow });
    assert.equal(res.status, 'partial');
    if (res.status === 'partial') {
      assert.equal(res.completedSteps.length, 1);
      assert.equal(res.completedSteps[0].actionName, 'logWater');
      assert.equal(res.failedStep.toolName, 'logProtein');
      assert.equal(res.skippedSteps.length, 1);
      assert.equal(res.skippedSteps[0].toolName, 'startRestTimer');
      assert.equal(h.getState().activeRestTimer, null);
      // PR 4.2: completed step was auto-rolled back, so no undo entries remain.
      assert.equal(h.getState().dailyMetrics.length, 0);
      assert.equal(res.undoEntryIds.length, 0);
    }
  });

  it('detects ambiguous task references (Lab Report 4 vs Lab Report 5) and returns choice chips', () => {
    const h = createFixtureHarness();
    const res = resolveTaskReference('Lab Report', h.getState().tasks, h.getState().courses);
    assert.equal(res.status, 'ambiguous');
    if (res.status === 'ambiguous') {
      assert.equal(res.candidates.length, 2);
    }
  });
});

describe('S4a — Gym Voice Command Fixtures (9 commands)', () => {
  it('Fixture 1: "What is today\'s workout?" runs queryTodayWorkout with answer card and non-medical disclaimer', async () => {
    const h = createFixtureHarness();
    const res = await executeVoiceCommandPlan(
      {
        transcript: "What's today's workout?",
        calls: [{ id: 'g1', toolName: 'queryTodayWorkout', args: { dateLocal: 'today' } }],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(res.status, 'answered');
    if (res.status === 'answered') {
      assert.equal(res.answerCards.length, 1);
      assert.equal(res.answerCards[0].queryName, 'queryTodayWorkout');
      assert.ok(res.answerCards[0].rows.length >= 2);
      assert.match(res.answerCards[0].subtitle ?? '', /not medical advice/i);
    }
  });

  it('Fixture 2: "Start today\'s workout" creates an active workout session with default day focus', async () => {
    const h = createFixtureHarness();
    const res = await executeVoiceCommandPlan(
      {
        transcript: "Start today's workout",
        calls: [{ id: 'g2', toolName: 'startWorkout', args: {} }],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(res.status, 'executed');
    assert.ok(h.getState().activeWorkout);
    assert.ok((h.getState().activeWorkout?.focusTitle ?? '').length > 0);
  });

  it('Fixture 3: "Start a Push Day workout" sets custom focusTitle on activeWorkout', async () => {
    const h = createFixtureHarness();
    const res = await executeVoiceCommandPlan(
      {
        transcript: 'Start a Push Day workout',
        calls: [{ id: 'g3', toolName: 'startWorkout', args: { focusTitle: 'Push Day', dayOfWeek: 1 } }],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(res.status, 'executed');
    assert.equal(h.getState().activeWorkout?.focusTitle, 'Push Day');
    assert.equal(h.getState().activeWorkout?.dayOfWeek, 1);
  });

  it('Fixture 4: "Log bench press 8 reps at 60 kg" records exercise setLogs in kg', async () => {
    const h = createFixtureHarness();
    await executeVoiceCommandPlan(
      {
        transcript: 'Start Push Day',
        calls: [{ id: 'g4a', toolName: 'startWorkout', args: { focusTitle: 'Push Day' } }],
      },
      h,
      { now: h.fixedNow }
    );
    const res = await executeVoiceCommandPlan(
      {
        transcript: 'Log bench press 8 reps at 60 kg',
        calls: [
          {
            id: 'g4b',
            toolName: 'logWorkoutSet',
            args: { exerciseName: 'Barbell Bench Press', reps: 8, weightKg: 60, sets: 1, unit: 'kg' },
          },
        ],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(res.status, 'executed');
    const ex = h.getState().activeWorkout?.exercises.find((e) => e.exerciseId === 'ex_bench_barbell');
    assert.ok(ex);
    assert.equal(ex?.weightKg, 60);
    assert.equal(ex?.reps, '8');
    assert.ok((ex?.setLogs?.length ?? 0) >= 1);
    assert.equal(ex?.setLogs?.[0]?.completed, true);
  });

  it('Fixture 5: "Log 2 sets of squats 5 reps at 185 lb" converts lb to kg cleanly', async () => {
    const h = createFixtureHarness();
    await executeVoiceCommandPlan(
      {
        transcript: 'Start Legs Day',
        calls: [{ id: 'g5a', toolName: 'startWorkout', args: { focusTitle: 'Legs' } }],
      },
      h,
      { now: h.fixedNow }
    );
    const res = await executeVoiceCommandPlan(
      {
        transcript: 'Log 2 sets of back squats 5 reps at 185 lb',
        calls: [
          {
            id: 'g5b',
            toolName: 'logWorkoutSet',
            args: { exerciseName: 'Barbell Back Squat', reps: 5, weightKg: 185, sets: 2, unit: 'lb' },
          },
        ],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(res.status, 'executed');
    const ex = h.getState().activeWorkout?.exercises.find((e) => e.exerciseId === 'ex_back_squat' || e.exerciseId.includes('squat'));
    assert.ok(ex);
    assert.ok(Math.abs((ex?.weightKg ?? 0) - 83.91) < 0.15, `Expected ~83.91 kg, got ${ex?.weightKg}`);
    assert.equal(ex?.sets, 2);
  });

  it('Fixture 6: "Start a 90 second rest timer" sets activeRestTimer with end-timestamp metadata', async () => {
    const h = createFixtureHarness();
    const res = await executeVoiceCommandPlan(
      {
        transcript: 'Start a 90 second rest timer',
        calls: [{ id: 'g6', toolName: 'startRestTimer', args: { seconds: 90, label: 'Bench rest' } }],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(res.status, 'executed');
    assert.equal(h.getState().activeRestTimer?.durationSec, 90);
    assert.equal(h.getState().activeRestTimer?.label, 'Bench rest');
    assert.ok(h.getState().activeRestTimer?.startedAtUtc);
  });

  it('Fixture 7: "Finish my workout, felt strong" persists {dateLocal}_{sessionIndex} log and clears activeWorkout', async () => {
    const h = createFixtureHarness();
    await executeVoiceCommandPlan(
      {
        transcript: 'Start and log bench press',
        calls: [
          { id: 'g7a', toolName: 'startWorkout', args: { focusTitle: 'Push Day' } },
          { id: 'g7b', toolName: 'logWorkoutSet', args: { exerciseName: 'Barbell Bench Press', reps: 10, weightKg: 65, sets: 3 } },
        ],
      },
      h,
      { now: h.fixedNow }
    );
    const res = await executeVoiceCommandPlan(
      {
        transcript: 'Finish my workout, felt strong',
        calls: [{ id: 'g7c', toolName: 'finishWorkout', args: { notes: 'Felt strong', durationMinutes: 48 } }],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(res.status, 'executed');
    assert.equal(h.getState().activeWorkout, null);
    assert.equal(h.getState().workoutLogs.length, 1);
    assert.equal(h.getState().workoutLogs[0].id, '2026-08-17_1');
    assert.equal(h.getState().workoutLogs[0].durationMinutes, 48);
    assert.equal(h.getState().workoutLogs[0].notes, 'Felt strong');
  });

  it('Fixture 8: "How many workouts did I do this week?" runs queryWorkoutSummary after logging', async () => {
    const h = createFixtureHarness();
    const prep = await executeVoiceCommandPlan(
      {
        transcript: 'Start, log, and finish a quick session',
        calls: [
          { id: 'g8a', toolName: 'startWorkout', args: { focusTitle: 'Upper Body' } },
          { id: 'g8b', toolName: 'logWorkoutSet', args: { exerciseName: 'Pull-Ups', reps: 8, weightKg: 0, sets: 3 } },
          { id: 'g8c', toolName: 'finishWorkout', args: { durationMinutes: 35 } },
        ],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(prep.status, 'executed');
    const res = await executeVoiceCommandPlan(
      {
        transcript: 'How many workouts did I do this week?',
        calls: [{ id: 'g8d', toolName: 'queryWorkoutSummary', args: { lastDays: 7 } }],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(res.status, 'answered');
    if (res.status === 'answered') {
      assert.equal(res.answerCards[0].queryName, 'queryWorkoutSummary');
      assert.match(res.answerCards[0].headline, /1 session/i);
    }
  });

  it('Fixture 9: Chained gym flow ("Start workout, log set, 60s rest") and undo finishWorkout restores active session', async () => {
    const h = createFixtureHarness();
    const chain = await executeVoiceCommandPlan(
      {
        transcript: 'Start Legs, log RDL 10 reps at 70 kg, and start 60 second rest',
        calls: [
          { id: 'g9a', toolName: 'startWorkout', args: { focusTitle: 'Legs' } },
          { id: 'g9b', toolName: 'logWorkoutSet', args: { exerciseName: 'Romanian Deadlift', reps: 10, weightKg: 70, sets: 1 } },
          { id: 'g9c', toolName: 'startRestTimer', args: { seconds: 60 } },
        ],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(chain.status, 'executed');
    assert.equal(h.getState().activeWorkout?.focusTitle, 'Legs');
    assert.equal(h.getState().activeRestTimer?.durationSec, 60);

    const finished = await executeVoiceCommandPlan(
      {
        transcript: 'Finish workout',
        calls: [{ id: 'g9d', toolName: 'finishWorkout', args: { durationMinutes: 40 } }],
      },
      h,
      { now: h.fixedNow }
    );
    assert.equal(finished.status, 'executed');
    assert.equal(h.getState().workoutLogs.length, 1);
    assert.equal(h.getState().activeWorkout, null);

    if (finished.status === 'executed') {
      const undo = await h.dispatcher.undoById(finished.undoEntryIds[0]);
      assert.equal(undo.ok, true);
      assert.equal(h.getState().workoutLogs.length, 0);
      assert.equal(h.getState().activeWorkout?.focusTitle, 'Legs');
    }
  });
});

