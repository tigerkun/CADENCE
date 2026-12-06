import crypto from 'node:crypto';
import webPush from 'web-push';
import {
  buildWebPushPayload,
  createInitialAlertState,
  MAX_ACTIVITY_ENTRIES,
  type PushDeliverySender,
  type PushNotificationPayload,
} from './backgroundAlertsEngine';
import type {
  AlertStateDoc,
  PushSubscriptionRecord,
  PushSubscriptionsDoc,
} from './backgroundAlertsTypes';
import { serverOnlyPaths, type ServerDocStore } from './serverFirestoreStore';

export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;

export interface VapidEnv {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

export function isVapidConfigured(env: VapidEnv = process.env): boolean {
  const pub = (env.VAPID_PUBLIC_KEY || '').trim();
  const priv = (env.VAPID_PRIVATE_KEY || '').trim();
  const sub = (env.VAPID_SUBJECT || '').trim();
  if (!pub || !priv || !sub) return false;
  return sub.startsWith('mailto:') || sub.startsWith('https://');
}

export function getPublicVapidKey(env: VapidEnv = process.env): string | null {
  if (!isVapidConfigured(env)) return null;
  return (env.VAPID_PUBLIC_KEY || '').trim() || null;
}

export interface ValidatedPushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

/**
 * Validates a browser PushSubscription JSON object strictly before persisting it.
 */
export function validatePushSubscriptionInput(
  raw: unknown
): { ok: true; data: ValidatedPushSubscriptionInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Push subscription object is required.' };
  }
  const obj = raw as Record<string, unknown>;
  const endpoint = typeof obj.endpoint === 'string' ? obj.endpoint.trim() : '';
  if (!endpoint || endpoint.length > 2048) {
    return { ok: false, error: 'Valid push subscription endpoint is required.' };
  }
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Push subscription endpoint must use HTTPS.' };
    }
  } catch {
    return { ok: false, error: 'Malformed push subscription endpoint URL.' };
  }

  const keys = obj.keys as Record<string, unknown> | undefined;
  const p256dh = typeof keys?.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys?.auth === 'string' ? keys.auth.trim() : '';
  if (!p256dh || p256dh.length < 16 || p256dh.length > 256) {
    return { ok: false, error: 'Invalid p256dh encryption key.' };
  }
  if (!auth || auth.length < 8 || auth.length > 128) {
    return { ok: false, error: 'Invalid auth secret key.' };
  }

  return {
    ok: true,
    data: {
      endpoint,
      keys: { p256dh, auth },
    },
  };
}

export function hashSubscriptionEndpoint(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 16);
}

/**
 * Saves or updates a device PushSubscription under serverOnly/{uid}/docs/pushSubscriptions.
 */
export async function upsertPushSubscription(params: {
  store: ServerDocStore;
  uid: string;
  subscription: ValidatedPushSubscriptionInput;
  userAgent?: string;
  nowUtc?: Date;
}): Promise<{ subscriptions: PushSubscriptionRecord[]; added: boolean }> {
  const nowIso = (params.nowUtc ?? new Date()).toISOString();
  const path = serverOnlyPaths(params.uid).pushSubscriptions;
  const existing = (await params.store.getDoc<PushSubscriptionsDoc>(path)) ?? {
    subscriptions: [],
    updatedAtUtc: nowIso,
  };

  const id = hashSubscriptionEndpoint(params.subscription.endpoint);
  const idx = existing.subscriptions.findIndex(
    (s) => s.endpoint === params.subscription.endpoint || s.id === id
  );
  const cleanUa = params.userAgent ? params.userAgent.slice(0, 180) : undefined;
  const record: PushSubscriptionRecord = {
    id,
    endpoint: params.subscription.endpoint,
    keys: {
      p256dh: params.subscription.keys.p256dh,
      auth: params.subscription.keys.auth,
    },
    userAgent: cleanUa,
    createdAtUtc: idx >= 0 ? existing.subscriptions[idx].createdAtUtc : nowIso,
    lastSuccessAtUtc: idx >= 0 ? existing.subscriptions[idx].lastSuccessAtUtc : undefined,
  };

  const next = [...existing.subscriptions];
  let added = false;
  if (idx >= 0) {
    next[idx] = record;
  } else {
    next.unshift(record);
    added = true;
  }

  const trimmed = next.slice(0, MAX_PUSH_SUBSCRIPTIONS_PER_USER);
  await params.store.setDoc<PushSubscriptionsDoc>(path, {
    subscriptions: trimmed,
    updatedAtUtc: nowIso,
  });
  return { subscriptions: trimmed, added };
}

/**
 * Removes a single device subscription by endpoint.
 */
export async function removePushSubscription(params: {
  store: ServerDocStore;
  uid: string;
  endpoint: string;
  nowUtc?: Date;
}): Promise<{ removed: boolean; remaining: number }> {
  const nowIso = (params.nowUtc ?? new Date()).toISOString();
  const path = serverOnlyPaths(params.uid).pushSubscriptions;
  const existing = await params.store.getDoc<PushSubscriptionsDoc>(path);
  if (!existing || existing.subscriptions.length === 0) {
    return { removed: false, remaining: 0 };
  }
  const next = existing.subscriptions.filter((s) => s.endpoint !== params.endpoint);
  const removed = next.length !== existing.subscriptions.length;
  if (removed) {
    await params.store.setDoc<PushSubscriptionsDoc>(path, {
      subscriptions: next,
      updatedAtUtc: nowIso,
    });
  }
  return { removed, remaining: next.length };
}

