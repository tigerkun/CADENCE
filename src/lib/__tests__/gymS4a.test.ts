import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CURATED_EXERCISES,
  EXERCISE_BY_ID,
  EXERCISE_LIBRARY_META,
  VALID_EQUIPMENT_CATEGORIES,
  VALID_MUSCLE_GROUPS,
  createGymSplitPreset,
  createStarterGymDays,
} from '../../data/exercises';
import {
  FITNESS_DISCLAIMER,
  buildWorkoutLogId,
  computeExerciseProgressionAndPR,
  computeRestRemainingSeconds,
  createRestTimerEndMs,
  detectExercisePR,
  getRecentlyTrainedMuscleGroups,
  kgToLb,
  lbToKg,
  selectBestExercisesForDay,
} from '../gymEngine';
import { deriveLoggedWorkoutDates } from '../semesterCalendar';
import {
  DEFAULT_GYM_EQUIPMENT,
  SCHEMA_VERSION,
  type DailyMetric,
  type GymDay,
  type WorkoutLog,
} from '../../types/cadence';

describe('S4a — Curated Exercise Library Integrity', () => {
  it('contains 40-60 curated hand-written exercises with unique IDs, valid muscles, valid equipment, cues, and valid substitutions', () => {
    assert.ok(
      CURATED_EXERCISES.length >= 40 && CURATED_EXERCISES.length <= 60,
      `Expected 40-60 curated exercises, got ${CURATED_EXERCISES.length}`
    );
    assert.equal(CURATED_EXERCISES.length, 51);
    assert.equal(EXERCISE_LIBRARY_META.count, CURATED_EXERCISES.length);
    assert.ok(EXERCISE_LIBRARY_META.license.length > 0);

    const seenIds = new Set<string>();
    const validMuscles = new Set<string>(VALID_MUSCLE_GROUPS);
    const validEquipment = new Set<string>(VALID_EQUIPMENT_CATEGORIES);

    for (const ex of CURATED_EXERCISES) {
      assert.equal(seenIds.has(ex.id), false, `Duplicate exercise ID: ${ex.id}`);
      seenIds.add(ex.id);

      assert.ok(ex.name.trim().length > 0, `Empty name for ${ex.id}`);
      assert.ok(validMuscles.has(ex.muscleGroup), `Invalid muscleGroup "${ex.muscleGroup}" on ${ex.id}`);
      assert.ok(ex.primaryMuscles.length >= 1, `Missing primaryMuscles on ${ex.id}`);
      assert.ok(validEquipment.has(ex.equipmentCategory), `Invalid equipmentCategory "${ex.equipmentCategory}" on ${ex.id}`);
      assert.ok(ex.formCue.trim().length >= 12, `Form cue too short on ${ex.id}`);
      assert.ok(ex.defaultSets >= 1 && ex.defaultSets <= 6, `Out-of-range defaultSets on ${ex.id}`);
      assert.ok(ex.defaultReps.trim().length > 0, `Missing defaultReps on ${ex.id}`);
      assert.ok(ex.level === 'beginner' || ex.level === 'intermediate', `Invalid level on ${ex.id}`);
      assert.ok(Array.isArray(ex.substitutions) && ex.substitutions.length >= 1, `Missing substitutions on ${ex.id}`);

      for (const subId of ex.substitutions) {
        assert.notEqual(subId, ex.id, `Self-substitution on ${ex.id}`);
        assert.ok(Boolean(EXERCISE_BY_ID[subId]), `Unknown substitution "${subId}" referenced by ${ex.id}`);
      }
    }
  });

  it('generates valid 7-day weekly split presets referencing only curated exercise IDs', () => {
    const presets = ['ppl', 'ppl6', 'upper_lower', 'bro', 'full_body'] as const;
    for (const preset of presets) {
      const days = createGymSplitPreset(preset, 'u_test');
      assert.equal(days.length, 7, `Preset ${preset} should produce 7 days`);
      const dows = new Set(days.map((d) => d.dayOfWeek));
      assert.equal(dows.size, 7, `Preset ${preset} should cover all 7 weekdays`);
      for (const day of days) {
        for (const slot of day.exercises) {
          assert.ok(Boolean(EXERCISE_BY_ID[slot.exerciseId]), `Preset ${preset} references unknown ID "${slot.exerciseId}"`);
        }
      }
    }
  });
});

