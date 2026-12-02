import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Droplets,
  Dumbbell,
  ExternalLink,
  Mail,
  MapPin,
  Mic,
  RefreshCw,
  RotateCcw,
  Utensils,
} from 'lucide-react';
import {
  addDaysToLocalDate,
  buildMapsUrl,
  formatInr,
  formatTimeDisplay,
  formatUtcForDisplay,
  getLocalDateParts,
  localWallClockToUtcIso,
} from '../lib/dates';
import {
  FITNESS_DISCLAIMER,
  computeRecoverySummary,
  selectBestExercisesForDay,
} from '../lib/gymEngine';
import { partitionAndRankTasks } from '../lib/priority';
import { buildDailyTimeline, computeLiveBanner } from '../lib/timeline';
import { useCadence } from '../services/store';
import { DEFAULT_GYM_EQUIPMENT, type AttendanceStatus } from '../types/cadence';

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
    dailyMetrics,
    calendarEvents,
    emailDigest,
    syncStatus,
    signInWithGoogle,
    syncGoogleWorkspace,
    setAttendanceStatus,
    saveTask,
    markTaskOpened,
    saveDailyMetric,
    linkCalendarEventToCourse,
    startWorkout,
    clearSampleData,
    showToast,
  } = useCadence();

  const [now, setNow] = useState(() => new Date());
  const [dayOffset, setDayOffset] = useState<0 | 1>(0);
  const [staleOpen, setStaleOpen] = useState(false);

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

  const { activeRanked, staleOverdue } = useMemo(() => partitionAndRankTasks(tasks, now), [tasks, now]);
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
        return { event: e, startUtc, startMs: Date.parse(startUtc) };
      })
      .filter((x) => !Number.isNaN(x.startMs) && x.startMs >= nowMs - 2 * 3600 * 1000)
      .sort((a, b) => a.startMs - b.startMs);
  }, [academicEvents, now, profile.timeZone]);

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

  const hasSampleData = useMemo(
    () => courses.some((c) => c.isSample) || tasks.some((t) => t.isSample),
    [courses, tasks]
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
    if (st.state === 'ok' && st.lastSyncedAtUtc) {
      const mins = Math.max(0, Math.round((now.getTime() - Date.parse(st.lastSyncedAtUtc)) / 60000));
      return `${label}: ${mins === 0 ? 'just now' : `${mins}m ago`}`;
    }
    if (st.state === 'error') return `${label}: error`;
    return `${label}: not connected`;
  };

  const isAnySyncing =
    syncStatus.calendar.state === 'syncing' ||
    syncStatus.classroom.state === 'syncing' ||
    syncStatus.gmail.state === 'syncing';

  const dateHeadline = useMemo(() => {
    const dt = dayOffset === 0 ? now : new Date(now.getTime() + 86400 * 1000);
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: profile.timeZone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(dt);
  }, [dayOffset, now, profile.timeZone]);

  return (
    <div className="space-y-5">
      {/* Reconnect Google Banner when in-memory OAuth token expired (B4, P4) */}
      {tokenExpiredNotice && (
        <div className="rounded-xl bg-[#FEF3C7] dark:bg-[#451A03] border border-[#F59E0B]/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm text-[#B45309] dark:text-[#FBBF24]">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Google session expired on reload. Reconnect to refresh Calendar, Classroom &amp; Gmail.</span>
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

      {/* Sample data quiet banner (L10) */}
      {hasSampleData && (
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
      )}

      {/* Top Live Countdown / Leave-Now Hero Strip */}
      <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-medium text-[#6B7280] dark:text-[#94A3B8]">
              {dateHeadline} · {profile.timeZone}
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#111827] dark:text-[#F1F5F9]">
              {liveBanner.headline}
            </h1>
            <p className="text-sm text-[#4B5563] dark:text-[#94A3B8]">{liveBanner.detail}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {'mapsQuery' in liveBanner && liveBanner.mapsQuery && (
              <a
                href={buildMapsUrl(liveBanner.mapsQuery)}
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
            {hasGoogleToken ? (
              <button
                type="button"
                disabled={isAnySyncing}
                onClick={() => void syncGoogleWorkspace()}
                className="ml-1 min-h-[36px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1 font-medium"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isAnySyncing ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            ) : !user ? (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void signInWithGoogle()}
                className="ml-1 font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
              >
                Connect Google
              </button>
            ) : null}
          </div>
        </div>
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
          ) : (
            <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
              {timelineData.items.map((item) => {
                const isCancelled = item.attendanceStatus === 'cancelled';

                return (
                  <div
                    key={item.id}
                    className={`px-5 py-4 flex flex-col sm:flex-row sm:items-start gap-3 sm:gap-4 transition-colors ${
                      isCancelled ? 'opacity-60' : ''
                    }`}
                  >
                    {/* Time Rail */}
                    <div className="sm:w-28 shrink-0 flex sm:flex-col items-baseline gap-2 sm:gap-0.5">
                      <span className="font-mono text-sm font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                        {formatTimeDisplay(item.startLocal)}
                      </span>
                      <span className="font-mono text-xs tabular-nums text-[#6B7280] dark:text-[#64748B]">
                        {formatTimeDisplay(item.endLocal)}
                      </span>
                    </div>

                    {/* Content */}
                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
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
                                <span className="font-mono text-[#6B7280] dark:text-[#64748B]">Sample</span>
                              </>
                            )}
                          </div>
                        </div>

                        {item.mapsQuery && (
                          <a
                            href={buildMapsUrl(item.mapsQuery)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1 shrink-0"
                            title="Open location in Google Maps"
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
                              className="min-h-[36px] px-2 rounded-lg text-xs text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F1F5F9] inline-flex items-center gap-1"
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
                );
              })}
            </div>
          )}
        </section>

        {/* RIGHT COLUMN (5/12): Assignments Summary, Exam Countdown, Email Digest, Health & Spend */}
        <div className="lg:col-span-5 space-y-5">
          {/* Today's Assignments Summary (Exact Priority Score + Visible Why Line L1) */}
          <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E4E7EF] dark:border-[#262B38] flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#111827] dark:text-[#F1F5F9]">
                  Today’s Assignments
                </h2>
                <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  {activeRanked.length} active · Ranked by exact 50/30/20 score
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
                          <span>{course ? course.code : task.subjectLabel || 'General'}</span>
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
                              <span className="font-mono text-[#6B7280]">Sample</span>
                            </>
                          )}
                        </div>

                        {/* L1: Visible transparent "why" line */}
                        <p className="text-[11px] font-mono text-[#6B7280] dark:text-[#64748B] leading-snug">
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
                          <div className="text-[#6B7280]">{priority.urgencyLabel}</div>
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
                        {ex.mapsQuery && (
                          <a
                            href={buildMapsUrl(ex.mapsQuery)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[11px] text-[#2563EB] dark:text-[#60A5FA] hover:underline inline-flex items-center gap-0.5"
                          >
                            <span>Maps</span>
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

          {/* College Email Digest Preview (Pull-Only, S2) */}
          <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
                <Mail className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
                <span>College Email Digest</span>
              </h2>
              <button
                type="button"
                onClick={() => onNavigateTab('life', 'email')}
                className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
              >
                Open Digest
              </button>
            </div>
            {emailDigest.length === 0 ? (
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                {hasGoogleToken
                  ? 'No recent emails from your whitelisted college domains or professors.'
                  : 'Connect Google to pull whitelisted college & professor announcements (pull-only, bodies never stored).'}
              </p>
            ) : (
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                {emailDigest.slice(0, 3).map((em) => (
                  <button
                    key={em.id}
                    type="button"
                    onClick={() => onNavigateTab('life', 'email')}
                    className="w-full text-left py-2.5 first:pt-0 last:pb-0 hover:opacity-80"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-[#6B7280] dark:text-[#94A3B8]">
                      <span className="truncate font-medium text-[#111827] dark:text-[#F1F5F9]">
                        {em.senderCategory} · {em.from.split('<')[0].trim()}
                      </span>
                      {!em.opened && (
                        <span className="font-semibold text-[#2563EB] dark:text-[#60A5FA] shrink-0">New</span>
                      )}
                    </div>
                    <div className="text-xs font-medium text-[#111827] dark:text-[#F1F5F9] truncate mt-0.5">
                      {em.subject}
                    </div>
                    <div className="text-xs text-[#6B7280] dark:text-[#94A3B8] line-clamp-1">
                      {em.snippet}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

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
            <p className="text-[11px] text-[#6B7280] dark:text-[#64748B]">{FITNESS_DISCLAIMER}</p>
          </section>

          {/* Recovery & Today's Spend Card (14-Day Personal Baseline) */}
          <section
            data-testid="today-recovery-card"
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
                  {recoverySummary.sleep.avg14d !== null ? `14d avg ${recoverySummary.sleep.avg14d}h` : 'Building baseline'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="text-[#6B7280] dark:text-[#94A3B8]">Steps vs 14d avg</div>
                <div className="font-mono text-sm font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                  {todayMetric?.steps !== undefined ? todayMetric.steps.toLocaleString('en-IN') : '—'}
                </div>
                <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                  {recoverySummary.steps.avg14d !== null ? `14d avg ${recoverySummary.steps.avg14d.toLocaleString('en-IN')}` : 'Building baseline'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="text-[#6B7280] dark:text-[#94A3B8]">Resting HR</div>
                <div className="font-mono text-sm font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                  {todayMetric?.restingHeartRateBpm !== undefined ? `${todayMetric.restingHeartRateBpm} bpm` : '—'}
                </div>
                <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                  {recoverySummary.restingHr.avg14d !== null ? `14d avg ${recoverySummary.restingHr.avg14d} bpm` : 'Building baseline'}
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
            <p className="text-[11px] text-[#6B7280] dark:text-[#64748B] flex items-center justify-between gap-2 pt-1 border-t border-[#E4E7EF] dark:border-[#262B38]">
              <span>{recoverySummary.disclaimer}</span>
              <span className="inline-flex items-center gap-1 shrink-0">
                <Clock className="w-3 h-3" />
                <span>Calendar alerts for closed-app reminders</span>
              </span>
            </p>
          </section>
        </div>
      </div>
    </div>
  );
};
