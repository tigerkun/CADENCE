import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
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
import { courseDisplayName, courseDisplayNameWithCode } from '../lib/courseLabels';
import { buildCourseMailtoUrl, getCoursesWithOfficeHoursToday } from '../lib/courseContacts';
import {
  isClassroomTaskVisible,
  resolveClassroomSelectionState,
} from '../lib/classroomPolicy';
import {
  buildGmailMessageUrl,
  daysBetweenLocalDates,
  getDueSoonRecurringDues,
  getTodayMessStatus,
} from '../lib/todayLightHelpers';
import { getFeatureFlags, subscribeFeatureFlags } from '../lib/featureFlags';
import { pickMotivation, pickWakeQuote } from '../lib/motivation';
import { getTodayQuote } from '../lib/zenQuotes';
import { getCurrentWeather, type CurrentWeather } from '../lib/openMeteo';
import {
  FITNESS_DISCLAIMER,
  computeRecoverySummary,
  selectBestExercisesForDay,
} from '../lib/gymEngine';
import { CadenceMascot } from './CadenceMascot';
import { HabitStreakCard } from './HabitStreakCard';
import { listRemindersDueOnDate } from '../lib/personalReminders';
import { partitionAndRankTasks, PRIORITY_PRESET_META } from '../lib/priority';
import {
  annotateTimelineTemporalStatus,
  buildDailyTimeline,
  computeLiveBanner,
} from '../lib/timeline';
import { formatTimeWithPref } from '../lib/uiPrefs';
import { useCadence } from '../services/store';
import { DEFAULT_GYM_EQUIPMENT, type AttendanceStatus, type TaskItem, type TodayCardId } from '../types/cadence';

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
    classroomCourses,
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
    updateProfile,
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

  // Bug H: TodayView must count the same dataset as TasksView's Pending tab.
  // TasksView filters tasks by classroom selection; TodayView previously used
  // raw `tasks`, so its pending count disagreed whenever classroom courses were
  // selected/excluded. Compute the same classroom-visible set here.
  // Bug H: TodayView must count the same dataset as TasksView's Pending tab.
  // TasksView filters tasks by classroom selection using resolveClassroomSelectionState;
  // TodayView previously used raw profile.selectedClassroomCourseIds, which is empty
  // until the user confirms selection. That let every classroom task (including ghosts)
  // through when no selection was confirmed. Compute the same resolved selection here.
  const classroomSelection = resolveClassroomSelectionState({
    activeCourses: classroomCourses,
    timetableCourses: courses,
    selectedClassroomCourseIds: profile.selectedClassroomCourseIds,
    excludedClassroomCourseIds: profile.excludedClassroomCourseIds,
    classroomSelectionConfirmed: profile.classroomSelectionConfirmed,
    hiddenClassroomCourseIds: profile.hiddenClassroomCourseIds,
  });
  const activeClassroomIds = useMemo(
    () => new Set(classroomCourses.map((c) => c.id)),
    [classroomCourses]
  );
  // Bug H self-heal: tombstoned classroom tasks (deleted externalIds) are filtered
  // from ALL views on load, so ghost tasks that already sit in Firestore never
  // resurface. Also filters by resolved classroom selection (not raw profile ids,
  // which are empty until the user confirms).
  const deletedExternalIds = useMemo(
    () => new Set(profile.deletedClassroomExternalIds ?? []),
    [profile.deletedClassroomExternalIds]
  );
  const visibleTasks = useMemo(
    () =>
      tasks.filter((t) =>
        isClassroomTaskVisible(t, {
          selection: classroomSelection,
          activeClassroomCourseIds: activeClassroomIds,
          deletedClassroomExternalIds: deletedExternalIds,
        })
      ),
    [tasks, classroomSelection, activeClassroomIds, deletedExternalIds]
  );

  // Self-heal: on load, tombstone classroom tasks whose course was removed from
  // Classroom (classroomCourseId not in activeClassroomIds). Their externalIds
  // are added to profile.deletedClassroomExternalIds so they never resurface.
  const selfHealDone = useRef(false);
  useEffect(() => {
    if (selfHealDone.current) return;
    const orphaned = tasks.filter(
      (t) =>
        (t.source === 'classroom' || Boolean(t.externalId?.startsWith('classroom_'))) &&
        t.classroomCourseId &&
        !activeClassroomIds.has(t.classroomCourseId) &&
        !(t.externalId && deletedExternalIds.has(t.externalId))
    );
    if (orphaned.length > 0) {
      const idsToTombstone = orphaned
        .map((t) => t.externalId)
        .filter((id): id is string => Boolean(id));
      void updateProfile({
        deletedClassroomExternalIds: [
          ...new Set([...(profile.deletedClassroomExternalIds ?? []), ...idsToTombstone]),
        ],
      });
      selfHealDone.current = true;
    }
  }, [tasks, activeClassroomIds, profile.deletedClassroomExternalIds, updateProfile]);

  const { activeRanked, staleOverdue } = useMemo(
    () => partitionAndRankTasks(visibleTasks, now, uiPrefs.priorityPreset),
    [visibleTasks, now, uiPrefs.priorityPreset]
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

  // Bug G: sample data is quarantined behind hasSampleData — real users never
  // see isSample items in the timeline or anywhere else.
  const hasSampleData = useMemo(
    () =>
      courses.some((c) => c.isSample)
      || tasks.some((t) => t.isSample)
      || academicEvents.some((e) => e.isSample)
      || Boolean(messSchedule.isSample)
      || dayOrderOverrides.some((o) => o.isSample)
      || workoutLogs.some((w) => w.isSample)
      || payments.some((p) => p.isSample),
    [courses, tasks, academicEvents, messSchedule, dayOrderOverrides, workoutLogs, payments]
  );

  // Bug G: sample data must never render in the live timeline for real users,
  // regardless of hasSampleData (which only gates the sample banner / Setup Wizard).
  const visibleTimelineItems = useMemo(
    () => timelineData.items.filter((i) => !i.isSample),
    [timelineData.items]
  );

  const liveBanner = useMemo(() => {
    if (dayOffset !== 0) {
      return {
        mode: 'evening_preview' as const,
        headline: `Previewing Tomorrow · ${selectedDateLocal}`,
        detail: `${visibleTimelineItems.filter((i) => i.kind === 'class').length} classes and ${visibleTimelineItems.filter((i) => i.kind === 'mess').length} mess windows scheduled.`,
      };
    }
    return computeLiveBanner(visibleTimelineItems, now, profile.timeZone, profile.walkTimeMinutes);
  }, [
    dayOffset,
    now,
    profile.timeZone,
    profile.walkTimeMinutes,
    selectedDateLocal,
    visibleTimelineItems,
  ]);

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
  // Optional Zen Quotes enrichment for the wake banner — falls back to the
  // built-in pool whenever the proxy is unavailable.
  const [remoteWakeQuote, setRemoteWakeQuote] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getTodayQuote().then((z) => {
      if (!cancelled && z?.q) setRemoteWakeQuote(z.q);
    });
    return () => {
      cancelled = true;
    };
  }, [todayParts.dateLocal]);
  const displayWakeQuote = remoteWakeQuote ?? wakeQuote;
  // Open-Meteo weather — only when geolocation is already granted, or after an
  // explicit tap on the "Weather" chip (never prompts on load).
  const [weather, setWeather] = useState<CurrentWeather | null>(null);
  const [weatherPerm, setWeatherPerm] = useState<'unknown' | 'granted' | 'prompt' | 'denied'>('unknown');
  const [weatherBusy, setWeatherBusy] = useState(false);
  const loadWeather = (lat: number, lon: number) => {
    setWeatherBusy(true);
    void getCurrentWeather(lat, lon)
      .then((w) => {
        if (w) setWeather(w);
      })
      .finally(() => setWeatherBusy(false));
  };
  const requestWeather = () => {
    if (!navigator.geolocation) {
      setWeatherPerm('denied');
      return;
    }
    setWeatherBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setWeatherPerm('granted');
        loadWeather(pos.coords.latitude, pos.coords.longitude);
      },
      () => {
        setWeatherPerm('denied');
        setWeatherBusy(false);
      },
      { timeout: 8000, maximumAge: 10 * 60_000 },
    );
  };
  useEffect(() => {
    if (!navigator.permissions?.query) return;
    let cancelled = false;
    navigator.permissions
      .query({ name: 'geolocation' as PermissionName })
      .then((st) => {
        if (cancelled) return;
        setWeatherPerm(st.state === 'granted' ? 'granted' : st.state === 'denied' ? 'denied' : 'prompt');
        if (st.state === 'granted' && navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => loadWeather(pos.coords.latitude, pos.coords.longitude),
            () => setWeatherPerm('denied'),
            { timeout: 8000, maximumAge: 10 * 60_000 },
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
    const classItems = visibleTimelineItems.filter((i) => i.kind === 'class');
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
      // Match TasksView's "Pending" tab exactly: pending = active & not overdue.
      // (Previously counted all activeRanked including overdue, causing Today
      // to show N while Tasks showed 0 when every active task was overdue.)
      pendingCount: activeRanked.filter((x) => !x.priority.isOverdue).length,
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
    const ago = st.lastSyncedAtUtc
      ? (() => {
          const mins = Math.max(0, Math.round((now.getTime() - Date.parse(st.lastSyncedAtUtc)) / 60000));
          return mins === 0 ? 'just now' : `${mins}m ago`;
        })()
      : null;
    if (st.authState === 'cached') return `${label}: updated ${ago ?? 'cached'}`;
    if (st.state === 'ok' && st.lastSyncedAtUtc) {
      return `${label}: connected · ${ago}`;
    }
    if (st.state === 'error') return `${label}: error`;
    if (user && !hasGoogleToken) return `${label}: updated ${ago ?? 'cached'}`;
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
            className="min-h-[44px] px-4 rounded-xl bg-[#B45309] text-white text-xs font-semibold hover:bg-[#92400E]"
          >
            {isSigningIn ? 'Reconnecting…' : 'Reconnect Google'}
          </button>
        </div>
      )}

      {/* Sample data or empty-schedule setup strip (always keeps Setup Wizard reachable) */}
      {hasSampleData ? (
        <div className="rounded-xl cadence-panel px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--cadence-ink-soft)]">
          <span>
            Showing sample college week (tagged <span className="font-mono">Sample</span> · never written to Google Calendar).
          </span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onOpenSetupWizard}
              className="min-h-[44px] font-medium text-[var(--cadence-accent-text)] hover:underline inline-flex items-center"
            >
              Run Setup Wizard
            </button>
            <button
              type="button"
              onClick={() => void clearSampleData()}
              className="min-h-[44px] font-medium text-[#B91C1C] dark:text-[#F87171] hover:underline inline-flex items-center"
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
              className="min-h-[44px] px-3 rounded-lg cadence-accent-bg text-white font-medium hover:bg-[var(--cadence-accent-hover)]"
            >
              Run Setup Wizard
            </button>
          </div>
        )
      )}

      {/* Daily wake-up quote — Cady says something unhinged once a day */}
      {showWakeBanner && (
        <div className="cadence-wake-banner flex items-center gap-3 rounded-2xl border border-[var(--cadence-border)] bg-[var(--cadence-bg-soft)] px-4 py-3">
          <CadenceMascot size={44} className="cadence-mascot-wave shrink-0" />
          <p className="flex-1 text-sm font-medium text-[var(--cadence-ink)] min-w-0">
            “{displayWakeQuote}”
          </p>
          <button
            type="button"
            onClick={dismissWakeBanner}
            aria-label="Dismiss quote"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[var(--cadence-accent-text)] hover:bg-[var(--cadence-accent-bg)]/40"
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
            <div className="space-y-2 min-w-0">
              <div className="text-eyebrow">YOUR DAY</div>
              <h1 className="text-display sm:text-display-lg">{liveBanner.headline}</h1>
              <p className="text-sm text-[var(--cadence-ink-soft)]">{liveBanner.detail}</p>
              <p className="text-[11px] font-mono text-[var(--cadence-ink-soft)] uppercase tracking-wider">
                {dateHeadline} · {profile.timeZone}
                {weather && (
                  <>
                    {' '}
                    · {weather.tempC}°C {weather.label}
                    {weather.isDay ? '' : ' · night'}
                  </>
                )}
                {weatherPerm === 'prompt' && !weather && (
                  <button
                    type="button"
                    onClick={requestWeather}
                    disabled={weatherBusy}
                    className="ml-2 normal-case font-sans text-[var(--cadence-accent-text)] hover:underline disabled:opacity-50"
                  >
                    {weatherBusy ? 'Locating…' : '+ weather'}
                  </button>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {'mapsQuery' in liveBanner && liveBanner.mapsQuery && (
              <a
                data-testid="open-in-maps-link"
                href={buildMapsUrl(liveBanner.mapsQuery, { campusPrefix: profile.campusMapsPrefix })}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1.5"
              >
                <MapPin className="w-3.5 h-3.5 text-[var(--cadence-accent-text)]" />
                <span>Open in Maps</span>
              </a>
            )}
            <button
              type="button"
              onClick={onOpenSetupWizard}
              className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1.5"
            >
              <span>Setup Wizard</span>
            </button>
            {flags.planMyDayEnabled && (
              <button
                type="button"
                data-testid="open-plan-my-day-btn"
                onClick={() => setPlannerOpen(true)}
                className="min-h-[44px] px-3.5 rounded-xl border border-[#2563EB]/40 bg-[#EFF6FF] dark:bg-[#172554]/50 text-[var(--cadence-accent-text)] text-xs font-semibold hover:opacity-90 inline-flex items-center gap-1.5"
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
              className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-sm font-medium hover:bg-[var(--cadence-accent-hover)] inline-flex items-center gap-2"
            >
              <Mic className="w-4 h-4" />
              <span>Dictate HW</span>
            </button>
          </div>
        </div>

        {/* Bottom metadata bar: Today/Tomorrow switch + Per-source sync status (P4) */}
        <div className="pt-3 border-t border-[#E4E7EF] dark:border-[var(--cadence-border)] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)]">
            <button
              type="button"
              onClick={() => setDayOffset(0)}
              className={`min-h-[44px] px-3 rounded-md font-medium transition-colors ${
                dayOffset === 0
                  ? 'bg-white dark:bg-[var(--cadence-bg-soft)] text-[var(--cadence-ink)]'
                  : 'text-[var(--cadence-ink-soft)]'
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setDayOffset(1)}
              className={`min-h-[44px] px-3 rounded-md font-medium transition-colors ${
                dayOffset === 1
                  ? 'bg-white dark:bg-[var(--cadence-bg-soft)] text-[var(--cadence-ink)]'
                  : 'text-[var(--cadence-ink-soft)]'
              }`}
            >
              Tomorrow
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[var(--cadence-ink-soft)]">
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
                  className="inline-flex items-center min-h-[44px] text-xs font-medium text-[var(--cadence-accent-text)] hover:underline"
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
                className="ml-1 min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1 font-medium"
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
                className="ml-1 font-medium text-[var(--cadence-accent-text)] hover:underline"
              >
                Refresh Google
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void signInWithGoogle()}
                  className="ml-1 font-medium text-[var(--cadence-accent-text)] hover:underline"
                >
                  Connect Google
                </button>
                {(googleRedirectFallback || isStandalonePwa) && (
                  <button
                    type="button"
                    disabled={isSigningIn}
                    onClick={() => void signInWithGoogleRedirect()}
                    className="inline-flex items-center min-h-[44px] ml-2 font-medium text-[#B45309] dark:text-[#FBBF24] hover:underline"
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
      <div className="flex items-center gap-2.5 rounded-2xl border-[var(--cadence-border)] bg-[var(--cadence-bg-soft)]/80 dark:bg-[var(--cadence-bg-soft)]/80 px-4 py-2.5">
        <Sparkles className="w-4 h-4 text-[#7C3AED] dark:text-[#A78BFA] shrink-0" />
        <p className="text-sm text-[#4B5563] dark:text-[#CBD5E1]">{motivation.text}</p>
      </div>

      {/* Right Now — priority at a glance: next exam, tasks needing attention, today's shape */}
      <section className="cadence-panel overflow-hidden">
        <button
          type="button"
          onClick={() => onNavigateTab('timetable')}
          className="w-full flex items-center gap-3 px-5 py-3.5 text-left hover:bg-[#F6F7FA] dark:hover:bg-[var(--cadence-bg-soft)] transition-colors border-b border-[#E4E7EF] dark:border-[var(--cadence-border)]"
        >
          <span className="w-8 h-8 rounded-xl bg-[#FEF3C7] dark:bg-[#78350F]/40 text-[#B45309] dark:text-[#FBBF24] inline-flex items-center justify-center shrink-0">
            <CalendarClock className="w-4 h-4" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--cadence-ink-soft)]">
              Next exam
            </span>
            <span className="block text-sm font-semibold text-[var(--cadence-ink)] truncate">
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
          className="w-full flex items-start gap-3 px-5 py-3.5 text-left hover:bg-[#F6F7FA] dark:hover:bg-[var(--cadence-bg-soft)] transition-colors border-b border-[#E4E7EF] dark:border-[var(--cadence-border)]"
        >
          <span className="w-8 h-8 rounded-xl bg-[#FEE2E2] dark:bg-[#7F1D1D]/40 text-[#B91C1C] dark:text-[#FCA5A5] inline-flex items-center justify-center shrink-0 mt-0.5">
            <ListTodo className="w-4 h-4" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--cadence-ink-soft)]">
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
                      className="flex items-baseline gap-2 text-sm text-[var(--cadence-ink)]"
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
                              : 'text-[var(--cadence-ink-soft)]'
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
                  <span className="block text-[11px] text-[var(--cadence-ink-soft)] pl-3.5">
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
          className="w-full flex items-center gap-3 px-5 py-3.5 text-left hover:bg-[#F6F7FA] dark:hover:bg-[var(--cadence-bg-soft)] transition-colors"
        >
          <span className="w-8 h-8 rounded-xl bg-[#DCFCE7] dark:bg-[#14532D]/40 text-[#15803D] dark:text-[#4ADE80] inline-flex items-center justify-center shrink-0">
            <Clock className="w-4 h-4" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--cadence-ink-soft)]">
              {selectedDateLocal === todayParts.dateLocal ? 'Today' : selectedDateLocal}
            </span>
            <span className="block text-sm font-medium text-[var(--cadence-ink)] truncate">
              {nowBoard.todayShapeLabel}
              {nowBoard.pendingCount > 0 && ` · ${nowBoard.pendingCount} task${nowBoard.pendingCount === 1 ? '' : 's'} pending`}
            </span>
          </span>
        </button>
      </section>

      {/* Habit Streak card — card order position 2, right after the hero/study area */}
      {isCardVisible('habit_streak') && (
        <div style={cardOrderStyle('habit_streak')}>
          <HabitStreakCard todayLocal={todayParts.dateLocal} compact={false} />
        </div>
      )}

      {/* Today allowlist — glanceable in 2 seconds */}
      {/* 1. Hero: date + next-class/live banner (above) */}
      {/* 2. Today's Timeline */}
      <div className="space-y-5">
        {/* LEFT COLUMN (7/12): Scrollable Timeline of Classes, Mess Meals, Study Gaps & Gym */}
        <section className="cadence-panel overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--cadence-border)] flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-eyebrow">TODAY’S TIMELINE</div>
              <h2 className="text-display-sm">{dayOffset === 0 ? 'Today’s Timeline' : 'Tomorrow’s Timeline'}</h2>
              <p className="text-xs text-[var(--cadence-ink-soft)]">
                Classes, mess windows (Week {timelineData.messWeekNumber}), study gaps &amp; gym
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('timetable')}
              className="min-h-[44px] text-xs font-medium text-[var(--cadence-accent-text)] hover:underline inline-flex items-center gap-1"
            >
              <span>Full Timetable</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {timelineData.isHoliday && (
            <div className="px-5 py-3 bg-[var(--cadence-bg-soft)] border-b border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-accent-text)]">
              Academic Holiday: {timelineData.holidayLabel} — regular classes paused and excluded from attendance denominator.
            </div>
          )}

          {!timelineData.isHoliday && timelineData.dayOrderOverride && (
            <div className="px-5 py-2.5 bg-[#FEF3C7] dark:bg-[#451A03]/50 border-b border-[#E4E7EF] dark:border-[var(--cadence-border)] text-xs font-medium text-[#B45309] dark:text-[#FBBF24]">
              Day-Order Swap: {timelineData.dayOrderOverride.label} — following{' '}
              {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
                timelineData.dayOrderOverride.followsDayOfWeek
              ]}
              &rsquo;s timetable.
            </div>
          )}

          {timelineData.isMessOffDate && (
            <div className="px-5 py-2.5 bg-[#FEF3C7] dark:bg-[#451A03]/50 border-b border-[#E4E7EF] dark:border-[var(--cadence-border)] text-xs font-medium text-[#B45309] dark:text-[#FBBF24]">
              Hostel mess marked closed / off-date for {selectedDateLocal}.
            </div>
          )}

          {visibleTimelineItems.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-[var(--cadence-ink)]">
                Nothing scheduled on this day yet
              </p>
              <p className="text-xs text-[var(--cadence-ink-soft)]">
                Add courses in Timetable, configure your Mess Menu, or connect Google Calendar.
              </p>
            </div>
          ) : (() => {
            const nowMin = todayParts.hour * 60 + todayParts.minute;
            const temporal = annotateTimelineTemporalStatus(
              visibleTimelineItems,
              nowMin,
              dayOffset === 0
            );

            return (
            <div className="divide-y divide-[var(--cadence-border)]" data-testid="today-timeline-list">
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
                        className="px-5 py-1.5 bg-[var(--cadence-accent-bg)] border-y border-[var(--cadence-accent)]/30 flex items-center gap-2 text-xs font-semibold text-[var(--cadence-accent-text)]"
                      >
                        <span
                          className="w-2 h-2 rounded-full cadence-accent-bg shrink-0"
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
                        ? 'bg-[var(--cadence-bg-soft)]/80 text-[var(--cadence-ink-soft)]'
                        : isNow || isNext
                          ? 'border-l-4 border-l-[var(--cadence-accent)] bg-[var(--cadence-accent-bg)]/40 dark:bg-[var(--cadence-bg-soft)]/40'
                          : ''
                    }`}
                  >
                    {/* Time Rail */}
                    <div className="sm:w-28 shrink-0 flex sm:flex-col items-baseline gap-2 sm:gap-0.5">
                      <span className="font-mono text-sm font-semibold tabular-nums text-[var(--cadence-ink)]">
                        {formatTimeDisplay(item.startLocal)}
                      </span>
                      <span className="font-mono text-xs tabular-nums text-[var(--cadence-ink-soft)]">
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
                              className={`text-sm font-semibold text-[var(--cadence-ink)] truncate ${
                                isCancelled ? 'line-through' : ''
                              }`}
                            >
                              {item.title}
                            </h3>
                            {isNow && (
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--cadence-accent-text)]">
                                · Now
                              </span>
                            )}
                            {isNext && (
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--cadence-accent-text)]">
                                · Next
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-[var(--cadence-ink-soft)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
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
                                <span className="font-mono text-[var(--cadence-ink-soft)]">Sample</span>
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
                            className="min-h-[44px] min-w-[44px] px-2.5 rounded-lg text-xs font-medium text-[var(--cadence-accent-text)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1 shrink-0"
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
                            className={`min-h-[44px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                              item.attendanceStatus === 'attended'
                                ? 'bg-[#DCFCE7] dark:bg-[#052E16] border-[#15803D]/40 text-[#15803D] dark:text-[#34D399]'
                                : 'border-[#E4E7EF] dark:border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] hover:bg-[var(--cadence-bg-soft)]'
                            }`}
                          >
                            {item.attendanceStatus === 'attended' ? 'Attended ✓' : 'Attended'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleMarkAttendance(item.courseId!, item.blockId!, item.attendanceStatus, 'missed')
                            }
                            className={`min-h-[44px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                              item.attendanceStatus === 'missed'
                                ? 'bg-[#FEE2E2] dark:bg-[#450A0A] border-[#B91C1C]/40 text-[#B91C1C] dark:text-[#F87171]'
                                : 'border-[#E4E7EF] dark:border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] hover:bg-[var(--cadence-bg-soft)]'
                            }`}
                          >
                            {item.attendanceStatus === 'missed' ? 'Missed ✓' : 'Missed'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleMarkAttendance(item.courseId!, item.blockId!, item.attendanceStatus, 'cancelled')
                            }
                            className={`min-h-[44px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                              item.attendanceStatus === 'cancelled'
                                ? 'bg-[#FEF3C7] dark:bg-[#451A03] border-[#B45309]/40 text-[#B45309] dark:text-[#FBBF24]'
                                : 'border-[#E4E7EF] dark:border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] hover:bg-[var(--cadence-bg-soft)]'
                            }`}
                          >
                            {item.attendanceStatus === 'cancelled' ? 'Cancelled (Undo)' : 'Cancel Today'}
                          </button>
                          {item.attendanceStatus && (
                            <button
                              type="button"
                              onClick={() => void setAttendanceStatus(item.courseId!, item.blockId!, selectedDateLocal, null)}
                              className="min-h-[44px] px-2 rounded-lg text-xs text-[var(--cadence-ink-soft)] hover:text-[#111827] dark:hover:text-[#F1F5F9] inline-flex items-center gap-1"
                              title="Undo attendance mark"
                            >
                              <RotateCcw className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenVoiceCapture(item.courseId)}
                            className="min-h-[44px] min-w-[44px] px-2.5 rounded-lg text-xs font-medium text-[var(--cadence-accent-text)] hover:bg-[#EFF6FF] dark:hover:bg-[#172554]/40 inline-flex items-center gap-1 ml-auto"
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
                            className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5 text-xs text-[var(--cadence-ink-soft)] md-compact"
                            aria-label="Link calendar event to course"
                          >
                            <option value="">Link to timetable class…</option>
                            {courses.map((c) => (
                              <option key={c.id} value={c.id}>
                                {courseDisplayNameWithCode(c)}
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
                            className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1 font-medium"
                          >
                            <Droplets className="w-3.5 h-3.5 text-[var(--cadence-accent-text)]" />
                            <span>+250ml Water</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleQuickProtein(item.meal!.proteinGrams ?? 18)}
                            className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1 font-medium"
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
                            className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1.5"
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
                            className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-accent-text)] hover:bg-[#EFF6FF] dark:hover:bg-[#172554]/40 inline-flex items-center gap-1.5"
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
                  className="px-5 py-2 bg-[var(--cadence-bg-soft)] border-t border-[#E4E7EF] dark:border-[var(--cadence-border)] flex items-center gap-2 text-xs font-medium text-[var(--cadence-ink-soft)]"
                >
                  <span
                    className="w-2 h-2 rounded-full cadence-accent-bg shrink-0"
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

        {/* 6. Unread Gmail today — merged mail section, today only */}
        {(() => {
          const todayUnread = mailDocs.filter(
            (d) => !d.openedAtUtc && !d.removedAtUtc && d.receivedAtUtc
              && daysBetweenLocalDates(
                getLocalDateParts(new Date(d.receivedAtUtc), profile.timeZone).dateLocal,
                todayParts.dateLocal
              ) === 0
          ).slice(0, 5);
          if (todayUnread.length === 0) return null;
          return (
            <section className="rounded-2xl cadence-panel p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-eyebrow">MAIL</div>
                  <h2 className="text-display-sm">Unread Today ({todayUnread.length})</h2>
                  <p className="text-[11px] text-[var(--cadence-ink-soft)]">
                    Emails received/synced today. Full digest in Life → Email.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateTab('life', 'mail')}
                  className="inline-flex items-center min-h-[44px] text-xs font-medium text-[var(--cadence-accent-text)] hover:underline"
                >
                  Open Mail
                </button>
              </div>
              <div className="divide-y divide-[var(--cadence-border)]">
                {todayUnread.map((d) => (
                  <div key={d.id} className="py-2 first:pt-0 last:pb-0 flex items-start justify-between gap-2">
                    <a
                      href={buildGmailMessageUrl(d.id, user?.email ?? undefined)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 min-w-0 block min-h-[44px]"
                    >
                      <div className="font-medium text-[var(--cadence-ink)] truncate">{d.subject}</div>
                      <div className="text-[11px] text-[var(--cadence-ink-soft)] truncate">{d.from}</div>
                    </a>
                    <span className="text-[11px] font-mono text-[var(--cadence-ink-soft)] uppercase">
                      {d.senderCategory?.replace('_', ' ') || 'College'}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          );
        })()}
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
