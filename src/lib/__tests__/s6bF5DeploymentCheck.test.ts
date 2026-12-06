import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildDeploymentCheckPayload } from '../deploymentCheck';

describe('F5 + S7-lite — Published-URL Deployment Check (non-secret booleans + Firestore cron auth diagnostics)', () => {
  it('returns exact presence booleans and NEVER leaks secret values, emails, UIDs, or raw errors', () => {
    const secrets = {
      GEMINI_API_KEY: 'fake-gemini-key-secret-value-999',
      SHORTCUT_SECRET: 'super-secret-shortcut-token-1234567890',
      ALLOWED_USER_EMAIL: 'private-student@college.edu',
      ALLOWED_USER_UID: 'firebaseUidSecret987654',
      AI_DAILY_CALL_CAP: '125',
    };

    const payload = buildDeploymentCheckPayload(
      secrets,
      { ok: true },
      new Date('2026-08-18T10:00:00.000Z')
    );

    assert.deepEqual(payload.env, {
      GEMINI_API_KEY: true,
      SHORTCUT_SECRET: true,
      ALLOWED_USER_EMAIL: true,
      ALLOWED_USER_UID: true,
      AI_DAILY_CALL_CAP: true,
    });
    assert.equal(payload.firestore.reachable, true);
    assert.equal(payload.backgroundAlerts.mode, 's7-lite');

    const serialized = JSON.stringify(payload);
    for (const secretVal of Object.values(secrets)) {
      assert.equal(
        serialized.includes(secretVal),
        false,
        `Secret value "${secretVal}" must never appear in deployment-check response`
      );
    }
  });

  it('flags missing or weak secrets accurately, ignores unused Google OAuth vars, and defaults S7-lite OFF', () => {
    const payload = buildDeploymentCheckPayload(
      {
        GEMINI_API_KEY: '',
        SHORTCUT_SECRET: 'short', // < 16 chars -> treated as not configured
        ALLOWED_USER_EMAIL: '   ',
        AI_DAILY_CALL_CAP: 'not-a-number',
        GOOGLE_OAUTH_CLIENT_ID: 'unused',
        GOOGLE_OAUTH_CLIENT_SECRET: 'unused',
      },
      { ok: false, error: 'Raw token Bearer ya29.secret_should_never_leak failed 403' }
    );

    assert.deepEqual(payload.env, {
      GEMINI_API_KEY: false,
      SHORTCUT_SECRET: false,
      ALLOWED_USER_EMAIL: false,
      ALLOWED_USER_UID: false,
      AI_DAILY_CALL_CAP: false,
    });
    assert.equal(payload.firestore.reachable, false);
    const serialized = JSON.stringify(payload);
    assert.equal(serialized.includes('ya29.secret'), false);
    assert.equal(serialized.includes('short'), false);

    // S7-lite default unconfigured state: everything OFF, idle, and explicit missing-credentials summary
    assert.equal(payload.backgroundAlerts.mode, 's7-lite');
    assert.equal(payload.backgroundAlerts.envBackgroundAlertsOn, false);
    assert.equal(payload.backgroundAlerts.vapidConfigured, false);
    assert.equal(payload.backgroundAlerts.schedulerAppearsActive, false);
    assert.equal(payload.backgroundAlerts.firestoreAuthMode, 'missing');
    assert.equal(payload.backgroundAlerts.alertStoreReachable, false);
  });

  it('reports S7-lite health, Firestore cron auth mode, 20-min scheduler window, stale plan flag, and redacts sensitive tokens', () => {
    const now = new Date('2026-12-05T12:00:00.000Z');
    const bgSecrets = {
      BACKGROUND_ALERTS: 'on',
      CRON_SECRET: 'super-secret-cron-header-value-99999',
      VAPID_PUBLIC_KEY: 'BPublicVapidKeyValueExample1234567890',
      VAPID_PRIVATE_KEY: 'PrivateVapidSecretKeyShouldNeverLeak999',
      VAPID_SUBJECT: 'mailto:owner@example.com',
      GOOGLE_OAUTH_CLIENT_ID: 'unused',
      GOOGLE_OAUTH_CLIENT_SECRET: 'unused',
    };

    // Tick 10 minutes ago -> schedulerAppearsActive = true; plan generated 2h ago -> not stale
    const activePayload = buildDeploymentCheckPayload(bgSecrets, { ok: true }, now, {
      alertStoreReachable: true,
      firestoreAuthMode: 'adc_metadata',
      firestoreAuthSummary: 'Authenticated via Cloud Run Application Default Credentials (GCP Metadata Server).',
      firestoreAuthError: null,
      userKillSwitchEnabled: true,
      lastTickAtUtc: '2026-12-05T11:50:00.000Z',
      lastPlanGeneratedAtUtc: '2026-12-05T10:00:00.000Z',
      lastError: 'Push failed with Bearer ya29.secretTokenHere',
      pushesSentToday: 4,
      dailyPushCap: 30,
      activeSubscriptionCount: 2,
    });

    assert.equal(activePayload.backgroundAlerts.mode, 's7-lite');
    assert.equal(activePayload.backgroundAlerts.envBackgroundAlertsOn, true);
    assert.equal(activePayload.backgroundAlerts.envCronSecretSet, true);
    assert.equal(activePayload.backgroundAlerts.vapidConfigured, true);
    assert.equal(activePayload.backgroundAlerts.alertStoreReachable, true);
    assert.equal(activePayload.backgroundAlerts.firestoreAuthMode, 'adc_metadata');
    assert.equal(activePayload.backgroundAlerts.schedulerAppearsActive, true);
    assert.equal(activePayload.backgroundAlerts.reminderPlanStale, false);
    assert.equal(activePayload.backgroundAlerts.pushesSentToday, 4);
    assert.equal(activePayload.backgroundAlerts.activeSubscriptionCount, 2);

    const serialized = JSON.stringify(activePayload);
    for (const [k, secretVal] of Object.entries(bgSecrets)) {
      if (secretVal === 'on' || secretVal === 'unused') continue;
      assert.equal(
        serialized.includes(secretVal),
        false,
        `Background alert secret ${k}="${secretVal}" must never leak in deployment-check`
      );
    }
    assert.equal(serialized.includes('ya29.secretTokenHere'), false);
    assert.ok(activePayload.backgroundAlerts.lastError?.includes('[REDACTED]'));

    // Tick 21 minutes ago -> schedulerAppearsActive = false; plan 26h old -> reminderPlanStale = true
    const stalePayload = buildDeploymentCheckPayload(bgSecrets, { ok: true }, now, {
      alertStoreReachable: false,
      firestoreAuthMode: 'missing',
      firestoreAuthError: 'Cloud Run ADC unavailable and FIREBASE_SERVICE_ACCOUNT_JSON not set.',
      lastTickAtUtc: '2026-12-05T11:39:00.000Z',
      lastPlanGeneratedAtUtc: '2026-12-04T10:00:00.000Z',
    });
    assert.equal(stalePayload.backgroundAlerts.schedulerAppearsActive, false);
    assert.equal(stalePayload.backgroundAlerts.reminderPlanStale, true);
    assert.equal(stalePayload.backgroundAlerts.firestoreAuthMode, 'missing');
    assert.ok(stalePayload.backgroundAlerts.firestoreAuthError?.includes('FIREBASE_SERVICE_ACCOUNT_JSON'));
  });
});