describe('S4a — Deterministic Best-Exercise Selection (Equipment, Rotation, Recovery)', () => {
  const pushDay: GymDay = createStarterGymDays('u_test').find((d) => d.dayOfWeek === 1)!;

  it('filters out unavailable equipment and swaps in valid curated substitutions with explicit reason', () => {
    const res = selectBestExercisesForDay({
      gymDay: pushDay,
      dateLocal: '2026-08-17',
      availableEquipment: ['dumbbell', 'bodyweight'],
      workoutLogs: [],
      dailyMetrics: [],
      recoverySuggestionsEnabled: true,
    });

    assert.ok(res.exercises.length >= 3);
    for (const item of res.exercises) {
      assert.ok(
        item.exercise.equipmentCategory === 'dumbbell' || item.exercise.equipmentCategory === 'bodyweight',
        `Expected dumbbell/bodyweight only, got ${item.exercise.name} (${item.exercise.equipmentCategory})`
      );
    }
    assert.ok(res.reasons.some((r) => /equipment/i.test(r)), 'Expected equipment swap explanation');
    assert.equal(res.disclaimer, FITNESS_DISCLAIMER);
  });

  it('rotates accessory movements deterministically across ISO weeks while staying stable on the same date', () => {
    const week1A = selectBestExercisesForDay({
      gymDay: pushDay,
      dateLocal: '2026-08-17',
      availableEquipment: DEFAULT_GYM_EQUIPMENT,
      workoutLogs: [],
      dailyMetrics: [],
      recoverySuggestionsEnabled: true,
    });
    const week1B = selectBestExercisesForDay({
      gymDay: pushDay,
      dateLocal: '2026-08-17',
      availableEquipment: DEFAULT_GYM_EQUIPMENT,
      workoutLogs: [],
      dailyMetrics: [],
      recoverySuggestionsEnabled: true,
    });
    assert.deepEqual(
      week1A.exercises.map((e) => e.exercise.id),
      week1B.exercises.map((e) => e.exercise.id),
      'Same date must be deterministic'
    );

    const seenLists = new Set<string>();
    for (const dateLocal of ['2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07']) {
      const sel = selectBestExercisesForDay({
        gymDay: pushDay,
        dateLocal,
        availableEquipment: DEFAULT_GYM_EQUIPMENT,
        workoutLogs: [],
        dailyMetrics: [],
        recoverySuggestionsEnabled: true,
      });
      seenLists.add(sel.exercises.map((e) => e.exercise.id).join(','));
    }
    assert.ok(seenLists.size >= 2, 'Weekly rotation should vary accessory selection across weeks');
  });

  it('reduces volume and explains why when last night sleep is below 6 hours', () => {
    const lowSleepMetrics: DailyMetric[] = [
      {
        ownerId: 'u_test',
        dateLocal: '2026-08-17',
        sleepHours: 5.1,
        steps: 6000,
        source: 'manual',
        updatedAtUtc: '2026-08-17T06:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    const normal = selectBestExercisesForDay({
      gymDay: pushDay,
      dateLocal: '2026-08-17',
      availableEquipment: DEFAULT_GYM_EQUIPMENT,
      workoutLogs: [],
      dailyMetrics: [],
      recoverySuggestionsEnabled: true,
    });
    const lowSleep = selectBestExercisesForDay({
      gymDay: pushDay,
      dateLocal: '2026-08-17',
      availableEquipment: DEFAULT_GYM_EQUIPMENT,
      workoutLogs: [],
      dailyMetrics: lowSleepMetrics,
      recoverySuggestionsEnabled: true,
    });

    assert.equal(lowSleep.recoveryAdjusted, true);
    assert.equal(lowSleep.lowSleepDetected, true);
    assert.ok(lowSleep.reasons.some((r) => /5\.1h/i.test(r) && /<6h/i.test(r)));
    const normalTotalSets = normal.exercises.reduce((s, e) => s + e.recommendedSets, 0);
    const lowSleepTotalSets = lowSleep.exercises.reduce((s, e) => s + e.recommendedSets, 0);
    assert.ok(lowSleepTotalSets < normalTotalSets, 'Low sleep should lower total recommended sets');

    // Respects recoverySuggestionsEnabled = false
    const disabled = selectBestExercisesForDay({
      gymDay: pushDay,
      dateLocal: '2026-08-17',
      availableEquipment: DEFAULT_GYM_EQUIPMENT,
      workoutLogs: [],
      dailyMetrics: lowSleepMetrics,
      recoverySuggestionsEnabled: false,
    });
    assert.equal(disabled.recoveryAdjusted, false);
    assert.equal(
      disabled.exercises.reduce((s, e) => s + e.recommendedSets, 0),
      normalTotalSets
    );
  });

  it('detects muscle groups trained in the last 48h and trims volume or swaps for recovery', () => {
    const recentLogs: WorkoutLog[] = [
      {
        ownerId: 'u_test',
        id: '2026-08-16_1',
        dateLocal: '2026-08-16',
        sessionIndex: 1,
        dayOfWeek: 0,
        focusTitle: 'Chest & Shoulders',
        durationMinutes: 50,
        exercises: [
          { exerciseId: 'ex_bench_barbell', sets: 4, reps: '8', weightKg: 60, completedSets: 4 },
          { exerciseId: 'ex_ohp_barbell', sets: 3, reps: '8', weightKg: 40, completedSets: 3 },
        ],
        loggedAtUtc: '2026-08-16T12:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    const recentMuscles = getRecentlyTrainedMuscleGroups(recentLogs, '2026-08-17');
    assert.ok(recentMuscles.has('Chest'));
    assert.ok(recentMuscles.has('Shoulders'));

    const res = selectBestExercisesForDay({
      gymDay: pushDay,
      dateLocal: '2026-08-17',
      availableEquipment: DEFAULT_GYM_EQUIPMENT,
      workoutLogs: recentLogs,
      dailyMetrics: [],
      recoverySuggestionsEnabled: true,
    });

    assert.equal(res.recoveryAdjusted, true);
    assert.ok(res.recentlyTrainedMuscles.includes('Chest'));
    assert.ok(res.reasons.some((r) => /48h/i.test(r)));
  });
});

describe('S4a — Progression, PR Detection, Rest Timer, Multi-Session IDs & kg/lb Round-Trip', () => {
  it('prefills "same as last time", gives progressive overload hint when all sets completed, and detects PRs', () => {
    const history: WorkoutLog[] = [
      {
        ownerId: 'u_test',
        id: '2026-08-10_1',
        dateLocal: '2026-08-10',
        sessionIndex: 1,
        dayOfWeek: 1,
        focusTitle: 'Push',
        durationMinutes: 45,
        exercises: [
          {
            exerciseId: 'ex_bench_barbell',
            sets: 3,
            reps: '8',
            weightKg: 60,
            completedSets: 3,
            setLogs: [
              { reps: '8', weightKg: 60, completed: true },
              { reps: '8', weightKg: 60, completed: true },
              { reps: '8', weightKg: 60, completed: true },
            ],
          },
        ],
        loggedAtUtc: '2026-08-10T12:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    const progKg = computeExerciseProgressionAndPR('ex_bench_barbell', history, 'kg');
    assert.equal(progKg.lastCompletedAllSets, true);
    assert.equal(progKg.lastSetLogs.length, 3);
    assert.equal(progKg.suggestedNextWeightKg, 62.5);
    assert.match(progKg.overloadHint ?? '', /\+2\.5 kg/);

    const progLb = computeExerciseProgressionAndPR('ex_bench_barbell', history, 'lb');
    assert.match(progLb.overloadHint ?? '', /\+5 lb/);

    // PR detection: 62.5 kg x 8 beats 60 kg x 8
    const pr = detectExercisePR('ex_bench_barbell', 62.5, 8, history);
    assert.equal(pr.isPR, true);
    assert.equal(pr.isWeightPR, true);

    // Non-PR: 55 kg x 6 does not beat 60 kg x 8
    const noPr = detectExercisePR('ex_bench_barbell', 55, 6, history);
    assert.equal(noPr.isPR, false);
  });

  it('computes rest timer remaining seconds from end timestamp across backgrounding gaps', () => {
    const startMs = Date.UTC(2026, 7, 17, 10, 0, 0);
    const endMs = createRestTimerEndMs(90, startMs);
    assert.equal(computeRestRemainingSeconds(endMs, startMs), 90);
    // Simulate app backgrounded for 47.4 seconds
    assert.equal(computeRestRemainingSeconds(endMs, startMs + 47_400), 43);
    // Simulate app returning 30 seconds after expiry
    assert.equal(computeRestRemainingSeconds(endMs, startMs + 120_000), 0);
  });

  it('generates sequential {dateLocal}_{sessionIndex} log IDs for multiple sessions per day and drives calendar check marks', () => {
    const logs: WorkoutLog[] = [];
    const first = buildWorkoutLogId('2026-08-18', logs);
    assert.equal(first.id, '2026-08-18_1');
    assert.equal(first.sessionIndex, 1);

    logs.push({
      ownerId: 'u_test',
      id: first.id,
      dateLocal: '2026-08-18',
      sessionIndex: first.sessionIndex,
      dayOfWeek: 2,
      focusTitle: 'Morning Push',
      durationMinutes: 40,
      exercises: [],
      loggedAtUtc: '2026-08-18T02:30:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    });
    const second = buildWorkoutLogId('2026-08-18', logs);
    assert.equal(second.id, '2026-08-18_2');
    assert.equal(second.sessionIndex, 2);

    logs.push({
      ownerId: 'u_test',
      id: second.id,
      dateLocal: '2026-08-18',
      sessionIndex: second.sessionIndex,
      dayOfWeek: 2,
      focusTitle: 'Evening Conditioning',
      durationMinutes: 25,
      exercises: [],
      loggedAtUtc: '2026-08-18T12:30:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    });
    const third = buildWorkoutLogId('2026-08-18', logs);
    assert.equal(third.id, '2026-08-18_3');
    assert.equal(third.sessionIndex, 3);

    // Calendar check marks derived directly from workoutLogs
    const loggedMap = deriveLoggedWorkoutDates(logs);
    assert.equal(loggedMap.get('2026-08-18')?.length, 2);
    assert.equal(loggedMap.has('2026-08-19'), false);
  });

  it('round-trips kg <-> lb conversions accurately across realistic gym weights', () => {
    const sampleKg = [2.5, 10, 20, 42.5, 60, 82.5, 100, 140, 182.5];
    for (const kg of sampleKg) {
      const lb = kgToLb(kg);
      const backToKg = lbToKg(lb);
      assert.ok(Math.abs(backToKg - kg) < 0.02, `kg->lb->kg drift for ${kg}: ${lb} -> ${backToKg}`);
    }

    const sampleLb = [10, 45, 95, 135, 185, 225, 315];
    for (const lb of sampleLb) {
      const kg = lbToKg(lb);
      const backToLb = kgToLb(kg);
      assert.ok(Math.abs(backToLb - lb) < 0.05, `lb->kg->lb drift for ${lb}: ${kg} -> ${backToLb}`);
    }
  });
});
