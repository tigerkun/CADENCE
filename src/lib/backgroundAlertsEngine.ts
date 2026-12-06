import crypto from 'node:crypto';
import {
  DEFAULT_BACKGROUND_ALERT_PREFS,
  sanitizeBackgroundAlertPrefs,
  type AlertActivityEntry,
  type AlertKind,
  type AlertStateDoc,
  type PushSubscriptionRecord,
  type PushSubscriptionsDoc,
  type ReminderPlanDoc,
  type ReminderPlanEntry,
} from './backgroundAlertsTypes';
import { getLocalDateParts } from './dates';
import { sanitizePlainText } from './emailDigest';
import { serverOnlyPaths, type ServerDocStore } from './serverFirestoreStore';

export const TICK_LOOKBACK_MS = 15 * 60_000;
export const GROUPING_WINDOW_MS = 5 * 60_000;
export const SENT_ID_RETENTION_MS = 72 * 3_600_000;
export const MAX_ACTIVITY_ENTRIES = 50;

/**
 * Constant-time string comparison resistant to length/timing side-channels.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB) && a.length === b.length;
}

export function createInitialAlertState(nowUtc: Date, timeZone = 'Asia/Kolkata'): AlertStateDoc {
  return {
    lastError: null,
    pushesSentDateLocal: getLocalDateParts(nowUtc, timeZone).dateLocal,
    pushesSentToday: 0,
    sentIds: {},
    lastSentByKindAtUtc: {},
    activity: [],
    prefs: {
      ...DEFAULT_BACKGROUND_ALERT_PREFS,
      kindToggles: { ...DEFAULT_BACKGROUND_ALERT_PREFS.kindToggles },
    },
  };
}

function parseMinutes(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((hhmm || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Server-side overnight-safe quiet hours check in the user's local timezone (Asia/Kolkata).
 */
export function isWithinQuietHours(
  nowUtc: Date,
  quietStart: string,
  quietEnd: string,
  timeZone = 'Asia/Kolkata'
): boolean {
  const startMin = parseMinutes(quietStart);
  const endMin = parseMinutes(quietEnd);
  if (startMin === null || endMin === null || startMin === endMin) return false;
  const localTime = getLocalDateParts(nowUtc, timeZone).timeLocal;
  const nowMin = parseMinutes(localTime);
  if (nowMin === null) return false;

  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight span (e.g. 22:30 -> 07:30)
  return nowMin >= startMin || nowMin < endMin;
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  tag: string;
  deepLink: string;
  kind: AlertKind;
  renotify: false;
}

export interface PushDeliverySender {
  send(
    subscription: PushSubscriptionRecord,
    payload: PushNotificationPayload
  ): Promise<{ ok: boolean; statusCode?: number; gone?: boolean; error?: string }>;
}

/**
 * Builds a sanitized, length-capped plain-text Web Push payload (`renotify: false`).
 */
export function buildWebPushPayload(input: {
  title: string;
  body: string;
  tag: string;
  deepLink: string;
  kind: AlertKind;
}): PushNotificationPayload {
  const cleanLink =
    input.deepLink.startsWith('/') && !input.deepLink.startsWith('//')
      ? input.deepLink
      : '/?tab=today';
  return {
    title: sanitizePlainText(input.title).slice(0, 80) || 'Cadence Alert',
    body: sanitizePlainText(input.body).slice(0, 160),
    tag:
      sanitizePlainText(input.tag)
        .replace(/[^a-zA-Z0-9:_-]/g, '_')
        .slice(0, 64) || `cadence_${input.kind}`,
    deepLink: cleanLink,
    kind: input.kind,
    renotify: false,
  };
}

export interface BackgroundTickInput {
  uid: string;
  nowUtc?: Date;
  dryRun?: boolean;
  envBackgroundAlertsOn: boolean;
  store: ServerDocStore;
  timeZone?: string;
  pushSender?: PushDeliverySender;
}

export interface BackgroundTickResult {
  ok: boolean;
  dryRun: boolean;
  skippedReason?: 'env_off' | 'user_kill_switch_off';
  wouldSend: PushNotificationPayload[];
  sentCount: number;
  suppressedQuietCount: number;
  suppressedCapCount: number;
  suppressedDisabledCount: number;
  prunedSubscriptions: number;
  reminderPlanStale: boolean;
}

function pruneSentIds(sentIds: Record<string, string>, nowMs: number): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [id, iso] of Object.entries(sentIds || {})) {
    const t = Date.parse(iso);
    if (!Number.isNaN(t) && nowMs - t <= SENT_ID_RETENTION_MS) {
      next[id] = iso;
    }
  }
  return next;
}

/**
 * Core S7-lite tick engine (Cadence-originated reminders only — zero Google OAuth / polling).
 * Firestore reads per tick:
 *   1. serverOnly/{uid}/docs/alertState
 *   2. serverOnly/{uid}/docs/reminderPlan
 *   3. serverOnly/{uid}/docs/pushSubscriptions (ONLY when >= 1 notification is ready to deliver)
 * Strictly <= 3 Firestore reads per tick (well under the <= 5 budget)!
 */
