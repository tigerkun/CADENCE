import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  BookOpen,
  Calendar,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Droplets,
  Dumbbell,
  ExternalLink,
  ListTodo,
  Mail,
  MapPin,
  Mic,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Users,
  Utensils,
  X,
} from 'lucide-react';
import {
  addDaysToLocalDate,
  buildMapsUrl,
  dayOfWeekForLocalDate,
  formatInr,
  formatTimeDisplay,
  formatUtcForDisplay,
  getLocalDateParts,
  localWallClockToUtcIso,
} from '../lib/dates';
import { courseDisplayName } from '../lib/courseLabels';
import { buildCourseMailtoUrl, getCoursesWithOfficeHoursToday } from '../lib/courseContacts';
import {
  buildGmailMessageUrl,
  getDueSoonRecurringDues,
  getTodayMessStatus,
} from '../lib/todayLightHelpers';
import { getFeatureFlags, subscribeFeatureFlags } from '../lib/featureFlags';
import { pickMotivation, pickWakeQuote } from '../lib/motivation';
import {
  FITNESS_DISCLAIMER,
  computeRecoverySummary,
  selectBestExercisesForDay,
} from '../lib/gymEngine';
import { CadenceMascot } from './CadenceMascot';
import { listRemindersDueOnDate } from '../lib/personalReminders';
import { partitionAndRankTasks, PRIORITY_PRESET_META } from '../lib/priority';
import {
  annotateTimelineTemporalStatus,
  buildDailyTimeline,
  computeLiveBanner,
} from '../lib/timeline';
import { formatTimeWithPref } from '../lib/uiPrefs';
import { useCadence } from '../services/store';
import { DEFAULT_GYM_EQUIPMENT, type AttendanceStatus, type TodayCardId } from '../types/cadence';

const StudyPlannerModal = lazy(() => import('./StudyPlannerModal'));

interface TodayViewProps {
  onOpenVoiceCapture: (courseId?: string | null) => void;
  onNavigateTab: (tab: 'today' | 'timetable' | 'tasks' | 'gym_mess' | 'life', subtab?: string) => void;
  onOpenSetupWizard: () => void;
}

