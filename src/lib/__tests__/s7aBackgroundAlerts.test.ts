import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildWebPushPayload,
  constantTimeEqual,
  createInitialAlertState,
  isWithinQuietHours,
  runBackgroundAlertTick,
  type PushDeliverySender,
  type PushNotificationPayload,
} from '../backgroundAlertsEngine';
import {
  ALL_ALERT_KINDS,
  DEFAULT_BACKGROUND_ALERT_PREFS,
  type AlertStateDoc,
  type PushSubscriptionsDoc,
  type ReminderPlanDoc,
} from '../backgroundAlertsTypes';
import { generateReminderPlan } from '../reminderPlan';
import {
  createCountingMemoryDocStore,
  createFirestoreServerDocStore,
  serverOnlyPaths,
} from '../serverFirestoreStore';

const TEST_UID = 'owner_uid_s7_lite';

describe('S7-lite — Cron Tick, 48h Reminder Plan, Quiet Hours, Cap, Grouping, Dry-Run & Firestore Auth Diagnostics', () => {
  it('1. enforces constant-time X-Cron-Secret matching and strictly excludes Google OAuth / polling alert kinds', () => {
    assert.equal(constantTimeEqual('super-secret-cron-token-1234', 'super-secret-cron-token-1234'), true);
    assert.equal(constantTimeEqual('super-secret-cron-token-1234', 'super-secret-cron-token-1235'), false);
    assert.equal(constantTimeEqual('', ''), false);

    // Strictly the 7 Cadence-originated reminder kinds (NO classroom/email polling)
    assert.deepEqual(ALL_ALERT_KINDS, [
      'class',
      'meal',
      'task',
      'reminder',
      'study_block',
      'gym',
      'exam',
    ]);
    assert.equal(DEFAULT_BACKGROUND_ALERT_PREFS.enabled, false);
  });

  it('2. respects env kill switch (BACKGROUND_ALERTS=off) and user kill switch (prefs.enabled=false) with zero sends', async () => {
    const store = createCountingMemoryDocStore();
    const now = new Date('2026-12-05T03:30:00.000Z'); // 09:00 IST

    const envOff = await runBackgroundAlertTick({
      uid: TEST_UID,
      nowUtc: now,
      envBackgroundAlertsOn: false,
      store,
    });
    assert.equal(envOff.ok, false);
    assert.equal(envOff.skippedReason, 'env_off');
    assert.equal(store.getReadCount(), 0);

    const userOff = await runBackgroundAlertTick({
      uid: TEST_UID,
      nowUtc: now,
      envBackgroundAlertsOn: true,
      store,
    });
    assert.equal(userOff.ok, true);
    assert.equal(userOff.skippedReason, 'user_kill_switch_off');
    assert.equal(userOff.sentCount, 0);
    assert.ok(store.getReadCount() <= 5);
  });

  it('3. delivers due reminders, stays strictly <= 5 Firestore reads/tick, and deduplicates across repeated ticks', async () => {
    const paths = serverOnlyPaths(TEST_UID);
    const now = new Date('2026-12-05T03:15:00.000Z'); // 08:45 IST
    const state = createInitialAlertState(now);
    state.prefs.enabled = true;

    const plan: ReminderPlanDoc = {
      generatedAtUtc: '2026-12-05T02:00:00.000Z',
      horizonHours: 48,
      timeZone: 'Asia/Kolkata',
      entries: [
        {
          id: 'class_cs301_2026-12-05_09:00',
          atUtc: '2026-12-05T03:12:00.000Z', // 3 min ago (within 15-min lookback)
          kind: 'class',
          title: 'CS301 starts at 09:00',
          body: 'Leave in 18m (8m walk) · LH-201',
          deepLink: '/?tab=timetable',
        },
      ],
    };

    const subs: PushSubscriptionsDoc = {
      updatedAtUtc: now.toISOString(),
      subscriptions: [
        {
          id: 'dev1',
          endpoint: 'https://web.push.apple.com/s7-lite-dev-1',
          keys: { p256dh: 'BKey12345678901234567890', auth: 'Auth12345678' },
          createdAtUtc: now.toISOString(),
        },
      ],
    };

    const store = createCountingMemoryDocStore({
      [paths.alertState]: state,
      [paths.reminderPlan]: plan,
      [paths.pushSubscriptions]: subs,
    });

    const delivered: PushNotificationPayload[] = [];
    const sender: PushDeliverySender = {
      async send(_sub, payload) {
        delivered.push(payload);
        return { ok: true, statusCode: 201 };
      },
    };

    const tick1 = await runBackgroundAlertTick({
      uid: TEST_UID,
      nowUtc: now,
      envBackgroundAlertsOn: true,
      store,
      pushSender: sender,
    });

    assert.equal(tick1.ok, true);
    assert.equal(tick1.sentCount, 1);
    assert.equal(tick1.reminderPlanStale, false);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].renotify, false);
    assert.ok(store.getReadCount() <= 5, `Expected <= 5 Firestore reads/tick, got ${store.getReadCount()}`);
    assert.equal(store.getReadCount(), 3, 'S7-lite tick should use at most 3 reads (state + plan + subs)');

    // Second tick 1 minute later -> idempotent dedupe: zero duplicate sends
    store.resetCounts();
    const tick2 = await runBackgroundAlertTick({
      uid: TEST_UID,
      nowUtc: new Date('2026-12-05T03:16:00.000Z'),
      envBackgroundAlertsOn: true,
      store,
      pushSender: sender,
    });
    assert.equal(tick2.sentCount, 0);
    assert.equal(delivered.length, 1);
    assert.ok(store.getReadCount() <= 5);
  });

  it('4. enforces overnight quiet hours, per-kind toggles, daily push cap, and 5-min burst grouping', async () => {
    const paths = serverOnlyPaths(TEST_UID);

    // Overnight quiet hours 22:30 -> 07:30 IST
    const nightUtc = new Date('2026-12-05T17:45:00.000Z'); // 23:15 IST
    const dayUtc = new Date('2026-12-05T04:30:00.000Z'); // 10:00 IST
    assert.equal(isWithinQuietHours(nightUtc, '22:30', '07:30', 'Asia/Kolkata'), true);
    assert.equal(isWithinQuietHours(dayUtc, '22:30', '07:30', 'Asia/Kolkata'), false);

    // Burst of 3 due task alerts + 1 disabled meal alert during daytime with cap=1
    const state = createInitialAlertState(dayUtc);
    state.prefs.enabled = true;
    state.prefs.dailyPushCap = 1;
    state.prefs.kindToggles.meal = false;

    const plan: ReminderPlanDoc = {
      generatedAtUtc: dayUtc.toISOString(),
      horizonHours: 48,
      timeZone: 'Asia/Kolkata',
      entries: [
        { id: 't1', atUtc: '2026-12-05T04:25:00.000Z', kind: 'task', title: 'Lab 1', body: 'Due today', deepLink: '/?tab=tasks' },
        { id: 't2', atUtc: '2026-12-05T04:26:00.000Z', kind: 'task', title: 'Lab 2', body: 'Due today', deepLink: '/?tab=tasks' },
        { id: 't3', atUtc: '2026-12-05T04:27:00.000Z', kind: 'task', title: 'Lab 3', body: 'Due today', deepLink: '/?tab=tasks' },
        { id: 'm1', atUtc: '2026-12-05T04:28:00.000Z', kind: 'meal', title: 'Lunch', body: 'Paneer', deepLink: '/?tab=gym_mess&subtab=mess' },
        { id: 'r1', atUtc: '2026-12-05T04:29:00.000Z', kind: 'reminder', title: 'Pay rent', body: 'Due', deepLink: '/?tab=life' },
      ],
    };

    const store = createCountingMemoryDocStore({
      [paths.alertState]: state,
      [paths.reminderPlan]: plan,
    });

    const tick = await runBackgroundAlertTick({
      uid: TEST_UID,
      nowUtc: dayUtc,
      envBackgroundAlertsOn: true,
      store,
    });

    // 3 task alerts grouped into 1 push ("3 new task alerts"), meal suppressed (disabled), reminder suppressed (daily cap=1)
    assert.equal(tick.sentCount, 1);
    assert.equal(tick.wouldSend[0].title, '3 new task alerts');
    assert.equal(tick.suppressedDisabledCount, 1);
    assert.equal(tick.suppressedCapCount, 1);

    // Nighttime quiet hours suppress all sends
    const quietState = createInitialAlertState(nightUtc);
    quietState.prefs.enabled = true;
    const quietPlan: ReminderPlanDoc = {
      generatedAtUtc: nightUtc.toISOString(),
      horizonHours: 48,
      timeZone: 'Asia/Kolkata',
      entries: [
        { id: 'night_1', atUtc: '2026-12-05T17:40:00.000Z', kind: 'reminder', title: 'Late reminder', body: 'Quiet', deepLink: '/?tab=today' },
      ],
    };
    const quietStore = createCountingMemoryDocStore({
      [paths.alertState]: quietState,
      [paths.reminderPlan]: quietPlan,
    });
    const quietTick = await runBackgroundAlertTick({
      uid: TEST_UID,
      nowUtc: nightUtc,
      envBackgroundAlertsOn: true,
      store: quietStore,
    });
    assert.equal(quietTick.sentCount, 0);
    assert.equal(quietTick.suppressedQuietCount, 1);
  });

  it('5. dry-run simulates what would be sent without sending pushes or mutating Firestore state', async () => {
    const paths = serverOnlyPaths(TEST_UID);
    const now = new Date('2026-12-05T04:30:00.000Z');
    const state = createInitialAlertState(now);
    state.prefs.enabled = false; // Even when kill switch is OFF, dry-run previews!
    const plan: ReminderPlanDoc = {
      generatedAtUtc: now.toISOString(),
      horizonHours: 48,
      timeZone: 'Asia/Kolkata',
      entries: [
        { id: 'dry_1', atUtc: '2026-12-05T04:25:00.000Z', kind: 'exam', title: 'OS Midsem in 3h', body: 'Hall A', deepLink: '/?tab=timetable' },
      ],
    };
    const store = createCountingMemoryDocStore({
      [paths.alertState]: state,
      [paths.reminderPlan]: plan,
    });

    let pushCalls = 0;
    const sender: PushDeliverySender = {
      async send() {
        pushCalls += 1;
        return { ok: true };
      },
    };

    const dry = await runBackgroundAlertTick({
      uid: TEST_UID,
      nowUtc: now,
      dryRun: true,
      envBackgroundAlertsOn: false,
      store,
      pushSender: sender,
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.wouldSend.length, 1);
    assert.equal(dry.sentCount, 0);
    assert.equal(pushCalls, 0);
    assert.equal(store.getWriteCount(), 0, 'Dry run must perform zero Firestore writes');
  });

  it('6. builds deterministic 48h reminder plan across all 7 kinds (walk time, holidays, skipped meals, 20:00 homework nudge, exam 24h & 3h)', () => {
    const now = new Date('2026-12-01T00:30:00.000Z'); // Tue 06:00 IST
    const plan = generateReminderPlan({
      now,
      horizonHours: 48,
      timeZone: 'Asia/Kolkata',
      courses: [
        {
          id: 'cs301',
          ownerId: TEST_UID,
          code: 'CS301',
          name: 'Algorithms',
          location: 'LH-1',
          color: '#0F766E',
          scheduleBlocksById: {
            b_tue: { blockId: 'b_tue', dayOfWeek: 2, startLocal: '09:00', endLocal: '10:00' },
            b_wed: { blockId: 'b_wed', dayOfWeek: 3, startLocal: '09:00', endLocal: '10:00' },
          },
          schemaVersion: 1,
        },
      ],
      walkMinutesByCourseId: { cs301: 8 },
      academicEvents: [
        {
          id: 'hol_dec2',
          ownerId: TEST_UID,
          title: 'Campus Holiday',
          type: 'holiday',
          startDate: '2026-12-02',
          endDate: '2026-12-02',
          allDay: true,
          confidence: 'high',
          confirmed: true,
          source: 'manual',
          schemaVersion: 1,
        },
        {
          id: 'exam_os',
          ownerId: TEST_UID,
          title: 'OS Midsem',
          type: 'exam',
          startDate: '2026-12-02',
          endDate: '2026-12-02',
          startTimeLocal: '10:00',
          room: 'Hall A',
          allDay: false,
          confidence: 'high',
          confirmed: true,
          source: 'manual',
          schemaVersion: 1,
        },
      ],
      dayOrderOverrides: [],
      messSchedule: {
        ownerId: TEST_UID,
        cycleWeeks: 1,
        cycleStartDate: '2026-11-30',
        offDates: [],
        skippedMealsByDate: { '2026-12-01': ['Breakfast'] },
        days: {
          w0_d2: [
            {
              type: 'Breakfast',
              startLocal: '08:00',
              endLocal: '09:00',
              items: ['Poha'],
              reminderEnabled: true,
              reminderMinutesBefore: 15,
            },
            {
              type: 'Lunch',
              startLocal: '13:00',
              endLocal: '14:00',
              items: ['Rajma'],
              reminderEnabled: true,
              reminderMinutesBefore: 15,
            },
          ],
        },
        schemaVersion: 1,
      },
      tasks: [
        {
          id: 'task_1',
          ownerId: TEST_UID,
          title: 'Submit Lab 4',
          dueAtUtc: '2026-12-01T12:30:00.000Z',
          hasDueTime: true,
          effort: 'medium',
          weightPct: 15,
          completed: false,
          source: 'manual',
          subtasksById: {},
          updatedAtUtc: now.toISOString(),
          schemaVersion: 1,
        },
      ],
      personalReminders: [
        {
          id: 'rem_rent',
          ownerId: TEST_UID,
          title: 'Pay Hostel Rent',
          recurrence: 'monthly_day',
          dayOfMonth: 1,
          timeLocal: '10:30',
          nextDueDateLocal: '2026-12-01',
          completedDates: [],
          active: true,
          updatedAtUtc: now.toISOString(),
          schemaVersion: 1,
        },
      ],
      studyBlocks: [
        {
          id: 'sb_1',
          ownerId: TEST_UID,
          title: 'DP Revision',
          dateLocal: '2026-12-01',
          startLocal: '15:00',
          endLocal: '16:00',
          durationMinutes: 60,
          source: 'planner',
          status: 'accepted',
          updatedAtUtc: now.toISOString(),
          schemaVersion: 1,
        },
      ],
      gymPlan: [
        {
          ownerId: TEST_UID,
          dayOfWeek: 2,
          focusTitle: 'Pull Day',
          startLocal: '18:30',
          endLocal: '19:30',
          exercises: [
            {
              exerciseId: 'pull_ups',
              sets: 3,
              reps: '8',
              weightKg: 0,
              restSeconds: 90,
              completedSets: 0,
            },
          ],
          schemaVersion: 1,
        },
      ],
      prefs: { ...DEFAULT_BACKGROUND_ALERT_PREFS, classLeadMinutes: 10, mealLeadMinutes: 15 },
    });

    const ids = new Set(plan.entries.map((e) => e.id));
    const tueClass = plan.entries.find((e) => e.id === 'class_cs301_2026-12-01_09:00');
    assert.ok(tueClass, 'Tue class must be scheduled');
    assert.equal(tueClass!.atUtc, '2026-12-01T03:12:00.000Z'); // 09:00 - (8 walk + 10 lead) = 08:42 IST
    assert.equal(ids.has('class_cs301_2026-12-02_09:00'), false, 'Holiday skips Wed class');
    assert.equal(ids.has('meal_2026-12-01_Breakfast'), false, 'Skipped breakfast excluded');
    assert.equal(ids.has('meal_2026-12-01_Lunch'), true);
    assert.equal(ids.has('task_due_task_1'), true);
    assert.equal(ids.has('task_hw_nudge_2026-12-01'), true);
    assert.equal(ids.has('reminder_rem_rent_2026-12-01'), true);
    assert.equal(ids.has('study_sb_1'), true);
    assert.equal(ids.has('gym_2026-12-01_2'), true);
    assert.equal(ids.has('exam_24h_exam_os'), true);
    assert.equal(ids.has('exam_3h_exam_os'), true);
  });

  it('7. diagnoseAuth() surfaces clear actionable error when production Firestore credentials are missing (never silent)', async () => {
    const store = createFirestoreServerDocStore({
      projectId: 'test-project',
      getBearerToken: async () => null,
    });
    const diag = await store.diagnoseAuth();
    assert.equal(diag.reachable, false);
    assert.equal(diag.authMode, 'missing');
    assert.ok(diag.error && diag.error.length > 10);

    // Sanitizes push payload cleanly
    const payload = buildWebPushPayload({
      title: '<b>Reminder</b>',
      body: 'Body text',
      tag: 't',
      deepLink: 'https://evil.example.com',
      kind: 'reminder',
    });
    assert.equal(payload.deepLink, '/?tab=today');
    assert.equal(payload.renotify, false);
  });
});
