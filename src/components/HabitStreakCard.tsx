import React, { useEffect, useMemo, useRef } from 'react';
import { Bell, Calendar, Flame } from 'lucide-react';
import confetti from 'canvas-confetti';
import { getLocalDateParts } from '../lib/dates';
import {
  DEFAULT_HABIT_NUDGE_TIME_LOCAL,
  applyFreezeIfNeeded,
  computeHabitStreak,
  computeOverallHabitSummary,
  computeWeeklyHabitCells,
  getStreakState,
  milestonesAchieved,
  nextMilestone,
  STREAK_MILESTONES,
  type OverallHabitSummary,
  type StreakState,
  type WeeklyHabitCell,
} from '../lib/habits';
import {
  computeCourseAttendance,
  computeCourseAttendanceStreak,
} from '../lib/attendance';
import { useCadence } from '../services/store';

interface HabitStreakCardProps {
  todayLocal: string;
  compact?: boolean;
}

interface StateColors {
  text: string;
  border: string;
  bg: string;
  circle: string;
  bar: string;
}

function stateColor(state: StreakState): StateColors {
  switch (state) {
    case 'active':
      return {
        text: 'text-[#15803D] dark:text-[#34D399]',
        border: 'border-[#15803D]/30 dark:border-[#34D399]/30',
        bg: 'bg-[#DCFCE7]/50 dark:bg-[#059669]/20',
        circle: 'bg-[#15803D] dark:bg-[#059669] text-white dark:text-white',
        bar: 'bg-[#15803D] dark:bg-[#34D399]',
      };
    case 'at_risk':
      return {
        text: 'text-[#B45309] dark:text-[#FBBF24]',
        border: 'border-[#B45309]/50 dark:border-[#FBBF24]/50',
        bg: 'bg-[#FEF3C7]/50 dark:bg-[#451A03]/30',
        circle: 'bg-[#B45309] dark:bg-[#FBBF24] text-white dark:text-[#78350F]',
        bar: 'bg-[#F59E0B] dark:bg-[#FB923C]',
      };
    case 'broken':
      return {
        text: 'text-[#6B7280] dark:text-[#94A3B8]',
        border: 'border-[#E4E7EF] dark:border-[#262B38]',
        bg: 'bg-[#F6F7FA] dark:bg-[#0D0F14]',
        circle: 'bg-[#9CA3AF] dark:bg-[#4B5563] text-white',
        bar: 'bg-[#E4E7EF] dark:bg-[#262B38]',
      };
    case 'milestone':
      return {
        text: 'text-[#7C3AED] dark:text-[#A78BFA]',
        border: 'border-[#7C3AED]/50 dark:border-[#A78BFA]/50',
        bg: 'bg-[#FAE8FF]/50 dark:bg-[#5B21B6]/20',
        circle: 'bg-[#7C3AED] dark:bg-[#A78BFA] text-white',
        bar: 'bg-[#A855F7] dark:bg-[#C084FC]',
      };
  }
}

function cellStatusClass(status: WeeklyHabitCell['status']): string {
  switch (status) {
    case 'filled': return 'bg-[#15803D] dark:bg-[#059669]';
    case 'half': return 'bg-[#FBBF24] dark:bg-[#B45309]/60';
    case 'freeze': return 'bg-[#BFDBFE] dark:bg-[#1E3A8A]/50';
    default: return 'bg-[#ECEFF5] dark:bg-[#0D0F14]';
  }
}

