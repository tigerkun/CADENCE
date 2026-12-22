import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  Bell,
  CalendarDays,
  Check,
  CheckSquare,
  Compass,
  Dumbbell,
  LayoutDashboard,
  Mic,
  Moon,
  RotateCcw,
  Search,
  Sun,
  Timer,
  X,
} from 'lucide-react';
import { CadenceMascot } from './components/CadenceMascot';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { OfflineIndicator, PWAInstallButton, SWUpdateToast } from './components/PWAHelpers';
import { PullToRefresh } from './components/PullToRefresh';
import { TodayView } from './components/TodayView';
import {
  listPendingVoiceRecordings,
  playRestTimerChime,
  type PendingVoiceRecording,
} from './lib/audioQueue';
import { getLocalDateParts } from './lib/dates';
import { getFeatureFlags, subscribeFeatureFlags } from './lib/featureFlags';
import { evaluateEveningHabitNudge } from './lib/habits';
import { extractSharedCaptureText, shouldAutoProcessOfflineQueue } from './lib/voiceReview';
import { resolveSafeDeepLink } from './lib/webPushClient';
import { startScheduler, stopScheduler } from './lib/notificationScheduler';
import { useCadence } from './services/store';
import type { AcademicEvent, Course, DailyMetric, HubTab, TaskItem } from './types/cadence';

// Code-split heavy views and modals so initial JS stays lightweight and Today paints immediately
const TimetableView = lazy(() =>
  import('./components/TimetableView').then((m) => ({ default: m.TimetableView }))
);
const TasksView = lazy(() =>
  import('./components/TasksView').then((m) => ({ default: m.TasksView }))
);
const GymMessView = lazy(() =>
  import('./components/GymMessView').then((m) => ({ default: m.GymMessView }))
);
const LifeView = lazy(() =>
  import('./components/LifeView').then((m) => ({ default: m.LifeView }))
);
const VoiceCaptureSheet = lazy(() =>
  import('./components/VoiceCaptureSheet').then((m) => ({ default: m.VoiceCaptureSheet }))
);
const SetupWizardModal = lazy(() =>
  import('./components/SetupWizardModal').then((m) => ({ default: m.SetupWizardModal }))
);
const CalendarConfirmModal = lazy(() =>
  import('./components/CalendarConfirmModal').then((m) => ({ default: m.CalendarConfirmModal }))
);
const GlobalSearchModal = lazy(() => import('./components/GlobalSearchModal'));

const NUDGE_DISMISSED_KEY = 'cadence_habit_nudge_dismissed_v1';

const NAV_ITEMS: Array<{ id: HubTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'today', label: 'Today', icon: LayoutDashboard },
  { id: 'timetable', label: 'Timetable', icon: CalendarDays },
  { id: 'tasks', label: 'Tasks', icon: CheckSquare },
  { id: 'gym_mess', label: 'Gym & Mess', icon: Dumbbell },
  { id: 'life', label: 'Life', icon: Compass },
];