/**
 * Prunes subscriptions whose push service returned 404 or 410 Gone.
 */
export async function pruneGoneSubscriptions(params: {
  store: ServerDocStore;
  uid: string;
  goneEndpoints: string[];
  nowUtc?: Date;
}): Promise<number> {
  if (params.goneEndpoints.length === 0) return 0;
  const nowIso = (params.nowUtc ?? new Date()).toISOString();
  const goneSet = new Set(params.goneEndpoints);
  const path = serverOnlyPaths(params.uid).pushSubscriptions;
  const existing = await params.store.getDoc<PushSubscriptionsDoc>(path);
  if (!existing) return 0;
  const next = existing.subscriptions.filter((s) => !goneSet.has(s.endpoint));
  const prunedCount = existing.subscriptions.length - next.length;
  if (prunedCount > 0) {
    await params.store.setDoc<PushSubscriptionsDoc>(path, {
      subscriptions: next,
      updatedAtUtc: nowIso,
    });
  }
  return prunedCount;
}

/**
 * Creates a live VAPID Web Push sender using exact-pinned `web-push`.
 * Automatically flags HTTP 404 and 410 responses as `gone: true` so stale devices get pruned.
 */
export function createWebPushSender(env: VapidEnv = process.env): PushDeliverySender {
  const pub = (env.VAPID_PUBLIC_KEY || '').trim();
  const priv = (env.VAPID_PRIVATE_KEY || '').trim();
  const sub = (env.VAPID_SUBJECT || '').trim();

  if (pub && priv && sub) {
    webPush.setVapidDetails(sub, pub, priv);
  }

  return {
    async send(subscription: PushSubscriptionRecord, payload: PushNotificationPayload) {
      try {
        const res = await webPush.sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: {
              p256dh: subscription.keys.p256dh,
              auth: subscription.keys.auth,
            },
          },
          JSON.stringify(payload),
          {
            TTL: 900,
            urgency: 'normal',
          }
        );
        return { ok: true, statusCode: res.statusCode };
      } catch (err: unknown) {
        const statusCode =
          typeof (err as { statusCode?: unknown })?.statusCode === 'number'
            ? (err as { statusCode: number }).statusCode
            : undefined;
        const gone = statusCode === 404 || statusCode === 410;
        const message = err instanceof Error ? err.message : 'Web Push send failed';
        return {
          ok: false,
          statusCode,
          gone,
          error: message.slice(0, 180),
        };
      }
    },
  };
}

/**
 * Sends a single test Web Push to all subscribed devices for the owner,
 * prunes any 404/410 devices, and records the result in `alertState.activity`.
 */
export async function sendTestWebPush(params: {
  store: ServerDocStore;
  uid: string;
  sender: PushDeliverySender;
  nowUtc?: Date;
}): Promise<{
  ok: boolean;
  sent: number;
  pruned: number;
  failed: number;
  error?: string;
}> {
  const now = params.nowUtc ?? new Date();
  const nowIso = now.toISOString();
  const paths = serverOnlyPaths(params.uid);
  const subsDoc = await params.store.getDoc<PushSubscriptionsDoc>(paths.pushSubscriptions);
  const subs = subsDoc?.subscriptions ?? [];
  if (subs.length === 0) {
    return {
      ok: false,
      sent: 0,
      pruned: 0,
      failed: 0,
      error: 'No subscribed devices found. Tap "Enable notifications" on this device first.',
    };
  }

  const payload = buildWebPushPayload({
    title: 'Cadence test alert',
    body: 'Background Web Push is connected on this device.',
    tag: `cadence-test-${Math.floor(now.getTime() / 1000)}`,
    deepLink: '/?tab=life&subtab=settings',
    kind: 'reminder',
  });

  let sent = 0;
  let failed = 0;
  const goneEndpoints: string[] = [];
  let lastErr: string | undefined;

  for (const sub of subs) {
    const r = await params.sender.send(sub, payload);
    if (r.ok) {
      sent += 1;
    } else {
      failed += 1;
      lastErr = r.error || lastErr;
      if (r.gone) {
        goneEndpoints.push(sub.endpoint);
      }
    }
  }

  const pruned = await pruneGoneSubscriptions({
    store: params.store,
    uid: params.uid,
    goneEndpoints,
    nowUtc: now,
  });

  const state =
    (await params.store.getDoc<AlertStateDoc>(paths.alertState)) ?? createInitialAlertState(now);
  const activityEntry = {
    id: `test_push_${now.getTime()}`,
    atUtc: nowIso,
    kind: 'reminder' as const,
    title: payload.title,
    body: payload.body,
    deepLink: payload.deepLink,
    reason:
      sent > 0
        ? `Test push delivered to ${sent} device${sent === 1 ? '' : 's'}${pruned > 0 ? ` (${pruned} stale removed)` : ''}.`
        : `Test push failed${lastErr ? `: ${lastErr}` : ''}.`,
    status: (sent > 0 ? 'sent' : 'failed') as 'sent' | 'failed',
  };
  state.activity = [activityEntry, ...(state.activity ?? [])].slice(0, MAX_ACTIVITY_ENTRIES);
  await params.store.setDoc(paths.alertState, state);

  return {
    ok: sent > 0,
    sent,
    pruned,
    failed,
    ...(sent === 0 ? { error: lastErr || 'Push delivery failed for all devices.' } : {}),
  };
}