export const HabitStreakCard: React.FC<HabitStreakCardProps> = ({ todayLocal, compact = false }) => {
  const { profile, habits, consumeStreakFreeze, showToast, courses, academicTerm, academicEvents, dayOrderOverrides, attendanceLogs } = useCadence();
  const tz = profile.timeZone || 'Asia/Kolkata';
  const nowTimeLocal = getLocalDateParts(new Date(), tz).timeLocal;
  const nudgeTimeLocal = profile.notifications.habitsNudgeTimeLocal || DEFAULT_HABIT_NUDGE_TIME_LOCAL;

  const summary = useMemo(() => computeOverallHabitSummary(habits, todayLocal), [habits, todayLocal]);
  const state = useMemo(() => getStreakState(summary, todayLocal), [summary, todayLocal]);
  const colors = useMemo(() => stateColor(state), [state]);
  const freezeDates = profile.streakFreezeDates ?? [];
  const cells = useMemo(() => computeWeeklyHabitCells(habits, todayLocal, freezeDates), [
    habits,
    todayLocal,
    freezeDates,
  ]);
  const attendanceRows = useMemo(() => {
    if (courses.length === 0) return null;
    const mode = profile.attendanceMode;
    const defaultTarget = profile.defaultTargetAttendancePct ?? 75;
    return courses.map((c) => {
      const summary = computeCourseAttendance(
        c,
        academicTerm,
        attendanceLogs,
        mode,
        defaultTarget,
        academicEvents,
        dayOrderOverrides,
      );
      const streak = computeCourseAttendanceStreak({
        course: c,
        logs: attendanceLogs,
        todayLocal,
        academicEvents,
        term: academicTerm,
      });
      return { c, summary, streak };
    });
  }, [
    courses,
    academicTerm,
    attendanceLogs,
    academicEvents,
    dayOrderOverrides,
    profile.attendanceMode,
    profile.defaultTargetAttendancePct,
    todayLocal,
  ]);
  const achieved = useMemo(() => milestonesAchieved(summary.allDoneStreak), [summary.allDoneStreak]);
  const next = useMemo(() => nextMilestone(summary.allDoneStreak), [summary.allDoneStreak]);
  const todayFreeze = freezeDates.includes(todayLocal);

  const lastCelebrated = useRef<number | null>(null);
  const freezeConsumed = useRef<boolean>(false);

  useEffect(() => {
    if (
      state === 'milestone' &&
      summary.allDoneStreak > 0 &&
      lastCelebrated.current !== summary.allDoneStreak &&
      achieved.includes(summary.allDoneStreak)
    ) {
      lastCelebrated.current = summary.allDoneStreak;
      confetti({ particleCount: 140, spread: 80, origin: { y: 0.6 } });
      showToast(`🎉 ${summary.allDoneStreak}-day streak milestone!`);
    }
  }, [state, summary.allDoneStreak, achieved, showToast]);

  const freezeDecision = useMemo(
    () => applyFreezeIfNeeded({ stats: summary, todayLocal, freezeDates }),
    [summary, todayLocal, freezeDates]
  );

  const handleConsumeFreeze = async () => {
    if (!freezeDecision.shouldApply || freezeConsumed.current) return;
    freezeConsumed.current = true;
    await consumeStreakFreeze(todayLocal);
    showToast('🧊 Streak saved by Freeze.');
  };

  useEffect(() => {
    void handleConsumeFreeze();
  }, [handleConsumeFreeze]);

  const atRiskEvening =
    state === 'at_risk' && nowTimeLocal >= nudgeTimeLocal && !todayFreeze;

  const habitRows = useMemo(() => {
    if (compact) return null;
    return habits.map((h) => {
      const stats = computeHabitStreak(h.completedDates, todayLocal);
      return (
        <div
          key={h.id}
          className="flex items-center gap-3 px-4 py-2 text-sm border-b border-[#E4E7EF] dark:border-[#262B38] last:border-0"
        >
          <Flame className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24] shrink-0" />
          <span className="flex-1 min-w-0 truncate">{h.title}</span>
          <span className="font-mono text-[var(--cadence-ink)] tabular-nums">{stats.currentStreak}d</span>
          <span className="ml-auto text-[11px] text-[var(--cadence-ink-soft)]">{stats.last7Count}/7</span>
        </div>
      );
    });
  }, [habits, todayLocal, compact]);

  const progressPct = summary.totalHabits > 0 ? summary.completionPctToday : 0;

  return (
    <section
      className={`rounded-2xl cadence-panel border p-5 space-y-4 ${colors.border} ${colors.bg}`}
      data-testid="habit-streak-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${colors.circle}`}>
            <Flame className="w-5 h-5" />
          </div>
          <div className="min-w-0 space-y-0.5">
            <div className="text-eyebrow">Habit Streak</div>
            <div className="flex items-baseline gap-1">
              <span className={`font-mono text-3xl font-bold tabular-nums ${colors.text}`}>
                {summary.allDoneStreak}d
              </span>
              <span className="text-sm font-medium text-[var(--cadence-ink-soft)]">day streak</span>
            </div>
            <div className="text-xs text-[var(--cadence-ink-soft)]">
              {state === 'milestone'
                ? 'Milestone day — keep it going!'
                : state === 'at_risk'
                ? 'Yesterday complete. Finish today to keep the streak alive.'
                : state === 'broken'
                ? 'Streak broken. Start again today.'
                : 'Streak alive — keep it going.'}
            </div>
          </div>
        </div>

        {!compact && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-[var(--cadence-border)] text-[var(--cadence-accent-text)] hover:bg-[var(--cadence-bg-soft)]"
              aria-label="View habit details"
            >
              <Calendar className="w-4 h-4" />
            </button>
            {freezeDates.length > 0 && (
              <span className="text-xs font-medium text-[var(--cadence-ink-soft)]">
                🧊 {freezeDates.length}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Today's progress */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--cadence-ink-soft)] uppercase tracking-wider">
            Today's progress
          </span>
          <span className="text-xs font-mono tabular-nums text-[var(--cadence-ink)]">
            {summary.completedTodayCount} / {summary.totalHabits}
          </span>
        </div>
        <div className="h-2 rounded-full bg-[#ECEFF5] dark:bg-[#0D0F14] overflow-hidden border border-[var(--cadence-border)]/50">
          <div className={`cadence-bar-fill h-full transition-all duration-300 ${colors.bar}`} style={{ width: `${progressPct}%` }} />
        </div>
      </div>

      {atRiskEvening && (
        <div className="rounded-lg border border-[#B45309]/40 dark:border-[#FBBF24]/40 bg-[#FEF3C7]/40 dark:bg-[#451A03]/25 px-3 py-2 flex items-center gap-2">
          <Bell className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24]" />
          <span className="text-xs font-medium text-[#B45309] dark:text-[#FBBF24]">
            Finish today to keep your streak
          </span>
        </div>
      )}

      {!compact && habitRows && (
        <section className="space-y-1 border-t border-[var(--cadence-border)]/50 pt-3">
          <div className="text-eyebrow flex items-center gap-2">Per-habit streaks</div>
          {habitRows}
        </section>
      )}

      {!compact && (
        <section className="space-y-1 border-t border-[var(--cadence-border)]/50 pt-3">
          <div className="text-eyebrow">Last 7 days</div>
          <div className="grid grid-cols-7 gap-1">
            {cells.map((cell) => (
              <button
                key={cell.dateLocal}
                type="button"
                aria-pressed={cell.status === 'filled' || cell.status === 'half'}
                title={`${cell.dayShort} ${cell.dateLocal}: ${cell.status}`}
                className={`aspect-square rounded-lg flex flex-col items-center justify-center gap-0.5 text-[10px] ${cellStatusClass(cell.status)} ${cell.isToday ? 'ring-2 ring-[var(--cadence-accent)]' : ''}`}
              >
                <span className="font-medium">{cell.dayShort.slice(0, 1)}</span>
                <span className="leading-none font-mono text-[9px]">{cell.dayNum}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 text-[10px] text-[var(--cadence-ink-soft)]">
            <span className={`w-2 h-2 rounded-full ${cellStatusClass('filled')} shrink-0`} />
            <span>All done</span>
            <span className={`w-2 h-2 rounded-full ${cellStatusClass('half')} shrink-0`} />
            <span>Partial</span>
            <span className={`w-2 h-2 rounded-full ${cellStatusClass('freeze')} shrink-0`} />
            <span>Freeze</span>
          </div>
        </section>
      )}

      {/* Attendance summary row */}
      {!compact && attendanceRows && (
        <section className="space-y-1 border-t border-[var(--cadence-border)]/50 pt-3">
          <div className="text-eyebrow flex items-center gap-2">Attendance</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {attendanceRows.map(({ c, summary, streak }) => {
              const pct = summary.currentPct;
              const below = summary.status === 'below';
              return (
                <div
                  key={c.id}
                  className="rounded-xl border p-2 flex flex-col items-center gap-1"
                  style={{ borderColor: below ? '#B91C1C' : undefined }}
                >
                  <span className="text-[10px] font-medium text-[var(--cadence-ink-soft)] truncate" title={c.name}>
                    {c.name}
                  </span>
                  <span className={`font-mono text-xs font-bold tabular-nums ${below ? 'text-[#B91C1C]' : 'text-[var(--cadence-ink)]'}`}>
                    {pct}%
                  </span>
                  <span className="text-[10px] text-[var(--cadence-ink-soft)]">
                    {streak.currentStreak}d streak
                  </span>
                  {summary.mustAttendNext > 0 && (
                    <span className="text-[9px] text-[#B45309] dark:text-[#FBBF24]">
                      {summary.mustAttendNext} to target
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="border-t border-[var(--cadence-border)]/50 pt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--cadence-ink-soft)]">
        <div className="flex items-center gap-1.5">
          <span className={`w-3 h-3 rounded-full ${cellStatusClass('freeze')} shrink-0`} />
          <span>{freezeDates.length} streak freeze{freezeDates.length === 1 ? '' : 's'} used</span>
        </div>
        {!compact && next && (
          <span>
            Next milestone: {next}d ({achieved.length}/{STREAK_MILESTONES.length} achieved)
          </span>
        )}
      </div>
    </section>
  );
};
