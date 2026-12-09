import {
  DEFAULT_BACKGROUND_ALERT_PREFS,
  type BackgroundAlertsHealth,
  type ServerFirestoreAuthMode,
} from './backgroundAlertsTypes';
import { buildModelChains, type GeminiModelChains } from './geminiModelChain';

export interface DeploymentEnvFlags {
  GEMINI_API_KEY: boolean;
  SHORTCUT_SECRET: boolean;
  ALLOWED_USER_EMAIL: boolean;
  ALLOWED_USER_UID: boolean;
  AI_DAILY_CALL_CAP: boolean;
}

export interface BackgroundAlertsHealthInput {
  alertStoreReachable: boolean;
  firestoreAuthMode?: ServerFirestoreAuthMode;
  firestoreAuthSummary?: string;
  firestoreAuthError?: string | null;
  userKillSwitchEnabled?: boolean;
  lastTickAtUtc?: string | null;
  lastPlanGeneratedAtUtc?: string | null;
  lastError?: string | null;
  pushesSentToday?: number;
  dailyPushCap?: number;
  activeSubscriptionCount?: number;
}

export interface DeploymentCheckResponse {
  env: DeploymentEnvFlags;
  firestore: {
    reachable: boolean;
    summary: string;
  };
  backgroundAlerts: BackgroundAlertsHealth;
  /** Active Gemini model chains (names only — never keys or secrets). */
  models: GeminiModelChains;
  checkedAtUtc: string;
}

export const SCHEDULER_ACTIVE_WINDOW_MS = 20 * 60_000;
export const PLAN_STALE_WINDOW_MS = 24 * 3_600_000;

function redactErrorSummary(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/ya29\.[A-Za-z0-9._-]+/g, '[REDACTED_TOKEN]')
    .replace(/1\/\/[A-Za-z0-9._-]+/g, '[REDACTED_REFRESH]')
    .replace(/AIza[0-9A-Za-z_-]{35}/g, '[REDACTED_KEY]')
    .replace(/-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g, '[REDACTED_PEM]')
    .trim();
  return cleaned ? cleaned.slice(0, 220) : null;
}

/**
 * Builds the non-secret Deployment Check payload from process.env + Firestore & S7-lite probes.
 * Guarantees that NO secret value, email address, UID, API key, PEM key, or raw token is ever returned.
 */
export function buildDeploymentCheckPayload(
  env: Record<string, string | undefined>,
  firestoreHealth: { ok: boolean; error?: string },
  now: Date = new Date(),
  bgProbe?: BackgroundAlertsHealthInput
): DeploymentCheckResponse {
  const isSet = (key: string): boolean => {
    const raw = env[key];
    return typeof raw === 'string' && raw.trim().length > 0;
  };

  const shortcutRaw = (env.SHORTCUT_SECRET ?? '').trim();
  const capRaw = (env.AI_DAILY_CALL_CAP ?? '').trim();
  const capValid = capRaw.length > 0 && Number.isFinite(Number(capRaw)) && Number(capRaw) >= 1;

  const cronSecretRaw = (env.CRON_SECRET ?? '').trim();
  const vapidSub = (env.VAPID_SUBJECT ?? '').trim();
  const vapidConfigured =
    isSet('VAPID_PUBLIC_KEY') &&
    isSet('VAPID_PRIVATE_KEY') &&
    (vapidSub.startsWith('mailto:') || vapidSub.startsWith('https://'));

  const lastTickAtUtc = bgProbe?.lastTickAtUtc ?? null;
  const lastTickMs = lastTickAtUtc ? Date.parse(lastTickAtUtc) : Number.NaN;
  const schedulerAppearsActive =
    Number.isFinite(lastTickMs) &&
    now.getTime() - lastTickMs >= -60_000 &&
    now.getTime() - lastTickMs <= SCHEDULER_ACTIVE_WINDOW_MS;

  const lastPlanGeneratedAtUtc = bgProbe?.lastPlanGeneratedAtUtc ?? null;
  const lastPlanMs = lastPlanGeneratedAtUtc ? Date.parse(lastPlanGeneratedAtUtc) : Number.NaN;
  const reminderPlanStale =
    !Number.isFinite(lastPlanMs) || now.getTime() - lastPlanMs > PLAN_STALE_WINDOW_MS;

  const safeSummary = firestoreHealth.ok
    ? 'Firestore reachable from server.'
    : 'Firestore not reachable from server (check server credentials / project config).';

  const authMode: ServerFirestoreAuthMode = bgProbe?.firestoreAuthMode ?? 'missing';
  const authSummary =
    bgProbe?.firestoreAuthSummary ||
    (bgProbe?.alertStoreReachable
      ? 'Server-to-Firestore cron auth reachable.'
      : 'Missing server Firestore credentials for /api/cron/tick (neither Cloud Run ADC nor FIREBASE_SERVICE_ACCOUNT_JSON).');

  return {
    env: {
      GEMINI_API_KEY: isSet('GEMINI_API_KEY'),
      SHORTCUT_SECRET: shortcutRaw.length >= 16,
      ALLOWED_USER_EMAIL: isSet('ALLOWED_USER_EMAIL'),
      ALLOWED_USER_UID: isSet('ALLOWED_USER_UID'),
      AI_DAILY_CALL_CAP: capValid,
    },
    firestore: {
      reachable: Boolean(firestoreHealth.ok),
      summary: safeSummary,
    },
    backgroundAlerts: {
      mode: 's7-lite',
      envBackgroundAlertsOn: (env.BACKGROUND_ALERTS ?? '').trim().toLowerCase() === 'on',
      envCronSecretSet: cronSecretRaw.length >= 16,
      vapidConfigured,
      firestoreAuthMode: authMode,
      firestoreAuthSummary: authSummary,
      firestoreAuthError: redactErrorSummary(bgProbe?.firestoreAuthError),
      alertStoreReachable: Boolean(bgProbe?.alertStoreReachable),
      userKillSwitchEnabled: Boolean(bgProbe?.userKillSwitchEnabled),
      lastTickAtUtc,
      lastPlanGeneratedAtUtc,
      reminderPlanStale,
      lastError: redactErrorSummary(bgProbe?.lastError),
      pushesSentToday: Math.max(0, Number(bgProbe?.pushesSentToday ?? 0) || 0),
      dailyPushCap: Math.max(
        1,
        Number(bgProbe?.dailyPushCap ?? DEFAULT_BACKGROUND_ALERT_PREFS.dailyPushCap) ||
          DEFAULT_BACKGROUND_ALERT_PREFS.dailyPushCap
      ),
      schedulerAppearsActive,
      activeSubscriptionCount: Math.max(0, Number(bgProbe?.activeSubscriptionCount ?? 0) || 0),
    },
    models: buildModelChains(env),
    checkedAtUtc: now.toISOString(),
  };
}