function formatCountdownSeconds(sec: number): string {
  const safe = Math.max(0, Math.ceil(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function ViewFallback() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading view">
      <div className="cadence-shimmer h-8 w-1/3 rounded-xl" />
      <div className="cadence-shimmer h-28 rounded-2xl" />
      <div className="cadence-shimmer h-20 rounded-2xl" />
      <div className="cadence-shimmer h-20 rounded-2xl" />
    </div>
  );
}

export default function App() {
  const {
    user,
    isSigningIn,
    isOnline,
    profile,
    habits,
    courses,
    academicEvents,
    dayOrderOverrides,
    messSchedule,
    tasks,
    dailyMetrics,
    fullSyncRunning,
    syncStatus,
    personalReminders,
    studyBlocks,
    gymDays,
    toastMessage,
    toastUndoEntryId,
    calendarConfirm,
    activeTab,
    subtabHint,
    activeRestTimer,
    activeFocusTimer,
    setActiveTabDirect,
    clearRestTimer,
    clearFocusTimer,
    signInWithGoogle,
    updateProfile,
    toggleHabitCompletion,
    undoActionById,
    showToast,
    dismissToast,
  } = useCadence();

  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceLaunchedFromShortcut, setVoiceLaunchedFromShortcut] = useState(false);
  const [voiceCourseId, setVoiceCourseId] = useState<string | null>(null);
  const [pendingVoiceToProcess, setPendingVoiceToProcess] = useState<PendingVoiceRecording | null>(null);
  const [sharedInitialText, setSharedInitialText] = useState<string | null>(null);
  const [queueRefreshTrigger, setQueueRefreshTrigger] = useState(0);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [flags, setFlags] = useState(() => getFeatureFlags());
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  // Cold-open splash: Cady pops in and waves, then fades to reveal the app.
  const [splashLeaving, setSplashLeaving] = useState(false);
  const [splashMounted, setSplashMounted] = useState(true);
  const wasOnlineRef = useRef<boolean>(isOnline);
  const chimedTimerIdsRef = useRef<Set<string>>(new Set());

  // Mascot reaction state
  const [celebrateUntil, setCelebrateUntil] = useState<number | null>(null);
  const [thinking, setThinking] = useState(false);
  const prevTaskCompletedRef = useRef<Map<string, boolean>>(new Map());
  const parallaxFrameRef = useRef<number>(0);

  useEffect(() => subscribeFeatureFlags(() => setFlags(getFeatureFlags())), []);

  // Splash timing — Cady waves ~1.3s, fades out, then unmounts.
  useEffect(() => {
    const leaveTimer = window.setTimeout(() => setSplashLeaving(true), 1300);
    const unmountTimer = window.setTimeout(() => setSplashMounted(false), 1750);
    return () => {
      window.clearTimeout(leaveTimer);
      window.clearTimeout(unmountTimer);
    };
  }, []);

  // Celebrate briefly when any task transitions incomplete → complete.
  useEffect(() => {
    const prev = prevTaskCompletedRef.current;
    const now = new Map<string, boolean>();
    for (const t of tasks) now.set(t.id, !!t.completed);
    let completedJustNow = false;
    for (const [id, done] of now) {
      if (done && prev.get(id) !== true) completedJustNow = true;
    }
    prevTaskCompletedRef.current = now;
    if (completedJustNow) {
      setCelebrateUntil(Date.now() + 1200);
      const timer = window.setTimeout(() => setCelebrateUntil(null), 1200);
      return () => window.clearTimeout(timer);
    }
  }, [tasks]);

  // Thinking while a full sync runs or any source is syncing/errored.
  useEffect(() => {
    const syncing =
      fullSyncRunning ||
      Object.values(syncStatus).some((s) => s.state === 'syncing' || s.state === 'error');
    setThinking(syncing);
  }, [fullSyncRunning, syncStatus]);

  // Time-of-day tint class on root (subtle orb hue shifts).
  useEffect(() => {
    const setTOD = () => {
      const h = new Date().getHours();
      const tod = h < 6 ? 'night' : h < 12 ? 'morning' : h < 18 ? 'midday' : 'evening';
      document.documentElement.setAttribute('data-cadence-tod', tod);
    };
    setTOD();
  }, []);

  // Gentle scroll parallax on the ambient orbs. Uses the CSS `translate`
  // property (independent of the drift `transform` animation) so it composes
  // cleanly — and avoids putting transform/will-change on a wrapper, which
  // would create a containing block for the position:fixed orbs and cause
  // horizontal overflow. Skipped under prefers-reduced-motion.
  useEffect(() => {
    if (typeof matchMedia === 'undefined' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      parallaxFrameRef.current = window.requestAnimationFrame(() => {
        const y = window.scrollY || 0;
        document.documentElement.style.setProperty('--cadence-orb-y', `${y * 0.03}px`);
        ticking = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.cancelAnimationFrame(parallaxFrameRef.current);
      document.documentElement.style.removeProperty('--cadence-orb-y');
    };
  }, []);

  // Local (Notification API) reminder scheduler — starts only when the user has
  // granted permission (never auto-prompts on app open); the Settings toggle is
  // the only entry point for requesting permission.
  const alertPrefsRef = useRef<{
    quietHoursStart?: string;
    quietHoursEnd?: string;
    kindToggles?: Record<string, boolean>;
    dailyPushCap?: number;
  } | null>(null);
  const schedulerGettersRef = useRef<{
    fetchPlan: () => Promise<{ entries: Array<{ kind: string; atUtc: string; title: string; body?: string; deepLink?: string }> }>;
    getCourses: () => Course[];
    getAcademicEvents: () => AcademicEvent[];
    getTasks: () => TaskItem[];
    getDailyMetrics: () => DailyMetric[];
    getPrefs: () => { quietHoursStart?: string; quietHoursEnd?: string; kindToggles?: Record<string, boolean>; dailyPushCap?: number };
    getToggles: () => Record<string, boolean>;
  } | null>(null);
  schedulerGettersRef.current = {
    // /api/alerts/state returns the stored 48h plan (upcomingPlan) plus alert prefs
    // in one authenticated read — there is no GET on /api/alerts/reminder-plan.
    fetchPlan: async () => {
      try {
        const { getFirebaseIdToken } = await import('./services/firebase');
        const token = await getFirebaseIdToken();
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch('/api/alerts/state', { headers, cache: 'no-store' });
        if (!res.ok) return { entries: [] };
        const data = (await res.json()) as {
          prefs?: { quietHoursStart?: string; quietHoursEnd?: string; kindToggles?: Record<string, boolean>; dailyPushCap?: number };
          upcomingPlan?: Array<{ kind: string; atUtc: string; title: string; body?: string; deepLink?: string }>;
        };
        alertPrefsRef.current = data.prefs ?? null;
        return { entries: data.upcomingPlan ?? [] };
      } catch {
        return { entries: [] };
      }
    },
    getCourses: () => courses,
    getAcademicEvents: () => academicEvents,
    getTasks: () => tasks,
    getDailyMetrics: () => dailyMetrics,
    getPrefs: () => {
      const p = alertPrefsRef.current;
      return {
        quietHoursStart: p?.quietHoursStart || profile.notifications.quietHoursStart || '',
        quietHoursEnd: p?.quietHoursEnd || profile.notifications.quietHoursEnd || '',
        kindToggles: p?.kindToggles ?? {},
        dailyPushCap: p?.dailyPushCap,
      };
    },
    getToggles: () => {
      try {
        const raw = localStorage.getItem('cadence_notif_per_type_v1');
        return raw ? (JSON.parse(raw) as Record<string, boolean>) : { morning_brief: true, exam: true, day_recap: true, pre_class: true };
      } catch {
        return { morning_brief: true, exam: true, day_recap: true, pre_class: true };
      }
    },
  };
  const [schedulerStarted, setSchedulerStarted] = useState(false);
  const [notifPermNonce, setNotifPermNonce] = useState(0);
  useEffect(() => {
    const onPerm = () => setNotifPermNonce((n) => n + 1);
    window.addEventListener('cadence:notif-permission', onPerm);
    return () => window.removeEventListener('cadence:notif-permission', onPerm);
  }, []);
  useEffect(() => {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'granted') {
      startScheduler(schedulerGettersRef.current!);
      setSchedulerStarted(true);
    } else if (schedulerStarted) {
      stopScheduler();
      setSchedulerStarted(false);
    }
    return () => stopScheduler();
  }, [Notification.permission, schedulerStarted, notifPermNonce]);

  const mascotReaction =
    celebrateUntil !== null && Date.now() < celebrateUntil
      ? 'cadence-mascot--celebrate'
      : thinking
        ? 'cadence-mascot--thinking'
        : undefined;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && flags.customizationPackEnabled) {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [flags.customizationPackEnabled]);

  // Tick active rest/focus countdown timers smoothly when running
  useEffect(() => {
    if (!activeRestTimer && !activeFocusTimer) return;
    setNowTickMs(Date.now());
    const interval = window.setInterval(() => {
      const now = Date.now();
      setNowTickMs(now);
      if (activeRestTimer && Date.parse(activeRestTimer.endsAtUtc) <= now && !chimedTimerIdsRef.current.has(activeRestTimer.id)) {
        chimedTimerIdsRef.current.add(activeRestTimer.id);
        playRestTimerChime();
        showToast(`${activeRestTimer.label || 'Rest timer'} finished.`);
        clearRestTimer();
      }
      if (activeFocusTimer && Date.parse(activeFocusTimer.endsAtUtc) <= now && !chimedTimerIdsRef.current.has(activeFocusTimer.id)) {
        chimedTimerIdsRef.current.add(activeFocusTimer.id);
        playRestTimerChime();
        showToast(`${activeFocusTimer.label || 'Focus session'} complete.`);
        clearFocusTimer();
      }
    }, 500);
    return () => window.clearInterval(interval);
  }, [activeFocusTimer, activeRestTimer, clearFocusTimer, clearRestTimer, showToast]);

  // 8:00 PM Homework & Gym Habit Nudge state (in-app banner only)
  const [nudgeDismissedDate, setNudgeDismissedDate] = useState<string | null>(() => {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(NUDGE_DISMISSED_KEY) : null;
    } catch {
      return null;
    }
  });
  const [eveningNudge, setEveningNudge] = useState<{
    dateLocal: string;
    message: string;
    missingHabits: Array<{ id: string; title: string }>;
  } | null>(null);

  // B4 / Spike (b): Deep link /?dictate=1 and Web Share Target /?share_text=...
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sharedText = extractSharedCaptureText(window.location.search);
    if (params.get('tab')) {
      const resolved = resolveSafeDeepLink(`${window.location.pathname}${window.location.search}`);
      setActiveTabDirect(resolved.tab, resolved.subtab);
      params.delete('tab');
      params.delete('subtab');
      const cleaned = params.toString();
      const nextUrl = `${window.location.pathname}${cleaned ? `?${cleaned}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    } else if (params.get('dictate') === '1') {
      setVoiceLaunchedFromShortcut(true);
      setVoiceOpen(true);
      params.delete('dictate');
      const cleaned = params.toString();
      const nextUrl = `${window.location.pathname}${cleaned ? `?${cleaned}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    } else if (sharedText) {
      setSharedInitialText(sharedText);
      setVoiceOpen(true);
      params.delete('share_title');
      params.delete('share_text');
      params.delete('share_url');
      const cleaned = params.toString();
      const nextUrl = `${window.location.pathname}${cleaned ? `?${cleaned}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [setActiveTabDirect]);

  // S7-lite: Lazy 48h reminder-plan rebuild on data changes and nightly rollover (strictly OFF by default)
  const lastSyncedPlanDateRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user || !isOnline) return;
    let enabled = false;
    try {
      enabled = localStorage.getItem('cadence_bg_alerts_enabled_v1') === '1';
    } catch {
      enabled = false;
    }
    if (!enabled) return;

    const pushPlan = async () => {
      try {
        const [{ generateReminderPlan }, { getFirebaseIdToken }] = await Promise.all([
          import('./lib/reminderPlan'),
          import('./services/firebase'),
        ]);
        const token = await getFirebaseIdToken();
        if (!token) return;
        const plan = generateReminderPlan({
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
        });
        await fetch('/api/alerts/reminder-plan', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(plan),
        });
        lastSyncedPlanDateRef.current = getLocalDateParts(
          new Date(),
          profile.timeZone || 'Asia/Kolkata'
        ).dateLocal;
      } catch {
        // Non-fatal; Settings -> Deployment Check surfaces server store status
      }
    };

    const debounceId = window.setTimeout(() => {
      void pushPlan();
    }, 2000);

    // Nightly rollover check every 30 minutes while app is open
    const nightlyIntervalId = window.setInterval(() => {
      const currentDateLocal = getLocalDateParts(
        new Date(),
        profile.timeZone || 'Asia/Kolkata'
      ).dateLocal;
      if (lastSyncedPlanDateRef.current && lastSyncedPlanDateRef.current !== currentDateLocal) {
        void pushPlan();
      }
    }, 30 * 60_000);

    return () => {
      window.clearTimeout(debounceId);
      window.clearInterval(nightlyIntervalId);
    };
  }, [
    academicEvents,
    courses,
    dayOrderOverrides,
    gymDays,
    isOnline,
    messSchedule,
    personalReminders,
    profile.timeZone,
    studyBlocks,
    tasks,
    user,
  ]);

  // Offline voice queue: automatically process queued recordings when reconnecting online
  useEffect(() => {
    const prevOnline = wasOnlineRef.current;
    wasOnlineRef.current = isOnline;
    if (!prevOnline && isOnline) {
      void (async () => {
        const queued = await listPendingVoiceRecordings();
        if (
          shouldAutoProcessOfflineQueue({
            wasOnline: prevOnline,
            isOnline,
            pendingCount: queued.length,
            sheetAlreadyOpen: voiceOpen,
          })
        ) {
          setVoiceCourseId(queued[0].activeCourseId ?? null);
          setPendingVoiceToProcess(queued[0]);
          setVoiceOpen(true);
          showToast(
            `Back online — processing ${queued.length} queued voice note${queued.length > 1 ? 's' : ''}.`
          );
        }
      })();
    }
  }, [isOnline, showToast, voiceOpen]);

  // Evaluate 8:00 PM Homework & Gym nudge every 60s (paused when tab is hidden)
  useEffect(() => {
    const runEval = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const nowParts = getLocalDateParts(new Date(), profile.timeZone);
      const result = evaluateEveningHabitNudge({
        enabled: profile.notifications.habitsEveningNudge ?? true,
        habits,
        dateLocal: nowParts.dateLocal,
        nowTimeLocal: nowParts.timeLocal,
        nudgeTimeLocal: profile.notifications.habitsNudgeTimeLocal ?? '20:00',
        quietHoursStart: profile.notifications.quietHoursStart,
        quietHoursEnd: profile.notifications.quietHoursEnd,
        dismissedDateLocal: nudgeDismissedDate,
      });
      if (!result.shouldNudge) {
        setEveningNudge(null);
        return;
      }
      setEveningNudge({
        dateLocal: nowParts.dateLocal,
        message: result.body,
        missingHabits: result.pendingHabits.map((h) => ({ id: h.id, title: h.title })),
      });
    };

    runEval();
    const id = window.setInterval(runEval, 60_000);
    const onVis = () => {
      if (!document.hidden) runEval();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [habits, nudgeDismissedDate, profile.notifications, profile.timeZone]);

  const handleOpenVoiceCapture = (
    courseId?: string | null,
    pendingRec?: PendingVoiceRecording | null
  ) => {
    setVoiceLaunchedFromShortcut(false);
    setVoiceCourseId(courseId ?? null);
    setPendingVoiceToProcess(pendingRec ?? null);
    setVoiceOpen(true);
  };

  const handleNavigateTab = (tab: HubTab, subtab?: string) => {
    setActiveTabDirect(tab, subtab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const cycleTheme = () => {
    const next = profile.theme === 'dark' ? 'light' : 'dark';
    void updateProfile({ theme: next });
  };

  const handleDismissEveningNudge = () => {
    if (!eveningNudge) return;
    setNudgeDismissedDate(eveningNudge.dateLocal);
    setEveningNudge(null);
    try {
      localStorage.setItem(NUDGE_DISMISSED_KEY, eveningNudge.dateLocal);
    } catch {
      // Ignore
    }
  };

  return (
    <div className="min-h-dvh-shell cadence-app-bg text-[#111827] dark:text-[#F1F5F9] flex flex-col md:flex-row">
      {/* Ambient drifting color orbs — pure CSS, disabled under reduced-motion */}
      <div className="cadence-ambient-orb cadence-ambient-orb-a" aria-hidden="true" />
      <div className="cadence-ambient-orb cadence-ambient-orb-b" aria-hidden="true" />
      <div className="cadence-ambient-orb cadence-ambient-orb-c" aria-hidden="true" />

      {/* Cold-open splash — Cady pops in waving, then fades to reveal the app */}
      {splashMounted && (
        <div
          className={`cadence-splash${splashLeaving ? ' cadence-splash-leaving' : ''}`}
          role="status"
          aria-label="Cadence"
        >
          <div className="cadence-splash-pop">
            <CadenceMascot
              size={120}
              className={`cadence-mascot-wave${mascotReaction ? ` ${mascotReaction}` : ''}`}
            />
          </div>
          <div className="cadence-splash-title text-[#111827] dark:text-[#F1F5F9]">Cadence</div>
          <div className="cadence-splash-tag">Your student life, handled.</div>
        </div>
      )}
      {/* DESKTOP 248px LEFT SIDEBAR */}
      <aside className="hidden md:flex md:flex-col md:w-[248px] shrink-0 border-r border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#161922] sticky top-0 h-dvh">
        <div className="px-5 py-5 flex items-center gap-2.5 border-b border-[#E4E7EF] dark:border-[#262B38]">
          <CadenceMascot size={34} className={mascotReaction ?? undefined} />
          <div>
            <div className="font-display font-bold text-base tracking-tight leading-none">Cadence</div>
            <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8] mt-0.5">Student Life Hub</div>
          </div>
        </div>

        <div className="p-3 space-y-2">
          <button
            type="button"
            onClick={() => handleOpenVoiceCapture(null, null)}
            className="w-full min-h-[44px] rounded-xl cadence-accent-bg text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
          >
            <Mic className="w-4 h-4" />
            <span>Voice-to-Task</span>
          </button>
          {flags.customizationPackEnabled && (
            <button
              type="button"
              data-testid="desktop-search-btn"
              onClick={() => setSearchOpen(true)}
              className="w-full min-h-[44px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#4B5563] dark:text-[#CBD5E1] hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E] inline-flex items-center justify-between gap-2"
            >
              <span className="inline-flex items-center gap-2">
                <Search className="w-4 h-4" />
                <span>Search / Quick Add</span>
              </span>
              <span className="font-mono text-[10px] opacity-70">⌘K</span>
            </button>
          )}
        </div>

        <nav className="flex-1 px-3 py-1 space-y-1" aria-label="Main navigation">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleNavigateTab(id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full min-h-[44px] px-3.5 rounded-xl text-sm font-medium flex items-center gap-3 transition-all ${
                  active
                    ? 'bg-[#EFF6FF] dark:bg-[#1E293B] text-[#2563EB] dark:text-[#60A5FA] shadow-[inset_3px_0_0_0_var(--cadence-accent)]'
                    : 'text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#E4E7EF] dark:border-[#262B38] space-y-3">
          {user ? (
            <div className="text-xs text-[#4B5563] dark:text-[#94A3B8] truncate" title={user.email ?? ''}>
              Connected: <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">{user.email}</span>
            </div>
          ) : (
            <GoogleSignInButton
              onClick={() => void signInWithGoogle()}
              disabled={isSigningIn}
              label="Connect Google"
            />
          )}
          <div className="flex items-center gap-1">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
              aria-label="Refresh app"
              title="Refresh"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={cycleTheme}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
              aria-label="Toggle light and dark theme"
              title="Toggle theme"
            >
              {profile.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </aside>

      {/* MAIN WORKSPACE COLUMN */}
      <div className="flex-1 min-w-0 flex flex-col">
        <OfflineIndicator isOnline={isOnline} />

        {/* MOBILE COMPACT TOP BAR */}
        <header className="md:hidden sticky top-0 z-30 pt-safe bg-white/95 dark:bg-[#161922]/95 backdrop-blur border-b border-[#E4E7EF] dark:border-[#262B38] px-4 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CadenceMascot size={30} className={mascotReaction ?? undefined} />
            <span className="font-display font-bold text-base tracking-tight">Cadence</span>
          </div>
          <div className="flex items-center gap-1.5">
            {flags.customizationPackEnabled && (
              <button
                type="button"
                data-testid="mobile-search-btn"
                onClick={() => setSearchOpen(true)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8]"
                aria-label="Open local search and quick add"
              >
                <Search className="w-4 h-4" />
              </button>
            )}
            {!user && (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void signInWithGoogle()}
                className="min-h-[44px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium"
              >
                Connect Google
              </button>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8]"
              aria-label="Refresh app"
              title="Refresh"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={cycleTheme}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8]"
              aria-label="Toggle light and dark mode"
            >
              {profile.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* 8:00 PM HOMEWORK & GYM HABIT NUDGE BANNER */}
        {eveningNudge && (
          <div
            role="status"
            className="no-print mx-4 sm:mx-6 lg:mx-8 mt-4 rounded-2xl bg-[#EFF6FF] dark:bg-[#172554]/60 border border-[#2563EB]/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Bell className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
              <span className="text-xs font-medium text-[#111827] dark:text-[#F1F5F9]">
                {eveningNudge.message}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {eveningNudge.missingHabits.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => {
                    void toggleHabitCompletion(h.id, eveningNudge.dateLocal);
                    showToast(`Checked off ${h.title} for today.`);
                  }}
                  className="min-h-[36px] px-3 rounded-lg bg-[#2563EB] text-white text-xs font-medium hover:bg-[#1D4ED8] inline-flex items-center gap-1"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Done: {h.title}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={handleDismissEveningNudge}
                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#4B5563] dark:text-[#94A3B8] hover:bg-white/60 dark:hover:bg-[#1E293B]"
                aria-label="Dismiss evening habit nudge"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* ACTIVE REST / FOCUS TIMER STRIP */}
        {(activeRestTimer || activeFocusTimer) && (
          <div className="no-print mx-4 sm:mx-6 lg:mx-8 mt-3 flex flex-wrap gap-2">
            {activeRestTimer && (
              <div
                role="timer"
                className="flex-1 min-w-[220px] rounded-xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-3.5 py-2 flex items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Timer className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
                  <span className="font-medium truncate">{activeRestTimer.label || 'Rest Timer'}</span>
                  <span className="font-mono font-semibold tabular-nums text-[#2563EB] dark:text-[#60A5FA]">
                    {formatCountdownSeconds((Date.parse(activeRestTimer.endsAtUtc) - nowTickMs) / 1000)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={clearRestTimer}
                  className="min-h-[32px] px-2.5 rounded-lg text-[11px] font-medium text-[#6B7280] hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E]"
                >
                  Stop
                </button>
              </div>
            )}
            {activeFocusTimer && (
              <div
                role="timer"
                className="flex-1 min-w-[220px] rounded-xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-3.5 py-2 flex items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Timer className="w-4 h-4 text-[#15803D] dark:text-[#4ADE80] shrink-0" />
                  <span className="font-medium truncate">{activeFocusTimer.label || 'Focus Session'}</span>
                  <span className="font-mono font-semibold tabular-nums text-[#15803D] dark:text-[#4ADE80]">
                    {formatCountdownSeconds((Date.parse(activeFocusTimer.endsAtUtc) - nowTickMs) / 1000)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={clearFocusTimer}
                  className="min-h-[32px] px-2.5 rounded-lg text-[11px] font-medium text-[#6B7280] hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E]"
                >
                  Stop
                </button>
              </div>
            )}
          </div>
        )}

        {/* PRIMARY SCROLLABLE CONTENT */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-5 pb-28 md:pb-10">
          <div key={activeTab} className="cadence-view-enter">
          {activeTab === 'today' && (
            <TodayView
              onOpenVoiceCapture={(cid) => handleOpenVoiceCapture(cid, null)}
              onNavigateTab={handleNavigateTab}
              onOpenSetupWizard={() => setWizardOpen(true)}
            />
          )}
          <Suspense fallback={<ViewFallback />}>
            {activeTab === 'timetable' && (
              <TimetableView
                initialSubtab={subtabHint}
                onOpenVoiceCapture={(cid) => handleOpenVoiceCapture(cid, null)}
              />
            )}
            {activeTab === 'tasks' && (
              <TasksView
                onOpenVoiceCapture={handleOpenVoiceCapture}
                queueRefreshTrigger={queueRefreshTrigger}
              />
            )}
            {activeTab === 'gym_mess' && <GymMessView initialSubtab={subtabHint} />}
            {activeTab === 'life' && (
              <LifeView
                initialSubtab={subtabHint}
                onOpenSetupWizard={() => setWizardOpen(true)}
              />
            )}
          </Suspense>
          </div>
        </main>
      </div>

      {/* MOBILE THUMB-ZONE VOICE FAB */}
      <button
        type="button"
        onClick={() => handleOpenVoiceCapture(null, null)}
        className="no-print md:hidden fixed right-4 bottom-20 z-30 w-14 h-14 rounded-full cadence-accent-bg shadow-lg flex items-center justify-center active:scale-95 transition-transform"
        aria-label="Dictate homework with Voice-to-Task"
      >
        <Mic className="w-6 h-6" />
      </button>

      {/* MOBILE FIXED 5-TAB BOTTOM BAR */}
      <nav
        aria-label="Mobile hub navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-[#161922]/95 backdrop-blur border-t border-[#E4E7EF] dark:border-[#262B38] pb-safe"
      >
        <div className="grid grid-cols-5">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleNavigateTab(id)}
                aria-current={active ? 'page' : undefined}
                className={`relative min-h-[54px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? 'text-[#2563EB] dark:text-[#60A5FA]'
                    : 'text-[#6B7280] dark:text-[#94A3B8]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span>{label}</span>
                <span
                  aria-hidden="true"
                  className={`absolute bottom-1 left-1/2 -translate-x-1/2 h-1 rounded-full transition-all duration-300 ${
                    active ? 'w-6 cadence-accent-bg' : 'w-0 opacity-0'
                  }`}
                />
              </button>
            );
          })}
        </div>
      </nav>

      {/* SHARED MODALS & OVERLAYS (Mounted & loaded strictly on demand) */}
      <Suspense fallback={null}>
        {voiceOpen && (
          <VoiceCaptureSheet
            open={voiceOpen}
            onClose={() => {
              setVoiceOpen(false);
              setVoiceLaunchedFromShortcut(false);
              setPendingVoiceToProcess(null);
              setSharedInitialText(null);
            }}
            preselectedCourseId={voiceCourseId}
            pendingRecordToProcess={pendingVoiceToProcess}
            initialTypedText={sharedInitialText}
            launchedFromShortcut={voiceLaunchedFromShortcut}
            activeScreen={activeTab}
            onPendingQueueChanged={() => setQueueRefreshTrigger((n) => n + 1)}
          />
        )}

        {calendarConfirm && <CalendarConfirmModal />}

        {wizardOpen && (
          <SetupWizardModal open={wizardOpen} onClose={() => setWizardOpen(false)} />
        )}

        {searchOpen && flags.customizationPackEnabled && (
          <GlobalSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
        )}
      </Suspense>

      <SWUpdateToast />
      <PullToRefresh />

      {/* Global Toast Notification (with inline Undo when backed by ActionUndoStack) */}
      {toastMessage && (
        <div
          role="status"
          data-testid="global-toast"
          className="no-print fixed top-4 right-4 z-50 max-w-sm rounded-xl bg-[#111827] dark:bg-[#F1F5F9] text-white dark:text-[#111827] px-4 py-3 shadow-lg text-xs font-medium flex items-center gap-3"
        >
          <span className="flex-1">{toastMessage}</span>
          {toastUndoEntryId && (
            <button
              type="button"
              data-testid="toast-undo-btn"
              onClick={async () => {
                const res = await undoActionById(toastUndoEntryId);
                dismissToast();
                if (res.ok) {
                  showToast(`Undid: ${res.summary}`);
                } else {
                  showToast(res.error);
                }
              }}
              className="min-h-[32px] px-2.5 rounded-lg bg-white/15 dark:bg-black/10 hover:bg-white/25 dark:hover:bg-black/20 font-semibold inline-flex items-center gap-1 shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Undo</span>
            </button>
          )}
          <button
            type="button"
            onClick={dismissToast}
            className="min-h-[28px] min-w-[28px] inline-flex items-center justify-center rounded-md opacity-70 hover:opacity-100 shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