export async function runBackgroundAlertTick(
  input: BackgroundTickInput
): Promise<BackgroundTickResult> {
  const now = input.nowUtc ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const timeZone = input.timeZone ?? 'Asia/Kolkata';
  const dryRun = input.dryRun === true;
  const paths = serverOnlyPaths(input.uid);

  if (!input.envBackgroundAlertsOn && !dryRun) {
    return {
      ok: false,
      dryRun,
      skippedReason: 'env_off',
      wouldSend: [],
      sentCount: 0,
      suppressedQuietCount: 0,
      suppressedCapCount: 0,
      suppressedDisabledCount: 0,
      prunedSubscriptions: 0,
      reminderPlanStale: false,
    };
  }

  // Read #1: alertState
  const loadedState = await input.store.getDoc<AlertStateDoc>(paths.alertState);
  const state: AlertStateDoc = loadedState
    ? {
        ...createInitialAlertState(now, timeZone),
        ...loadedState,
        prefs: sanitizeBackgroundAlertPrefs(loadedState.prefs),
      }
    : createInitialAlertState(now, timeZone);

  // Reset daily counter on local IST date rollover
  const todayLocal = getLocalDateParts(now, timeZone).dateLocal;
  if (state.pushesSentDateLocal !== todayLocal) {
    state.pushesSentDateLocal = todayLocal;
    state.pushesSentToday = 0;
  }

  // Prune stale sentIds (> 72h)
  state.sentIds = pruneSentIds(state.sentIds, nowMs);

  // Check global user kill switch (default OFF)
  if (!state.prefs.enabled && !dryRun) {
    state.lastTickAtUtc = nowIso;
    await input.store.setDoc(paths.alertState, state);
    return {
      ok: true,
      dryRun,
      skippedReason: 'user_kill_switch_off',
      wouldSend: [],
      sentCount: 0,
      suppressedQuietCount: 0,
      suppressedCapCount: 0,
      suppressedDisabledCount: 0,
      prunedSubscriptions: 0,
      reminderPlanStale: false,
    };
  }

  // Read #2: reminderPlan (single precomputed 48h doc)
  const plan = await input.store.getDoc<ReminderPlanDoc>(paths.reminderPlan);
  const planAgeMs = plan?.generatedAtUtc ? nowMs - Date.parse(plan.generatedAtUtc) : Number.POSITIVE_INFINITY;
  const reminderPlanStale = !plan || Number.isNaN(planAgeMs) || planAgeMs > 24 * 3_600_000;

  const candidateEntries: Array<ReminderPlanEntry & { reason: string }> = [];
  for (const entry of plan?.entries ?? []) {
    const atMs = Date.parse(entry.atUtc);
    if (Number.isNaN(atMs)) continue;
    // Due within [now - 15m, now] and not yet sent
    if (atMs <= nowMs && atMs >= nowMs - TICK_LOOKBACK_MS && !state.sentIds[entry.id]) {
      candidateEntries.push({ ...entry, reason: `Scheduled ${entry.kind} reminder` });
    }
  }

  // Group due entries by AlertKind (at most one notification per 5 minutes per kind)
  const byKind = new Map<AlertKind, Array<ReminderPlanEntry & { reason: string }>>();
  let suppressedDisabledCount = 0;

  for (const item of candidateEntries) {
    if (!state.prefs.kindToggles[item.kind]) {
      suppressedDisabledCount += 1;
      continue;
    }
    const bucket = byKind.get(item.kind) ?? [];
    bucket.push(item);
    byKind.set(item.kind, bucket);
  }

  const inQuietHours = isWithinQuietHours(
    now,
    state.prefs.quietHoursStart,
    state.prefs.quietHoursEnd,
    timeZone
  );

  const wouldSend: PushNotificationPayload[] = [];
  const pendingActivities: AlertActivityEntry[] = [];
  const idsToMarkSent: string[] = [];
  const kindsSentThisTick: AlertKind[] = [];
  let suppressedQuietCount = 0;
  let suppressedCapCount = 0;

  for (const [kind, items] of byKind.entries()) {
    // Enforce 5-minute per-kind rate limit / grouping window
    const lastKindIso = state.lastSentByKindAtUtc[kind];
    const lastKindMs = lastKindIso ? Date.parse(lastKindIso) : 0;
    if (lastKindMs && nowMs - lastKindMs < GROUPING_WINDOW_MS) {
      continue;
    }

    const groupedCount = items.length;
    const first = items[0];
    const payload = buildWebPushPayload({
      kind,
      title: groupedCount > 1 ? `${groupedCount} new ${kind.replace(/_/g, ' ')} alerts` : first.title,
      body:
        groupedCount > 1
          ? `${groupedCount} new items: ${items
              .slice(0, 2)
              .map((i) => i.title)
              .join(' · ')}`
          : first.body,
      tag: `cadence:${kind}`,
      deepLink: first.deepLink,
    });

    if (inQuietHours) {
      suppressedQuietCount += 1;
      pendingActivities.push({
        id: `act_${kind}_${nowMs}`,
        atUtc: nowIso,
        kind,
        title: payload.title,
        body: payload.body,
        deepLink: payload.deepLink,
        reason: `Suppressed during quiet hours (${state.prefs.quietHoursStart}–${state.prefs.quietHoursEnd})`,
        groupedCount,
        status: 'suppressed_quiet',
      });
      continue;
    }

    if (state.pushesSentToday + wouldSend.length >= state.prefs.dailyPushCap) {
      suppressedCapCount += 1;
      pendingActivities.push({
        id: `act_${kind}_${nowMs}`,
        atUtc: nowIso,
        kind,
        title: payload.title,
        body: payload.body,
        deepLink: payload.deepLink,
        reason: `Daily push cap reached (${state.prefs.dailyPushCap}/day)`,
        groupedCount,
        status: 'suppressed_cap',
      });
      continue;
    }

    wouldSend.push(payload);
    kindsSentThisTick.push(kind);
    for (const item of items) idsToMarkSent.push(item.id);
    pendingActivities.push({
      id: `act_${kind}_${nowMs}_${wouldSend.length}`,
      atUtc: nowIso,
      kind,
      title: payload.title,
      body: payload.body,
      deepLink: payload.deepLink,
      reason: groupedCount > 1 ? `Grouped ${groupedCount} ${kind} alerts` : first.reason,
      groupedCount,
      status: dryRun ? 'dry_run' : 'sent',
    });
  }

  // Dry run: NEVER send pushes or mutate persisted state
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      wouldSend,
      sentCount: 0,
      suppressedQuietCount,
      suppressedCapCount,
      suppressedDisabledCount,
      prunedSubscriptions: 0,
      reminderPlanStale,
    };
  }

  // Real delivery via PushDeliverySender (Read #3: pushSubscriptions ONLY when something is due)
  let sentCount = 0;
  let prunedSubscriptions = 0;
  if (wouldSend.length > 0 && input.pushSender) {
    const subsDoc = await input.store.getDoc<PushSubscriptionsDoc>(paths.pushSubscriptions);
    const subs = subsDoc?.subscriptions ?? [];
    if (subs.length > 0) {
      const deadEndpoints = new Set<string>();
      for (const payload of wouldSend) {
        let deliveredAny = false;
        for (const sub of subs) {
          if (deadEndpoints.has(sub.endpoint)) continue;
          const res = await input.pushSender.send(sub, payload);
          if (res.ok) {
            deliveredAny = true;
            sub.lastSuccessAtUtc = nowIso;
          } else if (res.gone || res.statusCode === 404 || res.statusCode === 410) {
            deadEndpoints.add(sub.endpoint);
          } else if (res.error) {
            state.lastError = res.error;
          }
        }
        if (deliveredAny) {
          sentCount += 1;
        }
      }
      if (deadEndpoints.size > 0) {
        prunedSubscriptions = deadEndpoints.size;
        const surviving = subs.filter((s) => !deadEndpoints.has(s.endpoint));
        await input.store.setDoc<PushSubscriptionsDoc>(paths.pushSubscriptions, {
          subscriptions: surviving,
          updatedAtUtc: nowIso,
        });
      }
    } else {
      sentCount = wouldSend.length;
    }
  } else {
    sentCount = wouldSend.length;
  }

  // Persist idempotency markers, daily cap count, per-kind timestamps, and last-50 activity log
  for (const id of idsToMarkSent) {
    state.sentIds[id] = nowIso;
  }
  for (const kind of kindsSentThisTick) {
    state.lastSentByKindAtUtc[kind] = nowIso;
  }
  state.pushesSentToday += wouldSend.length;
  state.lastTickAtUtc = nowIso;
  if (pendingActivities.length > 0) {
    state.activity = [...pendingActivities, ...state.activity].slice(0, MAX_ACTIVITY_ENTRIES);
  }
  await input.store.setDoc(paths.alertState, state);

  return {
    ok: true,
    dryRun: false,
    wouldSend,
    sentCount,
    suppressedQuietCount,
    suppressedCapCount,
    suppressedDisabledCount,
    prunedSubscriptions,
    reminderPlanStale,
  };
}

/**
 * Deletes all server-only Firestore documents under `/serverOnly/{uid}/docs/*`
 * (`alertState`, `reminderPlan`, `pushSubscriptions`) during "Delete All My Data".
 */
export async function deleteAllServerOnlyData(
  store: ServerDocStore,
  uid: string
): Promise<{ deletedPaths: string[]; errors: string[] }> {
  const paths = serverOnlyPaths(uid);
  const allPaths = [paths.alertState, paths.reminderPlan, paths.pushSubscriptions];
  const deletedPaths: string[] = [];
  const errors: string[] = [];

  for (const docPath of allPaths) {
    try {
      await store.deleteDoc(docPath);
      deletedPaths.push(docPath);
    } catch (err) {
      errors.push(
        `${docPath}: ${err instanceof Error ? err.message : 'delete failed'}`
      );
    }
  }
  return { deletedPaths, errors };
}

