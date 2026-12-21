import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Clock,
  RefreshCw,
  Send,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {
  ALERT_KIND_LABELS,
  ALL_ALERT_KINDS,
  DEFAULT_BACKGROUND_ALERT_PREFS,
  type AlertActivityEntry,
  type AlertKind,
  type BackgroundAlertPrefs,
} from '../lib/backgroundAlertsTypes';
import { generateReminderPlan } from '../lib/reminderPlan';
import {
  readBrowserPushSupportState,
  urlBase64ToUint8Array,
  type PushSupportStatus,
} from '../lib/webPushClient';
import { getFirebaseIdToken } from '../services/firebase';
import { useCadence } from '../services/store';

export const BG_ALERTS_LOCAL_FLAG_KEY = 'cadence_bg_alerts_enabled_v1';

interface ServerAlertStateResponse {
  envBackgroundAlertsOn: boolean;
  lastTickAtUtc: string | null;
  lastPlanGeneratedAtUtc?: string | null;
  lastError: string | null;
  pushesSentToday: number;
  prefs: BackgroundAlertPrefs;
  activity: AlertActivityEntry[];
  storeUnavailable?: boolean;
  firestoreAuthError?: string | null;
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getFirebaseIdToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function formatIstShort(iso: string, timeZone: string): string {
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat('en-IN', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(d);
  } catch {
    return iso;
  }
}

export default function NotificationsSettingsPanel() {
  const {
    user,
    profile,
    courses,
    academicEvents,
    dayOrderOverrides,
    messSchedule,
    tasks,
    personalReminders,
    studyBlocks,
    gymDays,
    showToast,
  } = useCadence();

  const [support, setSupport] = useState<PushSupportStatus>(() => readBrowserPushSupportState());
  const [loading, setLoading] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [syncingPlan, setSyncingPlan] = useState(false);
  const [vapidConfigured, setVapidConfigured] = useState<boolean>(false);
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [hasDeviceSub, setHasDeviceSub] = useState<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Per-type local-notification toggles, persisted to localStorage.
  // Read fresh by the scheduler each tick, so changes take effect without a restart.
  const [localToggles, setLocalToggles] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('cadence_notif_per_type_v1');
      if (raw) return JSON.parse(raw) as Record<string, boolean>;
    } catch {}
    return { morning_brief: true, exam: true, day_recap: true, pre_class: true };
  });
  const updateLocalToggles = useCallback((updates: Record<string, boolean>) => {
    setLocalToggles((prev) => {
      const next = { ...prev, ...updates };
      try {
        localStorage.setItem('cadence_notif_per_type_v1', JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
    // Local notifications need only Notification.permission — not Web Push/VAPID.
    // Enabling a category is a user gesture, so requesting permission here is valid.
    const enabling = Object.values(updates).some((v) => v === true);
    if (!enabling || typeof Notification === 'undefined') return;
    if (Notification.permission === 'granted') {
      window.dispatchEvent(new Event('cadence:notif-permission'));
    } else if (Notification.permission === 'default') {
      void Notification.requestPermission().then((p) => {
        if (p === 'granted') window.dispatchEvent(new Event('cadence:notif-permission'));
      });
    }
  }, []);

  const [serverState, setServerState] = useState<ServerAlertStateResponse>({
    envBackgroundAlertsOn: false,
    lastTickAtUtc: null,
    lastPlanGeneratedAtUtc: null,
    lastError: null,
    pushesSentToday: 0,
    prefs: DEFAULT_BACKGROUND_ALERT_PREFS,
    activity: [],
  });

  const prefs = serverState.prefs;

  const refreshState = useCallback(async () => {
    setSupport(readBrowserPushSupportState());
    setLoading(true);
    try {
      const [vapidRes, stateRes] = await Promise.all([
        fetch('/api/push/vapid-public-key', { cache: 'no-store' }),
        fetch('/api/alerts/state', { headers: await authHeaders(), cache: 'no-store' }),
      ]);
      if (vapidRes.ok) {
        const vj = (await vapidRes.json()) as { configured?: boolean; publicKey?: string | null };
        setVapidConfigured(Boolean(vj.configured && vj.publicKey));
        setVapidPublicKey(vj.publicKey ?? null);
      }
      if (stateRes.ok) {
        const sj = (await stateRes.json()) as ServerAlertStateResponse;
        setServerState(sj);
        try {
          localStorage.setItem(BG_ALERTS_LOCAL_FLAG_KEY, sj.prefs?.enabled ? '1' : '0');
        } catch {
          // Ignore storage errors
        }
      }
      if ('serviceWorker' in navigator && 'PushManager' in window) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          const sub = reg ? await reg.pushManager.getSubscription() : null;
          setHasDeviceSub(Boolean(sub));
        } catch {
          setHasDeviceSub(false);
        }
      }
    } catch {
      // Keep safe defaults when offline or unconfigured
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState, user?.uid]);

  // Build next-48h preview deterministically from local Cadence state
  const upcomingPreview = useMemo(() => {
    return generateReminderPlan({
      now: new Date(),
      horizonHours: 48,
      timeZone: profile.timeZone || 'Asia/Kolkata',
      courses,
      academicEvents,
      dayOrderOverrides,
      messSchedule,
      tasks,
      personalReminders,
      studyBlocks,
      gymPlan: gymDays,
      prefs,
    });
  }, [
    academicEvents,
    courses,
    dayOrderOverrides,
    gymDays,
    messSchedule,
    personalReminders,
    prefs,
    profile.timeZone,
    studyBlocks,
    tasks,
  ]);

  const syncReminderPlanNow = useCallback(
    async (silent = false) => {
      setSyncingPlan(true);
      try {
        const res = await fetch('/api/alerts/reminder-plan', {
          method: 'POST',
          headers: await authHeaders(),
          body: JSON.stringify(upcomingPreview),
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          if (!silent) showToast(err.error || 'Could not sync 48h reminder plan.');
          return;
        }
        if (!silent) {
          showToast(`Synced ${upcomingPreview.entries.length} upcoming alerts to server.`);
        }
      } catch {
        if (!silent) showToast('Offline — reminder plan will sync when back online.');
      } finally {
        setSyncingPlan(false);
      }
    },
    [showToast, upcomingPreview]
  );

  const updatePrefs = async (patch: Partial<BackgroundAlertPrefs>) => {
    const merged: BackgroundAlertPrefs = {
      ...prefs,
      ...patch,
      kindToggles: {
        ...prefs.kindToggles,
        ...(patch.kindToggles ?? {}),
      },
    };
    setServerState((prev) => ({ ...prev, prefs: merged }));
    try {
      localStorage.setItem(BG_ALERTS_LOCAL_FLAG_KEY, merged.enabled ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    setSavingPrefs(true);
    try {
      const res = await fetch('/api/alerts/prefs', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify(merged),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusBanner(err.error || 'Could not persist alert preferences to server.');
      } else {
        const data = (await res.json()) as { prefs?: BackgroundAlertPrefs };
        if (data.prefs) {
          setServerState((prev) => ({ ...prev, prefs: data.prefs! }));
        }
        setStatusBanner(null);
        if (merged.enabled) {
          void syncReminderPlanNow(true);
        }
      }
    } catch {
      setStatusBanner('Network error while saving preferences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleEnableNotifications = async () => {
    const freshSupport = readBrowserPushSupportState();
    setSupport(freshSupport);
    if (!freshSupport.supported) {
      setStatusBanner(freshSupport.reason || 'Web Push is unavailable on this browser.');
      return;
    }
    if (!vapidConfigured || !vapidPublicKey) {
      setStatusBanner(
        'VAPID keys are not configured on the server yet. See docs/BACKGROUND_ALERTS_SETUP.md.'
      );
      return;
    }

    setSubscribing(true);
    setStatusBanner(null);
    try {
      // Permission is requested strictly after an explicit user tap.
      // requestPermission can stay pending forever if the browser's native
      // prompt is suppressed — race it against a timeout so the button never hangs.
      const perm =
        Notification.permission === 'default'
          ? await Promise.race([
              Notification.requestPermission(),
              new Promise<NotificationPermission>((resolve) =>
                setTimeout(() => resolve('default'), 30_000)
              ),
            ])
          : Notification.permission;
      setSupport(readBrowserPushSupportState());
      if (perm !== 'granted') {
        setStatusBanner(
          perm === 'denied'
            ? 'Notification permission was denied. Enable it in browser or iOS Settings.'
            : 'Notification permission prompt was dismissed.'
        );
        return;
      }
      window.dispatchEvent(new Event('cadence:notif-permission'));

      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        const keyBytes = urlBase64ToUint8Array(vapidPublicKey);
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes as BufferSource,
        });
      }

      const subJson = sub.toJSON();
      const res = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({
          endpoint: subJson.endpoint,
          keys: subJson.keys,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusBanner(err.error || 'Failed to save push subscription on server.');
        return;
      }
      setHasDeviceSub(true);
      showToast('This device is subscribed to Cadence Web Push.');
      await refreshState();
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Could not enable Web Push.');
    } finally {
      setSubscribing(false);
    }
  };

  const handleUnsubscribeDevice = async () => {
    setSubscribing(true);
    setStatusBanner(null);
    try {
      let endpoint: string | null = null;
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = reg ? await reg.pushManager.getSubscription() : null;
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe();
        }
      }
      if (endpoint) {
        await fetch('/api/push/unsubscribe', {
          method: 'POST',
          headers: await authHeaders(),
          body: JSON.stringify({ endpoint }),
        });
      }
      setHasDeviceSub(false);
      showToast('Unsubscribed this device from background notifications.');
      await refreshState();
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Failed to unsubscribe device.');
    } finally {
      setSubscribing(false);
    }
  };

  const handleSendTestPush = async () => {
    setSendingTest(true);
    setStatusBanner(null);
    try {
      const res = await fetch('/api/push/test', {
        method: 'POST',
        headers: await authHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sent?: number;
        pruned?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setStatusBanner(data.error || 'Test push could not be sent.');
      } else {
        showToast(
          `Test push sent to ${data.sent ?? 1} device${(data.sent ?? 1) === 1 ? '' : 's'}.`
        );
      }
      await refreshState();
    } catch {
      setStatusBanner('Network error while sending test push.');
    } finally {
      setSendingTest(false);
    }
  };

  return (
    <section
      data-testid="notifications-settings-panel"
      className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6]" />
            <span>Background Alerts &amp; Web Push (S7-lite)</span>
          </h2>
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-1">
            Opt-in Web Push alerts for Cadence reminders while the app is closed. Defaults OFF
            until you enable this switch and configure a free cron trigger (no Google Cloud Console
            required).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshState()}
          disabled={loading}
          aria-label="Refresh alert status"
          className="min-h-[40px] px-2.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#374151] dark:text-[#CBD5E1] inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Clear scope explainer: what background alerts cover vs do NOT cover */}
      <div
        data-testid="bg-alerts-scope-explainer"
        className="rounded-xl bg-[#F4F6F9] dark:bg-[#10131C] border border-[#E4E7EF] dark:border-[#262B38] p-3 text-xs text-[#374151] dark:text-[#CBD5E1] space-y-1.5"
      >
        <p className="font-semibold text-[#111827] dark:text-[#F1F5F9]">
          What background alerts cover (and what they do not)
        </p>
        <ul className="list-disc pl-4 space-y-1">
          <li>
            <strong>Covered (Cadence-originated reminders):</strong> Upcoming classes with walk
            time (skipping holidays/exam weeks), mess meal windows, task deadlines &amp; 8:00 PM
            homework nudge, personal recurring reminders, study blocks, gym sessions, and 24h &amp;
            3h exam countdowns — rebuilt automatically on data changes and nightly.
          </li>
          <li>
            <strong>Not covered (new emails &amp; Classroom assignments):</strong> S7-lite does not
            poll Gmail or Google Classroom in the background. Use the native iPhone{' '}
            <strong>Mail / Gmail</strong> and <strong>Google Classroom</strong> apps for instant
            background notifications; Cadence shows <strong>&ldquo;New since last open&rdquo;</strong>{' '}
            markers and the email digest whenever you open the app.
          </li>
          <li>
            <strong>iPhone requirement:</strong> iOS only delivers Web Push to apps installed via{' '}
            <strong>Share → Add to Home Screen</strong>.
          </li>
        </ul>
      </div>

      {/* iOS Not Installed to Home Screen Notice */}
      {support.needsHomeScreenInstall && (
        <div
          data-testid="ios-homescreen-notice"
          className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5"
        >
          <Smartphone className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">Install Cadence to your iPhone Home Screen first</p>
            <p>
              iOS only supports Web Push inside Home Screen web apps. In Safari, tap{' '}
              <strong>Share → Add to Home Screen</strong>, then open Cadence from your Home Screen
              icon to enable notifications.
            </p>
          </div>
        </div>
      )}

      {/* Server Firestore auth warning if cron store is unreachable */}
      {serverState.firestoreAuthError && (
        <div
          data-testid="notifications-firestore-auth-warning"
          className="rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 p-3 text-xs text-rose-900 dark:text-rose-200 flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Server Firestore cron credentials error: {serverState.firestoreAuthError} Check{' '}
            <strong>Deployment Check</strong> below and <code>docs/BACKGROUND_ALERTS_SETUP.md</code>.
          </span>
        </div>
      )}

      {/* Status / Error banner */}
      {statusBanner && (
        <div
          data-testid="notifications-status-banner"
          className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{statusBanner}</span>
        </div>
      )}

      {/* Global Kill Switch (Default OFF) */}
      <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] p-3.5">
        <div>
          <p className="text-xs font-semibold text-[#111827] dark:text-[#F1F5F9]">
            Background alerts master switch
          </p>
          <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
            {prefs.enabled
              ? serverState.envBackgroundAlertsOn
                ? 'Active — cron ticks can deliver due Cadence reminders.'
                : 'On in app, waiting for server BACKGROUND_ALERTS=on.'
              : 'OFF (default) — zero background pushes will be sent.'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={prefs.enabled}
          data-testid="bg-alerts-master-toggle"
          disabled={savingPrefs}
          onClick={() => void updatePrefs({ enabled: !prefs.enabled })}
          className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold transition-colors ${
            prefs.enabled
              ? 'bg-[#2563EB] text-white'
              : 'bg-[#F4F6F9] dark:bg-[#1E2330] text-[#374151] dark:text-[#CBD5E1] border border-[#E4E7EF] dark:border-[#262B38]'
          }`}
        >
          {prefs.enabled ? 'Enabled' : 'Off'}
        </button>
      </div>

      {/* Device Web Push Controls */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B7280] dark:text-[#94A3B8]">
          <span>
            Browser permission:{' '}
            <strong className="text-[#111827] dark:text-[#F1F5F9]">{support.permission}</strong>
          </span>
          <span>
            This device:{' '}
            <strong className="text-[#111827] dark:text-[#F1F5F9]">
              {hasDeviceSub ? 'Subscribed' : 'Not subscribed'}
            </strong>
          </span>
          <span>
            Today&apos;s pushes:{' '}
            <strong className="text-[#111827] dark:text-[#F1F5F9]">
              {serverState.pushesSentToday} / {prefs.dailyPushCap}
            </strong>
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="enable-notifications-btn"
            disabled={subscribing || support.needsHomeScreenInstall || !support.supported}
            onClick={() => void handleEnableNotifications()}
            className="min-h-[44px] px-3.5 rounded-xl bg-[#2563EB] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Bell className="w-3.5 h-3.5" />
            <span>{subscribing ? 'Working…' : 'Enable notifications'}</span>
          </button>

          <button
            type="button"
            data-testid="send-test-push-btn"
            disabled={sendingTest || !vapidConfigured}
            onClick={() => void handleSendTestPush()}
            className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{sendingTest ? 'Sending…' : 'Send test push'}</span>
          </button>

          <button
            type="button"
            data-testid="unsubscribe-device-btn"
            disabled={subscribing}
            onClick={() => void handleUnsubscribeDevice()}
            className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#6B7280] dark:text-[#94A3B8] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <BellOff className="w-3.5 h-3.5" />
            <span>Unsubscribe this device</span>
          </button>
        </div>

        {!vapidConfigured && (
          <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
            Web Push VAPID keys are not configured on the server yet — follow{' '}
            <code>docs/BACKGROUND_ALERTS_SETUP.md</code> to generate keys and enable push delivery.
          </p>
        )}
      </div>

      {/* Quiet Hours, Daily Cap & Lead Times */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
        <label className="block text-xs space-y-1">
          <span className="text-[#6B7280] dark:text-[#94A3B8]">Quiet hours start</span>
          <input
            type="time"
            data-testid="quiet-hours-start"
            value={prefs.quietHoursStart}
            onChange={(e) => void updatePrefs({ quietHoursStart: e.target.value })}
            className="w-full min-h-[42px] px-2.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#10131C] text-xs text-[#111827] dark:text-[#F1F5F9]"
          />
        </label>
        <label className="block text-xs space-y-1">
          <span className="text-[#6B7280] dark:text-[#94A3B8]">Quiet hours end</span>
          <input
            type="time"
            data-testid="quiet-hours-end"
            value={prefs.quietHoursEnd}
            onChange={(e) => void updatePrefs({ quietHoursEnd: e.target.value })}
            className="w-full min-h-[42px] px-2.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#10131C] text-xs text-[#111827] dark:text-[#F1F5F9]"
          />
        </label>
        <label className="block text-xs space-y-1">
          <span className="text-[#6B7280] dark:text-[#94A3B8]">Daily push cap</span>
          <input
            type="number"
            min={1}
            max={100}
            data-testid="daily-push-cap"
            value={prefs.dailyPushCap}
            onChange={(e) => void updatePrefs({ dailyPushCap: Number(e.target.value) || 30 })}
            className="w-full min-h-[42px] px-2.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#10131C] text-xs text-[#111827] dark:text-[#F1F5F9]"
          />
        </label>
        <label className="block text-xs space-y-1">
          <span className="text-[#6B7280] dark:text-[#94A3B8]">Class lead (min)</span>
          <input
            type="number"
            min={0}
            max={60}
            value={prefs.classLeadMinutes}
            onChange={(e) => void updatePrefs({ classLeadMinutes: Number(e.target.value) || 0 })}
            className="w-full min-h-[42px] px-2.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#10131C] text-xs text-[#111827] dark:text-[#F1F5F9]"
          />
        </label>
      </div>

      {/* Per-Kind Toggles (7 Cadence-originated kinds) */}
      <div className="space-y-2">
        <p className="text-xs font-semibold text-[#111827] dark:text-[#F1F5F9]">
          Reminder categories
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {ALL_ALERT_KINDS.map((kind: AlertKind) => {
            const on = prefs.kindToggles[kind] !== false;
            return (
              <label
                key={kind}
                className="flex items-center justify-between gap-2 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] px-3 py-2 text-xs cursor-pointer"
              >
                <span className="text-[#374151] dark:text-[#CBD5E1]">
                  {ALERT_KIND_LABELS[kind]}
                </span>
                <input
                  type="checkbox"
                  data-testid={`alert-kind-${kind}`}
                  checked={on}
                  onChange={() =>
                    void updatePrefs({
                      kindToggles: { ...prefs.kindToggles, [kind]: !on },
                    })
                  }
                  className="h-4 w-4 accent-[#2563EB]"
                />
              </label>
            );
          })}
        </div>
      </div>

      {/* Local (in-app) notification categories */}
      <div className="space-y-2">
        <p className="text-xs font-semibold text-[#111827] dark:text-[#F1F5F9]">
          Local notification categories
        </p>
        <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
          Delivered while the PWA is open (Web Push covers when closed). Turning a
          category on is the only place permission is requested — never on app open.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {[
            { id: 'morning_brief', label: 'Morning brief' },
            { id: 'exam', label: 'Exam nudges' },
            { id: 'day_recap', label: 'Day recap' },
            { id: 'pre_class', label: 'Pre-class reminders' },
          ].map((cat) => {
            const on = localToggles[cat.id] !== false;
            return (
              <label
                key={cat.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] px-3 py-2 text-xs cursor-pointer"
              >
                <span className="text-[#374151] dark:text-[#CBD5E1]">{cat.label}</span>
                <input
                  type="checkbox"
                  data-testid={`local-notif-${cat.id}`}
                  checked={on}
                  onChange={() => void updateLocalToggles({ [cat.id]: !on })}
                  className="h-4 w-4 accent-[#2563EB]"
                />
              </label>
            );
          })}
        </div>
      </div>

      {/* Preview Upcoming Alerts (48h) */}
      <div
        data-testid="upcoming-alerts-preview"
        className="space-y-2 border-t border-[#E4E7EF] dark:border-[#262B38] pt-3"
      >
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>Preview upcoming alerts (next 48h · {upcomingPreview.entries.length})</span>
          </p>
          <button
            type="button"
            disabled={syncingPlan}
            onClick={() => void syncReminderPlanNow(false)}
            className="text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline disabled:opacity-50"
          >
            {syncingPlan ? 'Syncing…' : 'Sync plan now'}
          </button>
        </div>
        {upcomingPreview.entries.length === 0 ? (
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
            No alerts scheduled in the next 48 hours based on your current timetable, meals, tasks,
            and reminders.
          </p>
        ) : (
          <ul className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
            {upcomingPreview.entries.slice(0, 12).map((entry) => (
              <li
                key={entry.id}
                className="rounded-xl bg-[#F4F6F9] dark:bg-[#10131C] px-3 py-2 text-xs flex items-start justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="font-medium text-[#111827] dark:text-[#F1F5F9] truncate">
                    {entry.title}
                  </p>
                  <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8] truncate">
                    {entry.body}
                  </p>
                </div>
                <span className="text-[11px] font-mono text-[#6B7280] dark:text-[#94A3B8] shrink-0">
                  {formatIstShort(entry.atUtc, profile.timeZone || 'Asia/Kolkata')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Alerts Activity Log (last 50) */}
      <div
        data-testid="alerts-activity-list"
        className="space-y-2 border-t border-[#E4E7EF] dark:border-[#262B38] pt-3"
      >
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-[#111827] dark:text-[#F1F5F9]">
            Alerts activity (last 50)
          </p>
          <span className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
            Cadence reminders only
          </span>
        </div>
        {serverState.activity.length === 0 ? (
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
            No background alerts sent or suppressed yet.
          </p>
        ) : (
          <ul className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
            {serverState.activity.slice(0, 50).map((item) => (
              <li
                key={`${item.id}_${item.atUtc}`}
                className="rounded-xl border border-[#E4E7EF] dark:border-[#262B38] px-3 py-2 text-xs space-y-0.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#111827] dark:text-[#F1F5F9] truncate">
                    {item.title}
                  </span>
                  <span className="text-[10px] font-mono uppercase text-[#6B7280] dark:text-[#94A3B8] shrink-0">
                    {item.status} · {formatIstShort(item.atUtc, profile.timeZone || 'Asia/Kolkata')}
                  </span>
                </div>
                <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">{item.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Instant kill-switch footnote */}
      <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8] flex items-center gap-1.5 pt-1">
        <Trash2 className="w-3 h-3 shrink-0" />
        <span>
          Instant stop (&lt;1 min): toggle the master switch Off above, set{' '}
          <code>BACKGROUND_ALERTS=off</code>, or pause your cron job.
        </span>
      </div>
    </section>
  );
}
