import type { HubTab } from '../types/cadence';

export type BrowserNotificationPermission = 'default' | 'granted' | 'denied' | 'unsupported';

export interface PushSupportStatus {
  supported: boolean;
  isIos: boolean;
  isStandalone: boolean;
  needsHomeScreenInstall: boolean;
  permission: BrowserNotificationPermission;
  reason?: string;
}

const ALLOWED_TABS = new Set<HubTab>(['today', 'timetable', 'tasks', 'gym_mess', 'life']);
const ALLOWED_SUBTABS = new Set<string>([
  'gym',
  'mess',
  'habits',
  'payments',
  'health',
  'email',
  'settings',
]);

/**
 * Converts a URL-safe base64 VAPID public key into a Uint8Array for PushManager.subscribe().
 */
export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const clean = base64String.trim();
  const padding = '='.repeat((4 - (clean.length % 4)) % 4);
  const base64 = (clean + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData =
    typeof atob === 'function'
      ? atob(base64)
      : Buffer.from(base64, 'base64').toString('binary');
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * Strictly validates and normalizes a push notification deep link to a safe same-origin Cadence route.
 * Rejects external origins, protocol-relative URLs, javascript: URIs, and unknown tabs.
 */
export function resolveSafeDeepLink(raw: string | null | undefined): {
  url: string;
  tab: HubTab;
  subtab?: string;
} {
  if (!raw || typeof raw !== 'string') {
    return { url: '/?tab=today', tab: 'today' };
  }
  const trimmed = raw.trim();
  // Must start with a single '/' and never '//' or a scheme
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\r\n\0]/.test(trimmed)) {
    return { url: '/?tab=today', tab: 'today' };
  }
  try {
    const parsed = new URL(trimmed, 'https://cadence.local');
    if (parsed.origin !== 'https://cadence.local') {
      return { url: '/?tab=today', tab: 'today' };
    }
    const rawTab = parsed.searchParams.get('tab') as HubTab | null;
    const tab: HubTab = rawTab && ALLOWED_TABS.has(rawTab) ? rawTab : 'today';
    const rawSubtab = parsed.searchParams.get('subtab');
    const subtab = rawSubtab && ALLOWED_SUBTABS.has(rawSubtab) ? rawSubtab : undefined;
    const outParams = new URLSearchParams();
    outParams.set('tab', tab);
    if (subtab) outParams.set('subtab', subtab);
    return {
      url: `/?${outParams.toString()}`,
      tab,
      subtab,
    };
  } catch {
    return { url: '/?tab=today', tab: 'today' };
  }
}

/**
 * Pure detector for Web Push capability, iOS Home Screen standalone status, and permission state.
 */
export function detectPushSupportState(env: {
  userAgent: string;
  isStandalone: boolean;
  hasServiceWorker: boolean;
  hasNotification: boolean;
  hasPushManager: boolean;
  permission?: BrowserNotificationPermission;
}): PushSupportStatus {
  const ua = env.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua));
  const needsHomeScreenInstall = isIos && !env.isStandalone;

  if (needsHomeScreenInstall) {
    return {
      supported: false,
      isIos: true,
      isStandalone: false,
      needsHomeScreenInstall: true,
      permission: env.hasNotification ? env.permission ?? 'default' : 'unsupported',
      reason:
        'iPhone Safari only allows Web Push after adding Cadence to your Home Screen (Share -> Add to Home Screen) and opening the installed icon.',
    };
  }

  if (!env.hasServiceWorker || !env.hasNotification || !env.hasPushManager) {
    return {
      supported: false,
      isIos,
      isStandalone: env.isStandalone,
      needsHomeScreenInstall: false,
      permission: 'unsupported',
      reason: 'This browser does not support standard Web Push notifications.',
    };
  }

  const permission: BrowserNotificationPermission = env.permission ?? 'default';
  return {
    supported: true,
    isIos,
    isStandalone: env.isStandalone,
    needsHomeScreenInstall: false,
    permission,
    reason:
      permission === 'denied'
        ? 'Notifications are blocked for this site. Re-enable them in browser/iOS Settings -> Notifications.'
        : undefined,
  };
}

/**
 * Reads live browser environment signals for `detectPushSupportState`.
 */
export function readBrowserPushSupportState(): PushSupportStatus {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      supported: false,
      isIos: false,
      isStandalone: false,
      needsHomeScreenInstall: false,
      permission: 'unsupported',
    };
  }
  const nav = navigator as Navigator & { standalone?: boolean };
  const isStandalone =
    Boolean(nav.standalone) ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches);
  const hasNotification = typeof Notification !== 'undefined';
  const permission: BrowserNotificationPermission = hasNotification
    ? (Notification.permission as BrowserNotificationPermission)
    : 'unsupported';

  return detectPushSupportState({
    userAgent: navigator.userAgent || '',
    isStandalone,
    hasServiceWorker: 'serviceWorker' in navigator,
    hasNotification,
    hasPushManager: 'PushManager' in window,
    permission,
  });
}