export const TodayView: React.FC<TodayViewProps> = ({
  onOpenVoiceCapture,
  onNavigateTab,
  onOpenSetupWizard,
}) => {
  const {
    user,
    hasGoogleToken,
    tokenExpiredNotice,
    isSigningIn,
    profile,
    uiPrefs,
    academicTerm,
    courses,
    attendanceLogs,
    tasks,
    academicEvents,
    dayOrderOverrides,
    messSchedule,
    gymDays,
    workoutLogs,
    payments,
    recurringDues,
    dailyMetrics,
    calendarEvents,
    emailDigest,
    emailReviewQueue,
    mailDocs,
    studyBlocks,
    personalReminders,
    syncStatus,
    signInWithGoogle,
    signInWithGoogleRedirect,
    googleRedirectFallback,
    isStandalonePwa,
    googleAuthError,
    syncGoogleWorkspace,
    syncNow,
    setAttendanceStatus,
    saveTask,
    markTaskOpened,
    saveDailyMetric,
    skipMeal,
    linkCalendarEventToCourse,
    startWorkout,
    saveStudyBlock,
    deleteStudyBlock,
    completePersonalReminder,
    snoozePersonalReminder,
    clearSampleData,
    showToast,
  } = useCadence();

  const [now, setNow] = useState(() => new Date());
  const [dayOffset, setDayOffset] = useState<0 | 1>(0);
  const [staleOpen, setStaleOpen] = useState(false);
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [flags, setFlags] = useState(() => getFeatureFlags());

  useEffect(() => subscribeFeatureFlags(() => setFlags(getFeatureFlags())), []);

  // Record time-to-useful-content once Today renders cached classes & tasks (used for automated perf checks; no UI telemetry)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof performance === 'undefined') return;
    const win = window as Window & { __cadenceTodayUsefulMs?: number };
    if (win.__cadenceTodayUsefulMs !== undefined) return;
    const raf = window.requestAnimationFrame(() => {
      try {
        performance.mark('cadence:today-useful-content');
        win.__cadenceTodayUsefulMs = Math.round(performance.now() * 10) / 10;
      } catch {
        // Ignore restricted performance API environments
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  // Refresh clock every 30s so countdowns and Leave-Now stay live
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const todayParts = useMemo(() => getLocalDateParts(now, profile.timeZone), [now, profile.timeZone]);
  const selectedDateLocal = useMemo(
    () => (dayOffset === 0 ? todayParts.dateLocal : addDaysToLocalDate(todayParts.dateLocal, 1)),
    [dayOffset, todayParts.dateLocal]
  );

  const { activeRanked, staleOverdue } = useMemo(
    () => partitionAndRankTasks(tasks, now, uiPrefs.priorityPreset),
    [tasks, now, uiPrefs.priorityPreset]
  );

  // Context-aware motivational line — reacts to the nearest exam & task load.
  const motivation = useMemo(() => {
    const tz = profile.timeZone || 'Asia/Kolkata';
    const todayLocal = getLocalDateParts(now, tz).dateLocal;
    const nextExamEv = academicEvents
      .filter((e) => e.type === 'exam' && !e.isSample && e.endDate >= todayLocal)
      .sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
    const nextExam = nextExamEv
      ? {
          title: nextExamEv.title,
          daysUntil: Math.max(
            0,
            Math.round((Date.parse(nextExamEv.startDate) - Date.parse(todayLocal)) / 86_400_000)
          ),
          isToday: nextExamEv.startDate <= todayLocal,
        }
      : null;
    const pending = tasks.filter((t) => !t.completed && !t.archived);
    const overdueTasks = pending.filter((t) => t.dueAtUtc && Date.parse(t.dueAtUtc) < now.getTime()).length;
    const daySeed = Math.floor(Date.parse(todayLocal) / 86_400_000);
    return pickMotivation(
      { nextExam, overdueTasks, pendingTasks: pending.length, completedTasksToday: 0 },
      daySeed
    );
  }, [academicEvents, tasks, now, profile.timeZone]);
  const priorityPresetMeta = PRIORITY_PRESET_META[uiPrefs.priorityPreset];
  const isCardVisible = (cardId: TodayCardId) => !uiPrefs.hiddenTodayCards.includes(cardId);
  const cardOrderStyle = (cardId: TodayCardId): React.CSSProperties => {
    const idx = uiPrefs.todayCardOrder.indexOf(cardId);
    return { order: idx >= 0 ? idx : 50 };
  };
  const topTask = activeRanked[0]?.task;

  const timelineData = useMemo(
    () =>
      buildDailyTimeline({
        dateLocal: selectedDateLocal,
        timeZone: profile.timeZone,
        courses,
        term: academicTerm,
        attendanceLogs,
        messSchedule,
        gymDays,
        calendarEvents,
        academicEvents,
        dayOrderOverrides,
        topTask,
        walkTimeMinutes: profile.walkTimeMinutes,
      }),
    [
      academicEvents,
      academicTerm,
      attendanceLogs,
      calendarEvents,
      courses,
      dayOrderOverrides,
      gymDays,
      messSchedule,
      profile.timeZone,
      profile.walkTimeMinutes,
      selectedDateLocal,
      topTask,
    ]
  );

  const liveBanner = useMemo(() => {
    if (dayOffset !== 0) {
      return {
        mode: 'evening_preview' as const,
        headline: `Previewing Tomorrow · ${selectedDateLocal}`,
        detail: `${timelineData.items.filter((i) => i.kind === 'class').length} classes and ${timelineData.items.filter((i) => i.kind === 'mess').length} mess windows scheduled.`,
      };
    }
    return computeLiveBanner(timelineData.items, now, profile.timeZone, profile.walkTimeMinutes);
  }, [dayOffset, now, profile.timeZone, profile.walkTimeMinutes, selectedDateLocal, timelineData.items]);

  const upcomingExams = useMemo(() => {
    const nowMs = now.getTime();
    return academicEvents
      .filter((e) => e.type === 'exam')
      .map((e) => {
        const startUtc = localWallClockToUtcIso(e.startDate, e.startTimeLocal || '09:30', profile.timeZone);
        const startMs = Date.parse(startUtc);
        // Exam end: same-day endTimeLocal if present, else start + 90min default.
        const endLocal = e.endTimeLocal || (() => {
          const [h, m] = (e.startTimeLocal || '09:30').split(':').map(Number);
          const total = (h || 0) * 60 + (m || 0) + 90;
          return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
        })();
        const endDate = e.endDate && e.endDate !== e.startDate ? e.endDate : e.startDate;
        const endMs = Date.parse(localWallClockToUtcIso(endDate, endLocal, profile.timeZone));
        return { event: e, startUtc, startMs, endMs };
      })
      .filter((x) => !Number.isNaN(x.startMs) && x.endMs >= nowMs)
      .sort((a, b) => a.startMs - b.startMs);
  }, [academicEvents, now, profile.timeZone]);

  // One-per-day wake-up quote from Cady — dismissed state persists per date.
  const wakeQuote = useMemo(() => {
    const daySeed = Math.floor(Date.parse(todayParts.dateLocal) / 86_400_000);
    return pickWakeQuote(daySeed);
  }, [todayParts.dateLocal]);
  const [wakeDismissedDate, setWakeDismissedDate] = useState<string | null>(() => {
    try {
      return localStorage.getItem('cadence_wake_dismissed_v1');
    } catch {
      return null;
    }
  });
  const showWakeBanner = wakeDismissedDate !== todayParts.dateLocal;
  const dismissWakeBanner = () => {
    setWakeDismissedDate(todayParts.dateLocal);
    try {
      localStorage.setItem('cadence_wake_dismissed_v1', todayParts.dateLocal);
    } catch {
      // storage unavailable — banner just reappears next visit
    }
  };

  // "Right now" priority board — exam countdown, tasks needing attention,
  // and today's remaining shape, all visible without scrolling.
  const nowBoard = useMemo(() => {
    const tz = profile.timeZone;
    const parts = getLocalDateParts(now, tz);
    const nowMin = parts.hour * 60 + parts.minute;
    // When previewing another day, clock-time comparisons are meaningless —
    // count that day's classes without "left / next / happening now" semantics.
    const isViewingToday = selectedDateLocal === todayParts.dateLocal;
    const classItems = timelineData.items.filter((i) => i.kind === 'class');
    const inProgress = isViewingToday
      ? classItems.find((i) => i.startMin <= nowMin && i.endMin > nowMin) ?? null
      : null;
    const upcoming = isViewingToday ? classItems.filter((i) => i.startMin > nowMin) : [];
    const nextClass = inProgress ?? upcoming[0] ?? null;
    const classesLeft = isViewingToday
      ? classItems.filter((i) => i.endMin > nowMin).length
      : classItems.length;
    const overdue = activeRanked.filter(
      ({ task }) => task.dueAtUtc && Date.parse(task.dueAtUtc) < now.getTime()
    );
    const attention = [
      ...overdue,
      ...activeRanked.filter(
        ({ task }) => !(task.dueAtUtc && Date.parse(task.dueAtUtc) < now.getTime())
      ),
    ].slice(0, 3);
    const nextExam = upcomingExams[0] ?? null;
    const nextClassCourse = nextClass?.courseId
      ? courses.find((c) => c.id === nextClass.courseId) ?? null
      : null;
    const inProgressCourse = inProgress?.courseId
      ? courses.find((c) => c.id === inProgress.courseId) ?? null
      : null;
    const classBit = inProgress
      ? `${courseDisplayName(inProgressCourse) || inProgress.title} happening now`
      : nextClass
        ? `next ${courseDisplayName(nextClassCourse) || nextClass.title} at ${nextClass.startLocal}`
        : '';
    const shapeLabel = isViewingToday
      ? classesLeft > 0
        ? `${classesLeft} class${classesLeft === 1 ? '' : 'es'} left${classBit ? ` · ${classBit}` : ''}`
        : 'No more classes today'
      : classItems.length > 0
        ? `${classItems.length} class${classItems.length === 1 ? '' : 'es'} on ${selectedDateLocal}`
        : `No classes on ${selectedDateLocal}`;
    return {
      nextClass,
      nextClassCourse,
      classesLeft,
      inProgressClass: inProgress,
      todayShapeLabel: shapeLabel,
      attention,
      overdueCount: overdue.length,
      pendingCount: activeRanked.length,
      nextExam,
    };
  }, [timelineData.items, now, profile.timeZone, activeRanked, upcomingExams, courses, selectedDateLocal, todayParts.dateLocal]);

  const examCountdownLabel = (startMs: number): string => {
    const diffH = Math.round((startMs - now.getTime()) / 3_600_000);
    if (diffH <= 0) return 'NOW';
    if (diffH < 24) return `in ${diffH}h`;
    const diffD = Math.ceil(diffH / 24);
    return diffD === 1 ? 'tomorrow' : `in ${diffD}d`;
  };

  const taskDueLabel = (dueAtUtc: string): string => {
    const dueMs = Date.parse(dueAtUtc);
    if (Number.isNaN(dueMs)) return '';
    const parts = getLocalDateParts(new Date(dueMs), profile.timeZone);
    const todayStr = todayParts.dateLocal;
    const timeStr = parts.timeLocal
      ? formatTimeWithPref(parts.timeLocal, uiPrefs.timeFormat)
      : '';
    if (parts.dateLocal === todayStr) return `today ${timeStr}`.trim();
    if (parts.dateLocal === addDaysToLocalDate(todayStr, 1)) return `tomorrow ${timeStr}`.trim();
    return `${parts.dateLocal.slice(5)} ${timeStr}`.trim();
  };

  const todayMetric = useMemo(
    () => dailyMetrics.find((m) => m.dateLocal === todayParts.dateLocal),
    [dailyMetrics, todayParts.dateLocal]
  );

  const recoverySummary = useMemo(
    () => computeRecoverySummary(dailyMetrics, todayParts.dateLocal),
    [dailyMetrics, todayParts.dateLocal]
  );

  const todayWorkoutSelection = useMemo(() => {
    const todayGym = gymDays.find((g) => g.dayOfWeek === todayParts.weekday);
    return selectBestExercisesForDay({
      gymDay: todayGym,
      dateLocal: todayParts.dateLocal,
      availableEquipment: profile.gymEquipment ?? DEFAULT_GYM_EQUIPMENT,
      workoutLogs,
      dailyMetrics,
      recoverySuggestionsEnabled: profile.recoverySuggestionsEnabled ?? true,
      defaultRestSeconds: profile.defaultRestSeconds ?? 90,
    });
  }, [
    dailyMetrics,
    gymDays,
    profile.defaultRestSeconds,
    profile.gymEquipment,
    profile.recoverySuggestionsEnabled,
    todayParts.dateLocal,
    todayParts.weekday,
    workoutLogs,
  ]);

  const todaySpend = useMemo(() => {
    return payments
      .filter((p) => getLocalDateParts(new Date(p.timestampUtc), profile.timeZone).dateLocal === todayParts.dateLocal)
      .reduce((acc, p) => acc + p.amount, 0);
  }, [payments, profile.timeZone, todayParts.dateLocal]);

  const dueSoonRecurring = useMemo(
    () => getDueSoonRecurringDues(recurringDues, todayParts.dateLocal, 7),
    [recurringDues, todayParts.dateLocal]
  );

  const todayMessStatus = useMemo(
    () =>
      getTodayMessStatus({
        messSchedule,
        dateLocal: selectedDateLocal,
        now,
        timeZone: profile.timeZone,
        dietaryFilter: profile.messDietaryFilter ?? 'all',
        favoriteDishes: profile.messFavoriteDishes ?? [],
      }),
    [
      messSchedule,
      now,
      profile.messDietaryFilter,
      profile.messFavoriteDishes,
      profile.timeZone,
      selectedDateLocal,
    ]
  );

  const pendingEmailItems = useMemo(
    () => emailReviewQueue.filter((e) => e.status === 'pending'),
    [emailReviewQueue]
  );
  const pendingEmailCount = pendingEmailItems.length;
  const newEmailCount = useMemo(
    () => pendingEmailItems.filter((e) => !e.opened).length + emailDigest.filter((e) => !e.opened).length,
    [emailDigest, pendingEmailItems]
  );

  const hasSampleData = useMemo(
    () => courses.some((c) => c.isSample) || tasks.some((t) => t.isSample),
    [courses, tasks]
  );

  const selectedStudyBlocks = useMemo(
    () =>
      studyBlocks
        .filter((b) => b.dateLocal === selectedDateLocal)
        .sort((a, b) => a.startLocal.localeCompare(b.startLocal)),
    [studyBlocks, selectedDateLocal]
  );

  const dueRemindersToday = useMemo(
    () => listRemindersDueOnDate(personalReminders, selectedDateLocal),
    [personalReminders, selectedDateLocal]
  );

  const officeHoursToday = useMemo(
    () => getCoursesWithOfficeHoursToday(courses, dayOfWeekForLocalDate(selectedDateLocal)),
    [courses, selectedDateLocal]
  );

  const handleQuickWater = async () => {
    const next = Math.round(((todayMetric?.waterLiters ?? 0) + 0.25) * 100) / 100;
    await saveDailyMetric({ dateLocal: todayParts.dateLocal, waterLiters: next, source: 'manual' });
    showToast(`Water logged: ${next.toFixed(2)} L today.`);
  };

  const handleQuickProtein = async (grams: number) => {
    const next = (todayMetric?.proteinGrams ?? 0) + grams;
    await saveDailyMetric({ dateLocal: todayParts.dateLocal, proteinGrams: next, source: 'manual' });
    showToast(`Protein logged: ${next}g today.`);
  };

  const handleMarkAttendance = async (
    courseId: string,
    blockId: string,
    currentStatus: AttendanceStatus | undefined,
    target: AttendanceStatus
  ) => {
    if (currentStatus === target) {
      await setAttendanceStatus(courseId, blockId, selectedDateLocal, null);
      showToast('Attendance mark undone.');
    } else {
      await setAttendanceStatus(courseId, blockId, selectedDateLocal, target);
      showToast(`Marked ${target}.`);
    }
  };

  const formatSyncState = (label: string, st: (typeof syncStatus)['calendar']) => {
    if (st.state === 'syncing') return `${label}: syncing…`;
    if (st.authState === 'api_not_enabled') {
      return `${label}: API not enabled (${st.apiName || 'Google API'})`;
    }
    if (st.authState === 'missing_scope') {
      return `${label}: missing scope (${st.missingScope || 'read-only'})`;
    }
    if (st.authState === 'blocked') return `${label}: blocked`;
    if (st.authState === 'expired' || (st.state === 'error' && st.authState !== 'cached')) {
      return `${label}: expired (Refresh Google)`;
    }
    if (st.authState === 'cached') return `${label}: cached`;
    if (st.state === 'ok' && st.lastSyncedAtUtc) {
      const mins = Math.max(0, Math.round((now.getTime() - Date.parse(st.lastSyncedAtUtc)) / 60000));
      return `${label}: connected · ${mins === 0 ? 'just now' : `${mins}m ago`}`;
    }
    if (st.state === 'error') return `${label}: error`;
    if (user && !hasGoogleToken) return `${label}: cached`;
    return `${label}: not connected`;
  };

  const excludedClassesCount =
    profile.excludedClassroomCourseIds?.length ?? profile.hiddenClassroomCourseIds?.length ?? 0;

  const isAnySyncing =
    syncStatus.calendar.state === 'syncing' ||
    syncStatus.classroom.state === 'syncing' ||
    syncStatus.gmail.state === 'syncing';

  const dateHeadline = useMemo(() => {
    const tz = profile.timeZone;
    const todayLocal = getLocalDateParts(now, tz).dateLocal;
    const targetLocal = dayOffset === 0 ? todayLocal : addDaysToLocalDate(todayLocal, dayOffset);
    const dt = new Date(`${targetLocal}T12:00:00`);
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: tz,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(dt);
  }, [dayOffset, now, profile.timeZone]);

  return (
    <div className="cadence-stagger space-y-5">
      {/* Reconnect Google Banner when in-memory OAuth token expired (B4, P4) */}
      {tokenExpiredNotice && (
        <div className="rounded-xl bg-[#FEF3C7] dark:bg-[#451A03] border border-[#F59E0B]/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm text-[#B45309] dark:text-[#FBBF24]">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>You're still signed in — only the Google sync token expired. Reconnect once to resume Calendar, Classroom &amp; Gmail sync.</span>
          </div>
          <button
            type="button"
            disabled={isSigningIn}
            onClick={() => void signInWithGoogle()}
            className="min-h-[40px] px-4 rounded-xl bg-[#B45309] text-white text-xs font-semibold hover:bg-[#92400E]"
          >
            {isSigningIn ? 'Reconnecting…' : 'Reconnect Google'}
          </button>
        </div>
      )}

      {/* Sample data or empty-schedule setup strip (always keeps Setup Wizard reachable) */}
      {hasSampleData ? (
        <div className="rounded-xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#4B5563] dark:text-[#94A3B8]">
          <span>
            Showing sample college week (tagged <span className="font-mono">Sample</span> · never written to Google Calendar).
          </span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onOpenSetupWizard}
              className="font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
            >
              Run Setup Wizard
            </button>
            <button
              type="button"
              onClick={() => void clearSampleData()}
              className="font-medium text-[#B91C1C] dark:text-[#F87171] hover:underline"
            >
              Clear Sample Data
            </button>
          </div>
        </div>
      ) : (
        courses.length === 0 && (
          <div className="rounded-xl bg-[#EFF6FF] dark:bg-[#172554]/40 border border-[#2563EB]/30 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#1E3A8A] dark:text-[#BFDBFE]">
            <span className="inline-flex items-center gap-2.5">
              <CadenceMascot size={26} />
              <span>
                Sample data cleared — import your timetable, academic calendar &amp; mess menu to finish setting up.
              </span>
            </span>
            <button
              type="button"
              onClick={onOpenSetupWizard}
              className="min-h-[34px] px-3 rounded-lg bg-[#2563EB] text-white font-medium hover:bg-[#1D4ED8]"
            >
              Run Setup Wizard
            </button>
          </div>
        )
      )}

      {/* Daily wake-up quote — Cady says something unhinged once a day */}
      {showWakeBanner && (
        <div className="cadence-wake-banner flex items-center gap-3 rounded-2xl border border-[#DDD6FE] dark:border-[#4C1D95]/50 bg-gradient-to-r from-[#F5F3FF] via-[#EFF6FF] to-[#ECFEFF] dark:from-[#1E1B4B]/50 dark:via-[#0F172A] dark:to-[#083344]/40 px-4 py-3">
          <CadenceMascot size={44} className="cadence-mascot-wave shrink-0" />
          <p className="flex-1 text-sm font-medium text-[#4C1D95] dark:text-[#C4B5FD] min-w-0">
            “{wakeQuote}”
          </p>
          <button
            type="button"
            onClick={dismissWakeBanner}
            aria-label="Dismiss quote"
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#7C3AED] dark:text-[#A78BFA] hover:bg-white/60 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Top Live Countdown / Leave-Now Hero Strip */}
      <section className="cadence-hero-card rounded-2xl border p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <CadenceMascot size={52} className="mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="text-xs font-medium text-[#6B7280] dark:text-[#94A3B8]">
                {dateHeadline} · {profile.timeZone}
              </div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#111827] dark:text-[#F1F5F9]">
                {liveBanner.headline}
              </h1>
              <p className="text-sm text-[#4B5563] dark:text-[#94A3B8]">{liveBanner.detail}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {'mapsQuery' in liveBanner && liveBanner.mapsQuery && (
              <a
                data-testid="open-in-maps-link"
                href={buildMapsUrl(liveBanner.mapsQuery, { campusPrefix: profile.campusMapsPrefix })}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1.5"
              >
                <MapPin className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                <span>Open in Maps</span>
              </a>
            )}
            <button
              type="button"
              onClick={onOpenSetupWizard}
              className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1.5"
            >
              <span>Setup Wizard</span>
            </button>
            {flags.planMyDayEnabled && (
              <button
                type="button"
                data-testid="open-plan-my-day-btn"
                onClick={() => setPlannerOpen(true)}
                className="min-h-[44px] px-3.5 rounded-xl border border-[#2563EB]/40 bg-[#EFF6FF] dark:bg-[#172554]/50 text-[#1D4ED8] dark:text-[#93C5FD] text-xs font-semibold hover:opacity-90 inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-4 h-4" />
                <span>Plan my day</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                onOpenVoiceCapture('courseId' in liveBanner ? liveBanner.courseId ?? null : null)
              }
              className="min-h-[44px] px-4 rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8] inline-flex items-center gap-2"
            >
              <Mic className="w-4 h-4" />
              <span>Dictate HW</span>
            </button>
          </div>
        </div>

        {/* Bottom metadata bar: Today/Tomorrow switch + Per-source sync status (P4) */}
        <div className="pt-3 border-t border-[#E4E7EF] dark:border-[#262B38] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#ECEFF5] dark:bg-[#0D0F14]">
            <button
              type="button"
              onClick={() => setDayOffset(0)}
              className={`min-h-[36px] px-3 rounded-md font-medium transition-colors ${
                dayOffset === 0
                  ? 'bg-white dark:bg-[#1E222E] text-[#111827] dark:text-[#F1F5F9]'
                  : 'text-[#4B5563] dark:text-[#94A3B8]'
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setDayOffset(1)}
              className={`min-h-[36px] px-3 rounded-md font-medium transition-colors ${
                dayOffset === 1
                  ? 'bg-white dark:bg-[#1E222E] text-[#111827] dark:text-[#F1F5F9]'
                  : 'text-[#4B5563] dark:text-[#94A3B8]'
              }`}
            >
              Tomorrow
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[#6B7280] dark:text-[#94A3B8]">
            <span>{formatSyncState('Calendar', syncStatus.calendar)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatSyncState('Classroom', syncStatus.classroom)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatSyncState('Gmail', syncStatus.gmail)}</span>
            {excludedClassesCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  data-testid="today-excluded-classes-pill"
                  onClick={() => onNavigateTab('tasks')}
                  className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  {excludedClassesCount} {excludedClassesCount === 1 ? 'class' : 'classes'} excluded
                </button>
              </>
            )}
            {hasGoogleToken ? (
              <button
                type="button"
                data-testid="today-sync-now-btn"
                disabled={isAnySyncing}
                onClick={() => void syncNow()}
                className="ml-1 min-h-[36px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1 font-medium"
                title="Bypass 15-min cache and sync Calendar, Classroom & Gmail now"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isAnySyncing ? 'animate-spin' : ''}`} />
                <span>Sync now</span>
              </button>
            ) : user ? (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void signInWithGoogle()}
                className="ml-1 font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
              >
                Refresh Google
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void signInWithGoogle()}
                  className="ml-1 font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  Connect Google
                </button>
                {(googleRedirectFallback || isStandalonePwa) && (
                  <button
                    type="button"
                    disabled={isSigningIn}
                    onClick={() => void signInWithGoogleRedirect()}
                    className="ml-2 font-medium text-[#B45309] dark:text-[#FBBF24] hover:underline"
                    data-testid="today-redirect-signin-link"
                  >
                    Try redirect sign-in
                  </button>
                )}
              </>
            )}
          </div>
          {googleAuthError && !user && (
            <p className="mt-1.5 text-[11px] text-[#B91C1C] dark:text-[#FCA5A5]" data-testid="today-google-auth-error">
              {googleAuthError}
            </p>
          )}
        </div>
      </section>

      {/* Motivational line — adapts to exams & task load */}
      <div className="flex items-center gap-2.5 rounded-2xl border border-[#E4E7EF] dark:border-[#262B38] bg-white/80 dark:bg-[#161922]/80 px-4 py-2.5">
        <Sparkles className="w-4 h-4 text-[#7C3AED] dark:text-[#A78BFA] shrink-0" />
        <p className="text-sm text-[#4B5563] dark:text-[#CBD5E1]">{motivation.text}</p>
      </div>

      {/* Right Now — priority at a glance: next exam, tasks needing attention, today's shape */}
      <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden">
        <button
          type="button"
          onClick={() => onNavigateTab('timetable')}
          className="w-full flex items-center gap-3 px-5 py-3.5 text-left hover:bg-[#F6F7FA] dark:hover:bg-[#1A1F2B] transition-colors border-b border-[#E4E7EF] dark:border-[#262B38]"
        >
          <span className="w-8 h-8 rounded-xl bg-[#FEF3C7] dark:bg-[#78350F]/40 text-[#B45309] dark:text-[#FBBF24] inline-flex items-center justify-center shrink-0">
            <CalendarClock className="w-4 h-4" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-[#6B7280] dark:text-[#94A3B8]">
              Next exam
            </span>
            <span className="block text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] truncate">
              {nowBoard.nextExam ? nowBoard.nextExam.event.title : 'No exams scheduled'}
            </span>
          </span>
          {nowBoard.nextExam && (
            <span
              className={`text-xs font-bold px-2.5 py-1 rounded-full shrink-0 ${
                nowBoard.nextExam.startMs - now.getTime() < 24 * 3_600_000
                  ? 'bg-[#FEE2E2] text-[#B91C1C] dark:bg-[#7F1D1D]/50 dark:text-[#FCA5A5]'
                  : 'bg-[#EFF6FF] text-[#1D4ED8] dark:bg-[#172554]/60 dark:text-[#93C5FD]'
              }`}
            >
              {examCountdownLabel(nowBoard.nextExam.startMs)}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('tasks')}
          className="w-full flex items-start gap-3 px-5 py-3.5 text-left hover:bg-[#F6F7FA] dark:hover:bg-[#1A1F2B] transition-colors border-b border-[#E4E7EF] dark:border-[#262B38]"
        >
          <span className="w-8 h-8 rounded-xl bg-[#FEE2E2] dark:bg-[#7F1D1D]/40 text-[#B91C1C] dark:text-[#FCA5A5] inline-flex items-center justify-center shrink-0 mt-0.5">
            <ListTodo className="w-4 h-4" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-[#6B7280] dark:text-[#94A3B8]">
              Needs attention
            </span>
            {nowBoard.attention.length === 0 ? (
              <span className="block text-sm font-medium text-[#15803D] dark:text-[#4ADE80]">
                All clear — nothing overdue, nothing breathing down your neck.
              </span>
            ) : (
              <span className="block space-y-0.5">
                {nowBoard.attention.map(({ task }) => {
                  const overdue = task.dueAtUtc && Date.parse(task.dueAtUtc) < now.getTime();
                  return (
                    <span
                      key={task.id}
                      className="flex items-baseline gap-2 text-sm text-[#111827] dark:text-[#F1F5F9]"
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 self-center ${
                          overdue ? 'bg-[#DC2626]' : 'bg-[#F59E0B]'
                        }`}
                      />
                      <span className="truncate font-medium">{task.subjectLabel || task.title}</span>
                      {task.dueAtUtc && (
                        <span
                          className={`text-[11px] shrink-0 ${
                            overdue
                              ? 'text-[#DC2626] font-semibold'
                              : 'text-[#6B7280] dark:text-[#94A3B8]'
                          }`}
                        >
                          {overdue ? 'overdue · ' : ''}
                          {taskDueLabel(task.dueAtUtc)}
                        </span>
                      )}
                    </span>
                  );
                })}
                {nowBoard.pendingCount > nowBoard.attention.length && (
                  <span className="block text-[11px] text-[#6B7280] dark:text-[#94A3B8] pl-3.5">
                    +{nowBoard.pendingCount - nowBoard.attention.length} more pending
                  </span>
                )}
              </span>
            )}
          </span>
          {nowBoard.overdueCount > 0 && (
            <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-[#FEE2E2] text-[#B91C1C] dark:bg-[#7F1D1D]/50 dark:text-[#FCA5A5] shrink-0">
              {nowBoard.overdueCount} late
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('timetable')}
          className="w-full flex items-center gap-3 px-5 py-3.5 text-left hover:bg-[#F6F7FA] dark:hover:bg-[#1A1F2B] transition-colors"
        >
          <span className="w-8 h-8 rounded-xl bg-[#DCFCE7] dark:bg-[#14532D]/40 text-[#15803D] dark:text-[#4ADE80] inline-flex items-center justify-center shrink-0">
            <Clock className="w-4 h-4" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-[#6B7280] dark:text-[#94A3B8]">
              {selectedDateLocal === todayParts.dateLocal ? 'Today' : selectedDateLocal}
            </span>
            <span className="block text-sm font-medium text-[#111827] dark:text-[#F1F5F9] truncate">
              {nowBoard.todayShapeLabel}
              {nowBoard.pendingCount > 0 && ` · ${nowBoard.pendingCount} task${nowBoard.pendingCount === 1 ? '' : 's'} pending`}
            </span>
          </span>
        </button>
      </section>

      {/* Main 2-column Daily Overview Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN (7/12): Scrollable Timeline of Classes, Mess Meals, Study Gaps & Gym */}
        <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E4E7EF] dark:border-[#262B38] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#111827] dark:text-[#F1F5F9]">
                {dayOffset === 0 ? 'Today’s Timeline' : 'Tomorrow’s Timeline'}
              </h2>
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                Classes, mess windows (Week {timelineData.messWeekNumber}), study gaps &amp; gym
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('timetable')}
              className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline inline-flex items-center gap-1"
            >
              <span>Full Timetable</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {timelineData.isHoliday && (
            <div className="px-5 py-3 bg-[#EFF6FF] dark:bg-[#172554]/50 border-b border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#1D4ED8] dark:text-[#93C5FD]">
              Academic Holiday: {timelineData.holidayLabel} — regular classes paused and excluded from attendance denominator.
            </div>
          )}

          {!timelineData.isHoliday && timelineData.dayOrderOverride && (
            <div className="px-5 py-2.5 bg-[#FEF3C7] dark:bg-[#451A03]/50 border-b border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#B45309] dark:text-[#FBBF24]">
              Day-Order Swap: {timelineData.dayOrderOverride.label} — following{' '}
              {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
                timelineData.dayOrderOverride.followsDayOfWeek
              ]}
              &rsquo;s timetable.
            </div>
          )}

          {timelineData.isMessOffDate && (
            <div className="px-5 py-2.5 bg-[#FEF3C7] dark:bg-[#451A03]/50 border-b border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#B45309] dark:text-[#FBBF24]">
              Hostel mess marked closed / off-date for {selectedDateLocal}.
            </div>
          )}

          {timelineData.items.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
                Nothing scheduled on this day yet
              </p>
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                Add courses in Timetable, configure your Mess Menu, or connect Google Calendar.
              </p>
            </div>
          ) : (() => {
            const nowMin = todayParts.hour * 60 + todayParts.minute;
            const temporal = annotateTimelineTemporalStatus(
              timelineData.items,
              nowMin,
              dayOffset === 0
            );

            return (
            <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]" data-testid="today-timeline-list">
              {temporal.entries.map(({ item, temporalStatus, showNowNextMarker, markerLabel }) => {
                const isCancelled = item.attendanceStatus === 'cancelled';
                const isPast = temporalStatus === 'past';
                const isNow = temporalStatus === 'now';
                const isNext = temporalStatus === 'next';

                return (
                  <React.Fragment key={item.id}>
                    {showNowNextMarker && (
                      <div
                        data-testid="timeline-now-next-marker"
                        className="px-5 py-1.5 bg-[#EFF6FF] dark:bg-[#172554]/50 border-y border-[#2563EB]/30 flex items-center gap-2 text-xs font-semibold text-[#1D4ED8] dark:text-[#93C5FD]"
                      >
                        <span
                          className="w-2 h-2 rounded-full bg-[#2563EB] dark:bg-[#60A5FA] shrink-0"
                          aria-hidden="true"
                        />
                        <span>Now / Next · {formatTimeDisplay(temporal.nowTimeLocal)}</span>
                        <span className="ml-auto font-mono text-[11px] uppercase tracking-wide">
                          {markerLabel === 'Now' ? 'In Progress' : 'Up Next'}
                        </span>
                      </div>
                    )}
                  <div
                    data-testid={`timeline-item-${item.id}`}
                    data-timeline-status={temporalStatus}
                    className={`px-5 py-4 flex flex-col sm:flex-row sm:items-start gap-3 sm:gap-4 transition-colors ${
                      isCancelled || isPast
                        ? 'bg-[#F6F7FA]/85 dark:bg-[#10131B]/80 text-[#374151] dark:text-[#CBD5E1]'
                        : isNow || isNext
                          ? 'border-l-4 border-l-[#2563EB] bg-[#EFF6FF]/45 dark:bg-[#172554]/25'
                          : ''
                    }`}
                  >
                    {/* Time Rail */}
                    <div className="sm:w-28 shrink-0 flex sm:flex-col items-baseline gap-2 sm:gap-0.5">
                      <span className="font-mono text-sm font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                        {formatTimeDisplay(item.startLocal)}
                      </span>
                      <span className="font-mono text-xs tabular-nums text-[#4B5563] dark:text-[#94A3B8]">
                        {formatTimeDisplay(item.endLocal)}
                      </span>
                    </div>

                    {/* Content */}
                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: item.color }}
                              aria-hidden="true"
                            />
                            <h3
                              className={`text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] truncate ${
                                isCancelled ? 'line-through' : ''
                              }`}
                            >
                              {item.title}
                            </h3>
                            {isNow && (
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#1D4ED8] dark:text-[#93C5FD]">
                                · Now
                              </span>
                            )}
                            {isNext && (
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#1D4ED8] dark:text-[#93C5FD]">
                                · Next
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-[#4B5563] dark:text-[#94A3B8] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {item.kind === 'class' && <span>Class</span>}
                            {item.kind === 'mess' && <span>Mess Window</span>}
                            {item.kind === 'study_gap' && <span>Suggested Study Gap</span>}
                            {item.kind === 'gym' && <span>Gym · Movable</span>}
                            {item.kind === 'calendar' && <span>Google Calendar</span>}

                            {item.location && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{item.location}</span>
                              </>
                            )}
                            {item.subtitle && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate">{item.subtitle}</span>
                              </>
                            )}
                            {item.matchedCalendarEvent && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#15803D] dark:text-[#34D399]">Synced w/ Calendar</span>
                              </>
                            )}
                            {item.isSample && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-[#6B7280] dark:text-[#94A3B8]">Sample</span>
                              </>
                            )}
                          </div>
                        </div>

                        {(item.mapsQuery || item.location) && (
                          <a
                            data-testid="open-in-maps-link"
                            href={buildMapsUrl(item.mapsQuery || item.location || '', {
                              campusPrefix: profile.campusMapsPrefix,
                            })}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1 shrink-0"
                            title="Open in Maps"
                          >
                            <MapPin className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Maps</span>
                          </a>
                        )}
                      </div>

                      {item.conflictHint && (
                        <p className="text-xs text-[#B45309] dark:text-[#FBBF24]">
                          Note: {item.conflictHint}
                        </p>
                      )}

                      {/* Class-specific Actions: Attendance Log/Undo (B6, L5) + Post-Class Voice HW */}
                      {item.kind === 'class' && item.courseId && item.blockId && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              void handleMarkAttendance(item.courseId!, item.blockId!, item.attendanceStatus, 'attended')
                            }
                            className={`min-h-[36px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                              item.attendanceStatus === 'attended'
                                ? 'bg-[#DCFCE7] dark:bg-[#052E16] border-[#15803D]/40 text-[#15803D] dark:text-[#34D399]'
                                : 'border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]'
                            }`}
                          >
                            {item.attendanceStatus === 'attended' ? 'Attended ✓' : 'Attended'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleMarkAttendance(item.courseId!, item.blockId!, item.attendanceStatus, 'missed')
                            }
                            className={`min-h-[36px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                              item.attendanceStatus === 'missed'
                                ? 'bg-[#FEE2E2] dark:bg-[#450A0A] border-[#B91C1C]/40 text-[#B91C1C] dark:text-[#F87171]'
                                : 'border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]'
                            }`}
                          >
                            {item.attendanceStatus === 'missed' ? 'Missed ✓' : 'Missed'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleMarkAttendance(item.courseId!, item.blockId!, item.attendanceStatus, 'cancelled')
                            }
                            className={`min-h-[36px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                              item.attendanceStatus === 'cancelled'
                                ? 'bg-[#FEF3C7] dark:bg-[#451A03] border-[#B45309]/40 text-[#B45309] dark:text-[#FBBF24]'
                                : 'border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]'
                            }`}
                          >
                            {item.attendanceStatus === 'cancelled' ? 'Cancelled (Undo)' : 'Cancel Today'}
                          </button>
                          {item.attendanceStatus && (
                            <button
                              type="button"
                              onClick={() => void setAttendanceStatus(item.courseId!, item.blockId!, selectedDateLocal, null)}
                              className="min-h-[36px] px-2 rounded-lg text-xs text-[#6B7280] dark:text-[#94A3B8] hover:text-[#111827] dark:hover:text-[#F1F5F9] inline-flex items-center gap-1"
                              title="Undo attendance mark"
                            >
                              <RotateCcw className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenVoiceCapture(item.courseId)}
                            className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:bg-[#EFF6FF] dark:hover:bg-[#172554]/40 inline-flex items-center gap-1 ml-auto"
                          >
                            <Mic className="w-3.5 h-3.5" />
                            <span>Dictate HW</span>
                          </button>
                        </div>
                      )}

                      {/* Unmatched Google Calendar event: L4 Link-to-class action */}
                      {item.kind === 'calendar' && item.calendarEvent && courses.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              if (e.target.value) {
                                linkCalendarEventToCourse(item.calendarEvent!.id, e.target.value);
                              }
                            }}
                            className="min-h-[36px] rounded-lg bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-2.5 text-xs text-[#4B5563] dark:text-[#94A3B8] md-compact"
                            aria-label="Link calendar event to course"
                          >
                            <option value="">Link to timetable class…</option>
                            {courses.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.code} · {c.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {/* Mess-specific quick hydration & protein logger */}
                      {item.kind === 'mess' && item.meal && (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
                          <button
                            type="button"
                            onClick={() => void handleQuickWater()}
                            className="min-h-[36px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1 font-medium"
                          >
                            <Droplets className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                            <span>+250ml Water</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleQuickProtein(item.meal!.proteinGrams ?? 18)}
                            className="min-h-[36px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1 font-medium"
                          >
                            <Utensils className="w-3.5 h-3.5 text-[#15803D] dark:text-[#34D399]" />
                            <span>Log +{item.meal.proteinGrams ?? 18}g Protein</span>
                          </button>
                        </div>
                      )}

                      {/* Gym shortcut */}
                      {item.kind === 'gym' && (
                        <div className="pt-0.5">
                          <button
                            type="button"
                            onClick={() => onNavigateTab('gym_mess', 'gym')}
                            className="min-h-[36px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1.5"
                          >
                            <Dumbbell className="w-3.5 h-3.5 text-[#7C3AED] dark:text-[#A78BFA]" />
                            <span>Open Workout &amp; Rest Timer</span>
                          </button>
                        </div>
                      )}

                      {/* Study Gap shortcut */}
                      {item.kind === 'study_gap' && (
                        <div className="pt-0.5">
                          <button
                            type="button"
                            onClick={() => onNavigateTab('tasks')}
                            className="min-h-[36px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:bg-[#EFF6FF] dark:hover:bg-[#172554]/40 inline-flex items-center gap-1.5"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>Open Task Breakdown</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                  </React.Fragment>
                );
              })}
              {temporal.allFinishedToday && (
                <div
                  data-testid="timeline-now-next-marker"
                  className="px-5 py-2 bg-[#F6F7FA] dark:bg-[#0D0F14] border-t border-[#E4E7EF] dark:border-[#262B38] flex items-center gap-2 text-xs font-medium text-[#4B5563] dark:text-[#94A3B8]"
                >
                  <span
                    className="w-2 h-2 rounded-full bg-[#2563EB] dark:bg-[#60A5FA] shrink-0"
                    aria-hidden="true"
                  />
                  <span>Now / Next · {formatTimeDisplay(temporal.nowTimeLocal)}</span>
                  <span className="ml-auto font-mono text-[11px] uppercase tracking-wide">
                    Day Complete
                  </span>
                </div>
              )}
            </div>
            );
          })()}
        </section>

        {/* RIGHT COLUMN (5/12): Assignments Summary, Study Blocks, Reminders, Office Hours, Exam Countdown, Email Digest, Health & Spend */}
        <div className="lg:col-span-5 flex flex-col gap-5">
          {/* X1: Planned Study Blocks for Selected Day */}
          {flags.planMyDayEnabled && selectedStudyBlocks.length > 0 && isCardVisible('study_blocks') && (
            <section
              data-testid="today-study-blocks-card"
              style={cardOrderStyle('study_blocks')}
              className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
                    <span>Planned Study Blocks ({selectedStudyBlocks.length})</span>
                  </h2>
                  <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                    Accepted blocks for {selectedDateLocal}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPlannerOpen(true)}
                  className="min-h-[36px] px-2.5 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  Re-plan
                </button>
              </div>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] text-xs">
                {selectedStudyBlocks.map((blk) => (
                  <div key={blk.id} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div
                        className={`font-semibold text-[#111827] dark:text-[#F1F5F9] truncate ${
                          blk.status === 'completed' ? 'line-through opacity-60' : ''
                        }`}
                      >
                        {blk.title}
                      </div>
                      <div className="font-mono text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                        {formatTimeDisplay(blk.startLocal)}–{formatTimeDisplay(blk.endLocal)} ({blk.durationMinutes}m)
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void saveStudyBlock({
                            ...blk,
                            status: blk.status === 'completed' ? 'accepted' : 'completed',
                          })
                        }
                        className="min-h-[36px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[11px] font-medium text-[#15803D] dark:text-[#34D399]"
                      >
                        {blk.status === 'completed' ? 'Undo' : 'Done'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteStudyBlock(blk.id)}
                        aria-label={`Remove study block ${blk.title}`}
                        className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#6B7280] dark:text-[#94A3B8] hover:text-[#B91C1C]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* X5: Personal Recurring Reminders Due Today (In-App Banner Only) */}
          {flags.personalRemindersEnabled && dueRemindersToday.length > 0 && isCardVisible('reminders') && (
            <section
              data-testid="today-reminders-card"
              style={cardOrderStyle('reminders')}
              className="rounded-2xl bg-[#EFF6FF]/70 dark:bg-[#172554]/40 border border-[#2563EB]/30 p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#1D4ED8] dark:text-[#93C5FD] flex items-center gap-1.5">
                  <Bell className="w-4 h-4" />
                  <span>Reminders Due ({dueRemindersToday.length})</span>
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigateTab('life', 'reminders')}
                  className="text-xs font-medium text-[#1D4ED8] dark:text-[#93C5FD] hover:underline"
                >
                  Manage
                </button>
              </div>
              <div className="divide-y divide-[#2563EB]/15 text-xs">
                {dueRemindersToday.map((rem) => (
                  <div key={rem.id} className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#111827] dark:text-[#F1F5F9] truncate">
                        {rem.title}
                      </div>
                      <div className="text-[11px] text-[#4B5563] dark:text-[#94A3B8]">
                        {rem.timeLocal ? formatTimeDisplay(rem.timeLocal) : 'Any time'} · In-app reminder only
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void completePersonalReminder(rem.id, selectedDateLocal)}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[#15803D] text-white text-[11px] font-semibold"
                      >
                        Done
                      </button>
                      <button
                        type="button"
                        onClick={() => void snoozePersonalReminder(rem.id, 1, selectedDateLocal)}
                        className="min-h-[36px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#161922] text-[11px] font-medium"
                      >
                        +1d
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* X6: Office Hours Today Chips */}
          {flags.courseContactsEnabled && officeHoursToday.length > 0 && isCardVisible('office_hours') && (
            <section
              data-testid="office-hours-today-card"
              style={cardOrderStyle('office_hours')}
              className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-[#059669] dark:text-[#34D399]" />
                  <span>Office Hours Today</span>
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigateTab('timetable', 'contacts')}
                  className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  All Contacts
                </button>
              </div>
              <div className="space-y-2 text-xs">
                {officeHoursToday.map(({ course, slots }) => {
                  const mailto = buildCourseMailtoUrl(course);
                  return (
                    <div
                      key={course.id}
                      className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#111827] dark:text-[#F1F5F9]">
                          {courseDisplayName(course)}
                          {course.professor ? ` · ${course.professor}` : ''}
                        </div>
                        <div className="text-[11px] text-[#4B5563] dark:text-[#94A3B8]">
                          {slots
                            .map((s) => `${s.startLocal}–${s.endLocal}${s.room ? ` (${s.room})` : ''}`)
                            .join(', ')}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {slots[0]?.room && (
                          <a
                            href={buildMapsUrl(slots[0].room, { campusPrefix: profile.campusMapsPrefix })}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[36px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] inline-flex items-center gap-1"
                          >
                            <MapPin className="w-3 h-3" />
                            <span>Maps</span>
                          </a>
                        )}
                        {mailto && (
                          <a
                            href={mailto}
                            className="min-h-[36px] px-2.5 rounded-lg bg-[#2563EB] text-white text-[11px] font-medium inline-flex items-center gap-1"
                          >
                            <Mail className="w-3 h-3" />
                            <span>Email</span>
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Today's Assignments Summary (Exact Priority Score + Visible Why Line L1) */}
          {isCardVisible('assignments') && (
          <section
            data-testid="today-assignments-card"
            style={cardOrderStyle('assignments')}
            className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[#E4E7EF] dark:border-[#262B38] flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#111827] dark:text-[#F1F5F9]">
                  Today’s Assignments
                </h2>
                <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  {activeRanked.length} active · {priorityPresetMeta.label} ({priorityPresetMeta.weightsLabel})
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('tasks')}
                className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline inline-flex items-center gap-1"
              >
                <span>All Tasks</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {activeRanked.length === 0 ? (
              <div className="p-6 text-center space-y-1.5">
                <p className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
                  All caught up
                </p>
                <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  Tap Dictate HW after class to capture new assignments.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                {activeRanked.slice(0, 5).map(({ task, priority }) => {
                  const course = courses.find((c) => c.id === task.courseId);
                  const isNew = Boolean(task.firstSeenAt && !task.openedAt);
                  const scoreColor =
                    priority.total >= 75
                      ? 'text-[#B91C1C] dark:text-[#F87171]'
                      : priority.total >= 55
                        ? 'text-[#B45309] dark:text-[#FBBF24]'
                        : 'text-[#2563EB] dark:text-[#60A5FA]';

                  return (
                    <div
                      key={task.id}
                      onClick={() => void markTaskOpened(task.id)}
                      className="px-5 py-3.5 flex items-start gap-3 hover:bg-[#F6F7FA]/70 dark:hover:bg-[#1E222E]/40 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void saveTask({ ...task, completed: true });
                          showToast(`Completed "${task.title}".`);
                        }}
                        className="mt-0.5 w-6 h-6 rounded-md border border-[#CBD5E1] dark:border-[#475569] flex items-center justify-center shrink-0 hover:border-[#2563EB] hover:bg-[#2563EB]/10"
                        aria-label={`Mark ${task.title} done`}
                      >
                        <Check className="w-3.5 h-3.5 opacity-0 hover:opacity-100 text-[#2563EB]" />
                      </button>

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] leading-snug">
                            {task.title}
                          </h3>
                          <span className={`font-mono text-sm font-bold tabular-nums shrink-0 ${scoreColor}`}>
                            {priority.total}
                          </span>
                        </div>

                        <div className="text-xs text-[#4B5563] dark:text-[#94A3B8] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>{course ? courseDisplayName(course) : task.subjectLabel || 'General'}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {task.dueAtUtc
                              ? formatUtcForDisplay(task.dueAtUtc, profile.timeZone, {
                                  hasDueTime: task.hasDueTime,
                                })
                              : 'No due date'}
                          </span>
                          {task.source === 'classroom' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Classroom</span>
                            </>
                          )}
                          {isNew && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-semibold text-[#2563EB] dark:text-[#60A5FA]">New</span>
                            </>
                          )}
                          {task.isSample && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-[#6B7280] dark:text-[#94A3B8]">Sample</span>
                            </>
                          )}
                        </div>

                        {/* L1: Visible transparent "why" line */}
                        <p className="text-[11px] font-mono text-[#6B7280] dark:text-[#94A3B8] leading-snug">
                          {priority.whyLine}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* L1: Collapsed Stale (14d+ overdue) drawer */}
            {staleOverdue.length > 0 && (
              <div className="border-t border-[#E4E7EF] dark:border-[#262B38]">
                <button
                  type="button"
                  onClick={() => setStaleOpen((o) => !o)}
                  className="w-full min-h-[44px] px-5 flex items-center justify-between text-xs font-medium text-[#6B7280] dark:text-[#94A3B8] hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E]"
                >
                  <span>Stale overdue (14d+) · {staleOverdue.length}</span>
                  {staleOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                </button>
                {staleOpen && (
                  <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14]">
                    {staleOverdue.map(({ task, priority }) => (
                      <div key={task.id} className="px-5 py-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium text-[#111827] dark:text-[#F1F5F9] truncate">{task.title}</div>
                          <div className="text-[#6B7280] dark:text-[#94A3B8]">{priority.urgencyLabel}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void saveTask({ ...task, archived: true })}
                          className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] shrink-0"
                        >
                          Archive
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
          )}

          {/* Next Exam Countdown (W2) */}
          {upcomingExams.length > 0 && (
            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24]" />
                  <span>Upcoming Exams</span>
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigateTab('timetable')}
                  className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  Manage
                </button>
              </div>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                {upcomingExams.slice(0, 2).map(({ event: ex, startUtc, startMs }) => {
                  const daysLeft = Math.max(0, Math.ceil((startMs - now.getTime()) / 86400000));
                  return (
                    <div key={ex.id} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] truncate">
                          {ex.title}
                        </div>
                        <div className="text-xs text-[#4B5563] dark:text-[#94A3B8]">
                          {formatUtcForDisplay(startUtc, profile.timeZone)}
                          {ex.room ? ` · ${ex.room}` : ''}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono text-sm font-bold tabular-nums text-[#B45309] dark:text-[#FBBF24]">
                          {daysLeft === 0 ? 'Today' : `${daysLeft}d`}
                        </div>
                        {(ex.mapsQuery || ex.room) && (
                          <a
                            data-testid="open-in-maps-link"
                            href={buildMapsUrl(ex.mapsQuery || ex.room || '', {
                              campusPrefix: profile.campusMapsPrefix,
                            })}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[11px] text-[#2563EB] dark:text-[#60A5FA] hover:underline inline-flex items-center gap-0.5"
                          >
                            <span>Open in Maps</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Recurring Due-Soon Chip (S5b) */}
          {dueSoonRecurring.length > 0 && (
            <button
              type="button"
              data-testid="today-due-soon-chip"
              onClick={() => onNavigateTab('life', 'payments')}
              className="w-full text-left rounded-2xl bg-[#FEF3C7]/80 dark:bg-[#451A03]/70 border border-[#F59E0B]/40 px-4 py-3 flex items-center justify-between gap-3 hover:opacity-90 transition-opacity"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#B45309] dark:text-[#FBBF24]">
                  {dueSoonRecurring.length} recurring due{dueSoonRecurring.length === 1 ? '' : 's'} coming up
                </div>
                <div className="text-xs text-[#92400E] dark:text-[#FDE68A] truncate">
                  {dueSoonRecurring[0].due.title} · {formatInr(dueSoonRecurring[0].due.amount)} ·{' '}
                  {dueSoonRecurring[0].daysUntilDue < 0
                    ? `Overdue ${Math.abs(dueSoonRecurring[0].daysUntilDue)}d`
                    : dueSoonRecurring[0].daysUntilDue === 0
                      ? 'Due today'
                      : `Due in ${dueSoonRecurring[0].daysUntilDue}d (${dueSoonRecurring[0].due.dueDateLocal})`}
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24] shrink-0" />
            </button>
          )}

          {/* Phase B: actionable synced-mail card */}
          {(() => {
            const actionableUnread = mailDocs.filter((d) => d.aiActionable && !d.openedAtUtc && !d.removedAtUtc);
            if (actionableUnread.length === 0) return null;
            return (
              <section
                data-testid="today-synced-mail-card"
                className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                    Synced Mail — {actionableUnread.length} actionable
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('life', 'mail')}
                    className="min-h-[36px] px-2 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                  >
                    Open Mail
                  </button>
                </div>
                {actionableUnread.slice(0, 3).map((d) => (
                  <a
                    key={d.id}
                    href={buildGmailMessageUrl(d.id, user?.email ?? undefined)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block text-xs text-[#4B5563] dark:text-[#94A3B8] hover:text-[#111827] dark:hover:text-[#F1F5F9] truncate"
                  >
                    <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">{d.subject}</span>
                    {' · '}{d.from}
                  </a>
                ))}
              </section>
            );
          })()}

          {/* College Email Digest Card (S5a: pending review count, New badges, Open in Gmail) */}
          {isCardVisible('email_digest') && (
          <section
            data-testid="today-email-digest-card"
            style={cardOrderStyle('email_digest')}
            className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
                  <Mail className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
                  <span>College Email Digest</span>
                </h2>
                <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                  {pendingEmailCount > 0
                    ? `${pendingEmailCount} to review${newEmailCount > 0 ? ` · ${newEmailCount} new` : ''}`
                    : `${emailDigest.length} recent header${emailDigest.length === 1 ? '' : 's'} · Read-only`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('life', 'email')}
                className="min-h-[36px] px-2 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
              >
                Open Digest
              </button>
            </div>
            {pendingEmailItems.length > 0 ? (
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                {pendingEmailItems.slice(0, 3).map((item) => (
                  <div key={item.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#111827] dark:text-[#F1F5F9] truncate">
                        {item.title}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {!item.opened && (
                          <span className="text-[11px] font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                            New
                          </span>
                        )}
                        <span className="font-mono text-[11px] text-[#6B7280] dark:text-[#94A3B8] uppercase">
                          {item.category.replace('_', ' ')}
                        </span>
                      </div>
                    </div>
                    <p className="text-xs text-[#4B5563] dark:text-[#94A3B8] line-clamp-1">
                      {item.summary}
                    </p>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                      <span className="truncate">
                        {item.dateLocal ? `${item.dateLocal}${item.timeLocal ? ` · ${item.timeLocal}` : ''}` : item.from}
                      </span>
                      <a
                        href={buildGmailMessageUrl(item.messageId, user?.email ?? undefined)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#2563EB] dark:text-[#60A5FA] hover:underline inline-flex items-center gap-0.5 shrink-0"
                      >
                        <span>Open in Gmail</span>
                        <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            ) : emailDigest.length === 0 ? (
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                {hasGoogleToken
                  ? 'No recent emails from your whitelisted college domains or professors.'
                  : 'Connect Google for read-only college & professor digest, or paste an email in Life → Email.'}
              </p>
            ) : (
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                {emailDigest.slice(0, 3).map((em) => (
                  <div key={em.id} className="py-2.5 first:pt-0 last:pb-0 space-y-0.5">
                    <div className="flex items-center justify-between gap-2 text-xs text-[#6B7280] dark:text-[#94A3B8]">
                      <span className="truncate font-medium text-[#111827] dark:text-[#F1F5F9]">
                        {em.senderCategory} · {em.from.split('<')[0].trim()}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {!em.opened && (
                          <span className="font-semibold text-[#2563EB] dark:text-[#60A5FA]">New</span>
                        )}
                        <a
                          href={buildGmailMessageUrl(em.id, user?.email ?? undefined)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                        >
                          Open in Gmail
                        </a>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigateTab('life', 'email')}
                      className="w-full text-left hover:opacity-80"
                    >
                      <div className="text-xs font-medium text-[#111827] dark:text-[#F1F5F9] truncate">
                        {em.subject}
                      </div>
                      <div className="text-xs text-[#6B7280] dark:text-[#94A3B8] line-clamp-1">
                        {em.snippet}
                      </div>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
          )}

          {/* Today's Mess Meals Card (S5b: rotating menu, next-meal countdown, dietary filter, favorites, skip toggle) */}
          {isCardVisible('mess_today') && (
          <section
            data-testid="today-mess-card"
            style={cardOrderStyle('mess_today')}
            className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
                  <Utensils className="w-4 h-4 text-[#15803D] dark:text-[#34D399]" />
                  <span>{dayOffset === 0 ? 'Today’s Mess Menu' : 'Tomorrow’s Mess Menu'}</span>
                </h2>
                <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  {todayMessStatus.weekLabel} · {todayMessStatus.countdownLabel}
                  {profile.messDietaryFilter && profile.messDietaryFilter !== 'all'
                    ? ` · Filter: ${profile.messDietaryFilter}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('gym_mess', 'mess')}
                className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline shrink-0"
              >
                Edit Menu
              </button>
            </div>
            {todayMessStatus.isMessOff ? (
              <p className="text-xs text-[#B45309] dark:text-[#FBBF24]">
                Hostel mess is marked off / closed on {selectedDateLocal}.
              </p>
            ) : todayMessStatus.meals.length === 0 ? (
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                No mess meals configured for this day yet.
              </p>
            ) : (
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] text-xs">
                {todayMessStatus.meals.map((entry) => (
                  <div
                    key={entry.meal.type}
                    className={`py-2.5 first:pt-0 last:pb-0 space-y-1 ${entry.skipped ? 'opacity-60' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`font-semibold text-[#111827] dark:text-[#F1F5F9] ${entry.skipped ? 'line-through' : ''}`}>
                          {entry.meal.type}
                        </span>
                        <span className="font-mono text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                          {formatTimeWithPref(entry.meal.startLocal, uiPrefs.timeFormat)}–{formatTimeWithPref(entry.meal.endLocal, uiPrefs.timeFormat)}
                        </span>
                        {entry.status === 'serving_now' && (
                          <span className="text-[11px] font-semibold text-[#15803D] dark:text-[#34D399]">
                            Serving
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        data-testid={`today-mess-skip-${entry.meal.type}`}
                        onClick={() => void skipMeal(selectedDateLocal, entry.meal.type)}
                        className="min-h-[32px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[11px] font-medium text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] shrink-0"
                      >
                        {entry.skipped ? 'Unskip' : 'Skip'}
                      </button>
                    </div>
                    <p className="text-[#4B5563] dark:text-[#94A3B8]">
                      {entry.visibleItems.length > 0
                        ? entry.visibleItems
                            .map((dish) => (entry.favoriteItems.includes(dish) ? `★ ${dish}` : dish))
                            .join(', ')
                        : 'No dishes match your dietary filter'}
                      {entry.hiddenByDietCount > 0 && (
                        <span className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                          {' '}
                          (+{entry.hiddenByDietCount} hidden)
                        </span>
                      )}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
          )}

          {/* Today's Workout Focus (Deterministic Selection + Recovery Awareness) */}
          <section
            data-testid="today-workout-card"
            className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
                  <Dumbbell className="w-4 h-4 text-[#7C3AED] dark:text-[#A78BFA]" />
                  <span>Today’s Gym: {todayWorkoutSelection.focusTitle}</span>
                </h2>
                <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  {todayWorkoutSelection.exercises.length} curated movement
                  {todayWorkoutSelection.exercises.length === 1 ? '' : 's'}
                  {todayWorkoutSelection.recoveryAdjusted ? ' · Adjusted for recovery' : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={async () => {
                  await startWorkout({
                    dayOfWeek: todayWorkoutSelection.dayOfWeek,
                    focusTitle: todayWorkoutSelection.focusTitle,
                    exercises: todayWorkoutSelection.exercises.map((rec) => ({
                      exerciseId: rec.exercise.id,
                      sets: rec.recommendedSets,
                      reps: rec.reps,
                      weightKg: rec.weightKg,
                      completedSets: 0,
                      setLogs: Array.from({ length: Math.max(1, rec.recommendedSets) }, () => ({
                        reps: rec.reps,
                        weightKg: rec.weightKg,
                        completed: false,
                      })),
                    })),
                  });
                  onNavigateTab('gym_mess', 'gym');
                }}
                className="min-h-[38px] px-3 rounded-xl bg-[#2563EB] text-white text-xs font-medium hover:bg-[#1D4ED8] shrink-0"
              >
                Start Workout
              </button>
            </div>

            {todayWorkoutSelection.exercises.length > 0 && (
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] text-xs">
                {todayWorkoutSelection.exercises.slice(0, 5).map((rec) => (
                  <div key={rec.exercise.id} className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-[#111827] dark:text-[#F1F5F9] truncate">
                        {rec.exercise.name}
                      </div>
                      {rec.swapReason && (
                        <div className="text-[11px] text-[#B45309] dark:text-[#FBBF24] truncate">
                          {rec.swapReason}
                        </div>
                      )}
                    </div>
                    <span className="font-mono text-[#4B5563] dark:text-[#94A3B8] shrink-0">
                      {rec.recommendedSets}×{rec.reps}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {todayWorkoutSelection.reasons.length > 0 && (
              <p className="text-[11px] text-[#4B5563] dark:text-[#94A3B8] bg-[#F6F7FA] dark:bg-[#0D0F14] rounded-lg px-3 py-2">
                {todayWorkoutSelection.reasons[0]}
              </p>
            )}
            <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">{FITNESS_DISCLAIMER}</p>
          </section>

          {/* Recovery & Today's Spend Card (14-Day Personal Baseline) */}
          {isCardVisible('recovery_health') && (
          <section
            data-testid="today-recovery-card"
            style={cardOrderStyle('recovery_health')}
            className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                  Recovery &amp; Today’s Spend
                </h2>
                <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  {recoverySummary.headline}
                </p>
                {recoverySummary.baselineProgressLabel && (
                  <p
                    data-testid="recovery-baseline-status"
                    className="text-[11px] font-mono text-[#2563EB] dark:text-[#60A5FA] mt-0.5"
                  >
                    {recoverySummary.baselineProgressLabel}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('life', 'health')}
                className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
              >
                Open Health
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-3 text-xs">
              <div className="space-y-0.5">
                <div className="text-[#6B7280] dark:text-[#94A3B8]">Sleep vs 14d avg</div>
                <div className="font-mono text-sm font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                  {todayMetric?.sleepHours !== undefined ? `${todayMetric.sleepHours}h` : '—'}
                </div>
                <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                  {recoverySummary.hasFull14DayBaseline && recoverySummary.sleep.avg14d !== null
                    ? `14d avg ${recoverySummary.sleep.avg14d}h`
                    : recoverySummary.baselineProgressLabel || 'Collecting data (0 of 14 days)'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="text-[#6B7280] dark:text-[#94A3B8]">Steps vs 14d avg</div>
                <div className="font-mono text-sm font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                  {todayMetric?.steps !== undefined ? todayMetric.steps.toLocaleString('en-IN') : '—'}
                </div>
                <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                  {recoverySummary.hasFull14DayBaseline && recoverySummary.steps.avg14d !== null
                    ? `14d avg ${recoverySummary.steps.avg14d.toLocaleString('en-IN')}`
                    : recoverySummary.baselineProgressLabel || 'Collecting data (0 of 14 days)'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="text-[#6B7280] dark:text-[#94A3B8]">Resting HR</div>
                <div className="font-mono text-sm font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                  {todayMetric?.restingHeartRateBpm !== undefined ? `${todayMetric.restingHeartRateBpm} bpm` : '—'}
                </div>
                <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                  {recoverySummary.hasFull14DayBaseline && recoverySummary.restingHr.avg14d !== null
                    ? `14d avg ${recoverySummary.restingHr.avg14d} bpm`
                    : recoverySummary.baselineProgressLabel || 'Collecting data (0 of 14 days)'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="text-[#6B7280] dark:text-[#94A3B8]">Water · Protein · Spend</div>
                <div className="font-mono text-sm font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                  {(todayMetric?.waterLiters ?? 0).toFixed(1)}L · {todayMetric?.proteinGrams ?? 0}g
                </div>
                <div className="text-[11px] font-mono text-[#6B7280] dark:text-[#94A3B8]">
                  Spent {formatInr(todaySpend)}
                </div>
              </div>
            </div>
            <p className="text-xs text-[#4B5563] dark:text-[#94A3B8]">{recoverySummary.guidance}</p>
            <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8] flex items-center justify-between gap-2 pt-1 border-t border-[#E4E7EF] dark:border-[#262B38]">
              <span>{recoverySummary.disclaimer}</span>
              <span className="inline-flex items-center gap-1 shrink-0">
                <Clock className="w-3 h-3" />
                <span>Calendar alerts for closed-app reminders</span>
              </span>
            </p>
          </section>
          )}
        </div>
      </div>

      <Suspense fallback={null}>
        {plannerOpen && flags.planMyDayEnabled && (
          <StudyPlannerModal
            mode="day"
            initialDateLocal={selectedDateLocal}
            onClose={() => setPlannerOpen(false)}
          />
        )}
      </Suspense>
    </div>
  );
};
