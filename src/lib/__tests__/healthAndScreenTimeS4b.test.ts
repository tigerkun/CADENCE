import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  HealthPayloadSchema,
  getLatestHealthWebhookTimestamp,
  mergeDailyMetricPayload,
  mergeShortcutHealthEntry,
  verifyHealthSecret,
} from '../healthWebhook';
import {
  ScreenTimeResponseSchema,
  applyConfirmedScreenTime,
  buildWeeklyScreenTimeTrend,
  formatMinutesAsHoursMinutes,
  parseScreenTimeModelOutput,
} from '../screenTime';
import { FITNESS_DISCLAIMER, computeRecoverySummary } from '../gymEngine';
import { verifyShortcutSecretConstantTime } from '../personalAuth';
import { createDefaultProfile } from '../../data/sampleCampus';
import {
  SCHEMA_VERSION,
  type CadenceBackupPayload,
  type DailyMetric,
  type WorkoutLog,
} from '../../types/cadence';

describe('S4b — Health Webhook Auth, Range Validation & Idempotent Per-Field Merge', () => {
  const SECRET = 'cadence_test_secret_9876543210';

  it('enforces constant-time SHORTCUT_SECRET verification and never counts /api/health toward AI quota', () => {
    assert.equal(verifyHealthSecret(undefined, SECRET), false);
    assert.equal(verifyHealthSecret('', SECRET), false);
    assert.equal(verifyHealthSecret('wrong_secret_value_123456', SECRET), false);
    assert.equal(verifyHealthSecret(SECRET, 'too_short'), false);
    assert.equal(verifyHealthSecret(SECRET, SECRET), true);
    assert.equal(verifyShortcutSecretConstantTime(SECRET, SECRET), true);
    assert.equal(verifyShortcutSecretConstantTime('wrong_secret', SECRET), false);

    // Static guard: /api/health handler in server.ts MUST NOT call consumeDailyAiQuota
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    const healthRouteMatch = serverSrc.match(
      /app\.post\('\/api\/health',\s*requireShortcutSecret[\s\S]*?app\.post\('\/api\/health\/test'/
    );
    assert.ok(healthRouteMatch, 'Could not locate /api/health route in server.ts');
    assert.equal(
      healthRouteMatch[0].includes('consumeDailyAiQuota'),
      false,
      '/api/health must NEVER count against daily AI cap'
    );
  });

  it('rejects out-of-range, invalid-date, and empty health payloads with clear errors', () => {
    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ['empty payload', {}],
      ['negative steps', { steps: -10 }],
      ['steps > 100000', { steps: 150000 }],
      ['non-integer steps', { steps: 4200.5 }],
      ['activeCalories > 10000', { activeCaloriesKcal: 12000 }],
      ['sleepHours > 24', { sleepHours: 25.5 }],
      ['RHR < 30', { restingHeartRateBpm: 20 }],
      ['RHR > 220', { restingHeartRateBpm: 250 }],
      ['waterLiters > 20', { waterLiters: 25 }],
      ['proteinGrams > 500', { proteinGrams: 600 }],
      ['impossible calendar date', { dateLocal: '2026-02-30', steps: 5000 }],
    ];

    for (const [label, payload] of invalidCases) {
      const parsed = HealthPayloadSchema.safeParse(payload);
      assert.equal(parsed.success, false, `Expected rejection for ${label}`);
    }

    const valid = HealthPayloadSchema.safeParse({
      dateLocal: '2026-08-18',
      steps: 8500,
      activeCaloriesKcal: 420,
      sleepHours: 7.3,
      restingHeartRateBpm: 58,
      waterLiters: 2.5,
      proteinGrams: 115,
    });
    assert.equal(valid.success, true);
  });

  it('merges repeated health webhooks idempotently per field (last write wins per field) and tracks lastWebhookReceivedAtUtc', () => {
    // 1) Server inbox per-field merge
    const firstInbox = mergeShortcutHealthEntry(
      undefined,
      { sleepHours: 7.2, steps: 4100, restingHeartRateBpm: 58 },
      { id: 'hlth_1', dateLocal: '2026-08-18', nowIso: '2026-08-18T02:00:00.000Z' }
    );
    const secondInbox = mergeShortcutHealthEntry(
      firstInbox,
      { steps: 9400, waterLiters: 2.4, proteinGrams: 110 },
      { id: 'hlth_2', dateLocal: '2026-08-18', nowIso: '2026-08-18T14:00:00.000Z' }
    );
    assert.equal(secondInbox.sleepHours, 7.2, 'sleepHours from first webhook must be preserved');
    assert.equal(secondInbox.restingHeartRateBpm, 58, 'RHR from first webhook must be preserved');
    assert.equal(secondInbox.steps, 9400, 'steps must update to latest write');
    assert.equal(secondInbox.waterLiters, 2.4);
    assert.equal(secondInbox.proteinGrams, 110);

    // 2) Client dailyMetrics per-field merge preserves existing screenTimeMinutes + topApps
    const existingMetric: DailyMetric = {
      ownerId: 'u_test',
      dateLocal: '2026-08-18',
      screenTimeMinutes: 195,
      topApps: [{ name: 'Safari', minutes: 70 }],
      source: 'screenshot',
      updatedAtUtc: '2026-08-18T01:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    };

    const merged = mergeDailyMetricPayload(existingMetric, secondInbox, {
      ownerId: 'u_test',
      dateLocal: '2026-08-18',
      nowIso: '2026-08-18T14:00:00.000Z',
      source: 'ios_shortcut',
    });

    assert.equal(merged.sleepHours, 7.2);
    assert.equal(merged.steps, 9400);
    assert.equal(merged.waterLiters, 2.4);
    assert.equal(merged.proteinGrams, 110);
    assert.equal(merged.screenTimeMinutes, 195, 'Screen Time must be preserved across health webhook merge');
    assert.equal(merged.topApps?.[0]?.name, 'Safari');
    assert.equal(merged.lastWebhookReceivedAtUtc, '2026-08-18T14:00:00.000Z');
    assert.equal(getLatestHealthWebhookTimestamp([merged]), '2026-08-18T14:00:00.000Z');
  });
});

describe('S4b — Recovery Summary vs 14-Day Personal Baseline', () => {
  function make14DayBaseline(): DailyMetric[] {
    const rows: DailyMetric[] = [];
    for (let d = 4; d <= 17; d++) {
      rows.push({
        ownerId: 'u_test',
        dateLocal: `2026-08-${String(d).padStart(2, '0')}`,
        sleepHours: 7.5,
        steps: 8000,
        restingHeartRateBpm: 58,
        source: 'ios_shortcut',
        updatedAtUtc: `2026-08-${String(d).padStart(2, '0')}T02:00:00.000Z`,
        schemaVersion: SCHEMA_VERSION,
      });
    }
    return rows;
  }

  it('compares today sleep, steps, and resting HR against 14-day average with plain non-medical wording', () => {
    const baseline = make14DayBaseline();

    // Case 1: Good recovery
    const good = computeRecoverySummary(
      [
        ...baseline,
        {
          ownerId: 'u_test',
          dateLocal: '2026-08-18',
          sleepHours: 7.8,
          steps: 9200,
          restingHeartRateBpm: 57,
          source: 'ios_shortcut',
          updatedAtUtc: '2026-08-18T02:00:00.000Z',
          schemaVersion: SCHEMA_VERSION,
        },
      ],
      '2026-08-18'
    );
    assert.equal(good.status, 'good');
    assert.equal(good.lowSleep, false);
    assert.equal(good.elevatedRhr, false);
    assert.equal(good.sleep.avg14d, 7.5);
    assert.equal(good.sleep.delta, 0.3);
    assert.equal(good.steps.avg14d, 8000);
    assert.equal(good.steps.delta, 1200);
    assert.equal(good.restingHr.avg14d, 58);
    assert.equal(good.restingHr.delta, -1);
    assert.equal(good.disclaimer, FITNESS_DISCLAIMER);

    // Case 2: Short sleep (<6h) + elevated RHR (+6 bpm) -> take_it_easy
    const fatigued = computeRecoverySummary(
      [
        ...baseline,
        {
          ownerId: 'u_test',
          dateLocal: '2026-08-18',
          sleepHours: 5.2,
          steps: 4500,
          restingHeartRateBpm: 64,
          source: 'ios_shortcut',
          updatedAtUtc: '2026-08-18T02:00:00.000Z',
          schemaVersion: SCHEMA_VERSION,
        },
      ],
      '2026-08-18'
    );
    assert.equal(fatigued.status, 'take_it_easy');
    assert.equal(fatigued.lowSleep, true);
    assert.equal(fatigued.elevatedRhr, true);
    assert.match(fatigued.guidance, /under 6h/i);
    assert.doesNotMatch(fatigued.guidance, /diagnos|disease|arrhythmia|tachycardia/i);

    // Case 3: No today data
    const noData = computeRecoverySummary(baseline, '2026-08-18');
    assert.equal(noData.status, 'no_data');
    assert.equal(noData.sleep.avg14d, 7.5);
    assert.equal(noData.disclaimer, FITNESS_DISCLAIMER);
  });
});

describe('S4b — Screen Time Schema Validation, Confirm-Before-Save & Weekly Trend', () => {
  it('validates mocked model output with totalMinutes + topApps[] and rejects malformed output', () => {
    const mockedValid = {
      dateLocal: '2026-08-18',
      totalMinutes: 218,
      topApps: [
        { name: 'YouTube', minutes: 42 },
        { name: 'Instagram', minutes: 74 },
        { name: 'WhatsApp', minutes: 35 },
      ],
      confidence: 'high',
      summary: '3h 38m total led by Instagram and YouTube.',
    };

    const parsed = parseScreenTimeModelOutput(mockedValid, '2026-08-18');
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.draft.totalMinutes, 218);
      assert.equal(parsed.draft.topApps.length, 3);
      // Sorted descending by minutes
      assert.equal(parsed.draft.topApps[0].name, 'Instagram');
      assert.equal(parsed.draft.topApps[0].minutes, 74);
    }

    // Missing dateLocal falls back to todayLocal
    const fallback = parseScreenTimeModelOutput(
      { dateLocal: null, totalMinutes: 150, topApps: [], confidence: 'low', summary: '2h 30m total.' },
      '2026-08-18'
    );
    assert.equal(fallback.ok, true);
    if (fallback.ok) assert.equal(fallback.draft.dateLocal, '2026-08-18');

    // Invalid payloads rejected strictly
    assert.equal(ScreenTimeResponseSchema.safeParse({ totalMinutes: -5, confidence: 'high', summary: 'bad' }).success, false);
    assert.equal(ScreenTimeResponseSchema.safeParse({ totalMinutes: 2000, confidence: 'high', summary: 'bad' }).success, false);
    assert.equal(
      ScreenTimeResponseSchema.safeParse({
        totalMinutes: 120,
        topApps: [{ name: '', minutes: 20 }],
        confidence: 'high',
        summary: 'bad app',
      }).success,
      false
    );
  });

  it('only writes Screen Time upon explicit confirm and computes 7-day trend vs gentle daily goal', () => {
    const initial: DailyMetric[] = [
      {
        ownerId: 'u_test',
        dateLocal: '2026-08-16',
        screenTimeMinutes: 180,
        topApps: [{ name: 'Notion', minutes: 60 }],
        source: 'screenshot',
        updatedAtUtc: '2026-08-16T15:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
      {
        ownerId: 'u_test',
        dateLocal: '2026-08-17',
        screenTimeMinutes: 290,
        topApps: [{ name: 'YouTube', minutes: 120 }],
        source: 'screenshot',
        updatedAtUtc: '2026-08-17T15:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
      {
        ownerId: 'u_test',
        dateLocal: '2026-08-18',
        sleepHours: 7.4,
        steps: 8100,
        source: 'ios_shortcut',
        updatedAtUtc: '2026-08-18T02:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    const { updatedMetric, nextMetrics } = applyConfirmedScreenTime(
      initial,
      {
        dateLocal: '2026-08-18',
        totalMinutes: 210,
        topApps: [
          { name: 'Safari', minutes: 65 },
          { name: 'WhatsApp', minutes: 45 },
        ],
      },
      'u_test',
      '2026-08-18T16:00:00.000Z'
    );

    // Existing health fields preserved!
    assert.equal(updatedMetric.sleepHours, 7.4);
    assert.equal(updatedMetric.steps, 8100);
    assert.equal(updatedMetric.screenTimeMinutes, 210);
    assert.equal(updatedMetric.topApps?.length, 2);

    const trend = buildWeeklyScreenTimeTrend(nextMetrics, '2026-08-18', 240);
    assert.equal(trend.days.length, 7);
    assert.equal(trend.loggedDays, 3);
    assert.equal(trend.daysOverGoal, 1);
    assert.equal(trend.avgMinutes, Math.round((180 + 290 + 210) / 3));
    assert.equal(formatMinutesAsHoursMinutes(218), '3h 38m');
  });
});

describe('S4b — Backup JSON Round-Trip Includes All S4 Fields', () => {
  it('preserves S4 profile preferences, setLogs/prHit on workoutLogs, and topApps/lastWebhookReceivedAtUtc on dailyMetrics', () => {
    const profile = {
      ...createDefaultProfile('u_test'),
      gymSplitPreset: 'upper_lower' as const,
      gymEquipment: ['dumbbell', 'bodyweight'] as const,
      weightUnit: 'lb' as const,
      defaultRestSeconds: 120,
      recoverySuggestionsEnabled: false,
      wakeLockEnabled: false,
      screenTimeGoalMinutes: 180,
    };

    const workoutLog: WorkoutLog = {
      ownerId: 'u_test',
      id: '2026-08-18_1',
      dateLocal: '2026-08-18',
      sessionIndex: 1,
      dayOfWeek: 2,
      focusTitle: 'Upper Body',
      durationMinutes: 45,
      exercises: [
        {
          exerciseId: 'ex_bench_barbell',
          sets: 2,
          reps: '8',
          weightKg: 62.5,
          completedSets: 2,
          setLogs: [
            { reps: '8', weightKg: 62.5, completed: true },
            { reps: '8', weightKg: 62.5, completed: true },
          ],
          prHit: true,
        },
      ],
      loggedAtUtc: '2026-08-18T12:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    };

    const metric: DailyMetric = {
      ownerId: 'u_test',
      dateLocal: '2026-08-18',
      sleepHours: 7.4,
      steps: 8240,
      waterLiters: 2.5,
      proteinGrams: 115,
      screenTimeMinutes: 195,
      topApps: [{ name: 'Safari', minutes: 60 }],
      lastWebhookReceivedAtUtc: '2026-08-18T02:15:00.000Z',
      source: 'ios_shortcut',
      updatedAtUtc: '2026-08-18T02:15:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    };

    const { ownerId: _o, ...cleanProfile } = profile;
    const backup: CadenceBackupPayload = {
      schemaVersion: SCHEMA_VERSION,
      exportedAtUtc: '2026-08-18T17:00:00.000Z',
      profile: { ...cleanProfile, gymEquipment: [...cleanProfile.gymEquipment] },
      academicTerm: {
        semesterStartDate: '2026-07-20',
        semesterEndDate: '2026-12-05',
        schemaVersion: SCHEMA_VERSION,
        updatedAtUtc: '2026-08-18T17:00:00.000Z',
      },
      academicEvents: [],
      dayOrderOverrides: [],
      courses: [],
      attendanceLogs: [],
      tasks: [],
      messSchedule: {
        ownerId: 'u_test',
        cycleWeeks: 1,
        cycleStartDate: '2026-08-01',
        offDates: [],
        days: {},
        schemaVersion: SCHEMA_VERSION,
      },
      gymDays: [],
      workoutLogs: [workoutLog],
      payments: [],
      recurringDues: [],
      dailyMetrics: [metric],
      habits: [],
    };

    const restored = JSON.parse(JSON.stringify(backup)) as CadenceBackupPayload;
    assert.deepEqual(restored.profile.gymEquipment, ['dumbbell', 'bodyweight']);
    assert.equal(restored.profile.weightUnit, 'lb');
    assert.equal(restored.profile.defaultRestSeconds, 120);
    assert.equal(restored.profile.recoverySuggestionsEnabled, false);
    assert.equal(restored.profile.wakeLockEnabled, false);
    assert.equal(restored.profile.screenTimeGoalMinutes, 180);
    assert.equal(restored.workoutLogs[0].exercises[0].prHit, true);
    assert.equal(restored.workoutLogs[0].exercises[0].setLogs?.length, 2);
    assert.equal(restored.dailyMetrics[0].topApps?.[0]?.name, 'Safari');
    assert.equal(restored.dailyMetrics[0].lastWebhookReceivedAtUtc, '2026-08-18T02:15:00.000Z');
  });
});
