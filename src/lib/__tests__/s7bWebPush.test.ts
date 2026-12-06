import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildWebPushPayload,
  MAX_ACTIVITY_ENTRIES,
  type PushDeliverySender,
} from '../backgroundAlertsEngine';
import type { AlertStateDoc, PushSubscriptionsDoc } from '../backgroundAlertsTypes';
import { createCountingMemoryDocStore, serverOnlyPaths } from '../serverFirestoreStore';
import {
  detectPushSupportState,
  resolveSafeDeepLink,
  urlBase64ToUint8Array,
} from '../webPushClient';
import {
  getPublicVapidKey,
  isVapidConfigured,
  pruneGoneSubscriptions,
  removePushSubscription,
  sendTestWebPush,
  upsertPushSubscription,
  validatePushSubscriptionInput,
} from '../webPushServer';

const TEST_UID = 'owner_s7b_test';

describe('S7b — Web Push Subscriptions, 404/410 Pruning, Payloads, Deep Links & Permission States', () => {
  it('1. validates HTTPS PushSubscription inputs and rejects insecure or malformed endpoints', () => {
    const valid = validatePushSubscriptionInput({
      endpoint: 'https://web.push.apple.com/QAbc1234567890',
      keys: {
        p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
        auth: 'tBHItJI5svbpez7KI4CCXg',
      },
    });
    assert.equal(valid.ok, true);

    const httpBad = validatePushSubscriptionInput({
      endpoint: 'http://insecure.example.com/push',
      keys: { p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa', auth: 'tBHItJI5svbpez7K' },
    });
    assert.equal(httpBad.ok, false);

    const missingKeys = validatePushSubscriptionInput({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'short', auth: '' },
    });
    assert.equal(missingKeys.ok, false);
  });

  it('2. saves, deduplicates, unsubscribes, and prunes 404/410 gone subscriptions cleanly', async () => {
    const store = createCountingMemoryDocStore();
    const ep1 = 'https://web.push.apple.com/device-1';
    const ep2 = 'https://fcm.googleapis.com/fcm/send/device-2';
    const keys = {
      p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
      auth: 'tBHItJI5svbpez7KI4CCXg',
    };

    const s1 = await upsertPushSubscription({
      store,
      uid: TEST_UID,
      subscription: { endpoint: ep1, keys },
      userAgent: 'iPhone Safari',
    });
    assert.equal(s1.added, true);
    assert.equal(s1.subscriptions.length, 1);

    // Re-subscribing same endpoint updates in-place instead of duplicating
    const s1Dup = await upsertPushSubscription({
      store,
      uid: TEST_UID,
      subscription: { endpoint: ep1, keys },
      userAgent: 'iPhone PWA',
    });
    assert.equal(s1Dup.added, false);
    assert.equal(s1Dup.subscriptions.length, 1);

    await upsertPushSubscription({
      store,
      uid: TEST_UID,
      subscription: { endpoint: ep2, keys },
    });

    // Test push: ep1 succeeds, ep2 returns 410 Gone -> ep2 gets pruned automatically
    const fakeSender: PushDeliverySender = {
      async send(sub) {
        if (sub.endpoint === ep2) {
          return { ok: false, statusCode: 410, gone: true, error: 'Gone' };
        }
        return { ok: true, statusCode: 201 };
      },
    };

    const res = await sendTestWebPush({
      store,
      uid: TEST_UID,
      sender: fakeSender,
      nowUtc: new Date('2026-12-05T10:00:00.000Z'),
    });
    assert.equal(res.ok, true);
    assert.equal(res.sent, 1);
    assert.equal(res.pruned, 1);

    const remaining = await store.getDoc<PushSubscriptionsDoc>(
      serverOnlyPaths(TEST_UID).pushSubscriptions
    );
    assert.equal(remaining?.subscriptions.length, 1);
    assert.equal(remaining?.subscriptions[0].endpoint, ep1);

    // Manual unsubscribe removes ep1 cleanly
    const removed = await removePushSubscription({ store, uid: TEST_UID, endpoint: ep1 });
    assert.equal(removed.removed, true);
    assert.equal(removed.remaining, 0);

    // Pruning non-existent endpoint returns 0 safely
    const zeroPruned = await pruneGoneSubscriptions({
      store,
      uid: TEST_UID,
      goneEndpoints: ['https://fcm.googleapis.com/nope'],
    });
    assert.equal(zeroPruned, 0);
  });

  it('3. builds plain-text length-capped push payloads with renotify: false and strips HTML', () => {
    const payload = buildWebPushPayload({
      title: '<b>CS301</b> starts in 18m\n<script>alert(1)</script>',
      body: 'Walk 8 min to <i>LH-201</i> ' + 'x'.repeat(300),
      tag: 'class-cs301',
      deepLink: '/?tab=timetable',
      kind: 'class',
    });
    assert.equal(payload.renotify, false);
    assert.equal(payload.title.includes('<script>'), false);
    assert.equal(payload.body.includes('<i>'), false);
    assert.ok(payload.body.length <= 240);
    assert.equal(payload.tag, 'class-cs301');
    assert.equal(payload.deepLink, '/?tab=timetable');
  });

  it('4. enforces safe same-origin deepLink routing and blocks external/javascript URLs', () => {
    assert.deepEqual(resolveSafeDeepLink('/?tab=tasks'), {
      url: '/?tab=tasks',
      tab: 'tasks',
      subtab: undefined,
    });
    assert.deepEqual(resolveSafeDeepLink('/?tab=gym_mess&subtab=mess'), {
      url: '/?tab=gym_mess&subtab=mess',
      tab: 'gym_mess',
      subtab: 'mess',
    });
    assert.deepEqual(resolveSafeDeepLink('/?tab=life&subtab=email'), {
      url: '/?tab=life&subtab=email',
      tab: 'life',
      subtab: 'email',
    });
    // Unsafe / unknown links fall back safely to /?tab=today
    assert.equal(resolveSafeDeepLink('https://evil.example.com/?tab=tasks').url, '/?tab=today');
    assert.equal(resolveSafeDeepLink('//evil.example.com/x').url, '/?tab=today');
    assert.equal(resolveSafeDeepLink('javascript:alert(1)').url, '/?tab=today');
    assert.equal(resolveSafeDeepLink('/?tab=unknown&subtab=xss').url, '/?tab=today');
  });

  it('5. detects iOS not-installed vs standalone PWA and browser permission states accurately', () => {
    const iosBrowser = detectPushSupportState({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      isStandalone: false,
      hasServiceWorker: true,
      hasNotification: false,
      hasPushManager: false,
    });
    assert.equal(iosBrowser.isIos, true);
    assert.equal(iosBrowser.needsHomeScreenInstall, true);
    assert.equal(iosBrowser.supported, false);

    const iosStandalone = detectPushSupportState({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      isStandalone: true,
      hasServiceWorker: true,
      hasNotification: true,
      hasPushManager: true,
      permission: 'granted',
    });
    assert.equal(iosStandalone.isIos, true);
    assert.equal(iosStandalone.needsHomeScreenInstall, false);
    assert.equal(iosStandalone.supported, true);
    assert.equal(iosStandalone.permission, 'granted');

    const deniedDesktop = detectPushSupportState({
      userAgent: 'Mozilla/5.0 Chrome/130.0.0.0',
      isStandalone: false,
      hasServiceWorker: true,
      hasNotification: true,
      hasPushManager: true,
      permission: 'denied',
    });
    assert.equal(deniedDesktop.supported, true);
    assert.equal(deniedDesktop.permission, 'denied');
    assert.ok(deniedDesktop.reason?.includes('blocked'));

    // VAPID helpers never expose private key and convert base64url cleanly
    assert.equal(isVapidConfigured({}), false);
    assert.equal(getPublicVapidKey({}), null);
    assert.equal(
      isVapidConfigured({
        VAPID_PUBLIC_KEY: 'BPubKey123',
        VAPID_PRIVATE_KEY: 'PrivKeySecret',
        VAPID_SUBJECT: 'mailto:me@example.com',
      }),
      true
    );
    assert.equal(
      getPublicVapidKey({
        VAPID_PUBLIC_KEY: 'BPubKey123',
        VAPID_PRIVATE_KEY: 'PrivKeySecret',
        VAPID_SUBJECT: 'mailto:me@example.com',
      }),
      'BPubKey123'
    );
    const bytes = urlBase64ToUint8Array('SGVsbG8');
    assert.equal(Buffer.from(bytes).toString('utf8'), 'Hello');
  });

  it('6. caps alertState activity log strictly at 50 entries across test pushes', async () => {
    const store = createCountingMemoryDocStore();
    await upsertPushSubscription({
      store,
      uid: TEST_UID,
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/cap-test',
        keys: {
          p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
          auth: 'tBHItJI5svbpez7KI4CCXg',
        },
      },
    });
    const okSender: PushDeliverySender = {
      async send() {
        return { ok: true, statusCode: 201 };
      },
    };
    for (let i = 0; i < MAX_ACTIVITY_ENTRIES + 5; i += 1) {
      await sendTestWebPush({
        store,
        uid: TEST_UID,
        sender: okSender,
        nowUtc: new Date(Date.UTC(2026, 11, 5, 10, 0, i)),
      });
    }
    const state = await store.getDoc<AlertStateDoc>(serverOnlyPaths(TEST_UID).alertState);
    assert.equal(state?.activity.length, MAX_ACTIVITY_ENTRIES);
  });
});
