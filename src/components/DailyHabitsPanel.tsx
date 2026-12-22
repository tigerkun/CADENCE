import React, { useMemo, useState } from 'react';
import {
  Bell,
  BellOff,
  BookOpen,
  Check,
  CheckCheck,
  Dumbbell,
  Flame,
  HeartPulse,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { getLocalDateParts } from '../lib/dates';
import {
  computeHabitStreak,
  computeOverallHabitSummary,
  DEFAULT_HABIT_NUDGE_TIME_LOCAL,
  getRecentLocalDates,
  getUncheckedCoreHabitsForDate,
  HABIT_CATEGORY_LABELS,
  STARTER_HABIT_TEMPLATES,
} from '../lib/habits';
import { useCadence } from '../services/store';
import { SCHEMA_VERSION, type DailyHabit, type HabitCategory } from '../types/cadence';

interface DailyHabitsPanelProps {
  todayLocal: string;
}

const CATEGORY_ORDER: Array<'all' | HabitCategory> = [
  'all',
  'academic',
  'fitness',
  'wellness',
  'personal',
];

function CategoryIcon({ category, className }: { category: HabitCategory; className?: string }) {
  switch (category) {
    case 'academic':
      return <BookOpen className={className} />;
    case 'fitness':
      return <Dumbbell className={className} />;
    case 'wellness':
      return <HeartPulse className={className} />;
    default:
      return <Sparkles className={className} />;
  }
}

export const DailyHabitsPanel: React.FC<DailyHabitsPanelProps> = ({ todayLocal }) => {
  const {
    profile,
    habits,
    tasks,
    workoutLogs,
    dailyMetrics,
    updateProfile,
    saveHabit,
    toggleHabitCompletion,
    setAllHabitsForDate,
    deleteHabit,
    showToast,
  } = useCadence();

  const nudgeEnabled = Boolean(profile.notifications.habitsEveningNudge);

  const uncheckedCoreHabits = useMemo(
    () => getUncheckedCoreHabitsForDate(habits, todayLocal),
    [habits, todayLocal]
  );

  const handleToggleEveningNudge = async () => {
    const nextEnabled = !nudgeEnabled;
    await updateProfile({
      notifications: {
        ...profile.notifications,
        habitsEveningNudge: nextEnabled,
        habitsNudgeTimeLocal: profile.notifications.habitsNudgeTimeLocal || DEFAULT_HABIT_NUDGE_TIME_LOCAL,
      },
    });
    showToast(
      nextEnabled
        ? '8:00 PM in-app habit banner enabled (can be turned off here or in Settings).'
        : '8:00 PM in-app habit banner turned off.'
    );
  };

  const handlePreviewNudge = () => {
    const pendingNames = uncheckedCoreHabits.map((h) => h.title);
    const message =
      pendingNames.length > 0
        ? `8:00 PM In-App Check-In: You haven't checked off ${pendingNames.join(' or ')} yet today.`
        : '8:00 PM In-App Check-In: Homework & Gym are already checked off — nice work!';
    showToast(message);
  };

  const [categoryFilter, setCategoryFilter] = useState<'all' | HabitCategory>('all');
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState<HabitCategory>('academic');

  const recentDays = useMemo(() => getRecentLocalDates(todayLocal, 7), [todayLocal]);
  const summary = useMemo(() => computeOverallHabitSummary(habits, todayLocal), [habits, todayLocal]);

  // Live context signals from existing student data (Homework tasks, Gym workouts, Sleep)
  const homeworkSignal = useMemo(() => {
    const activeTasks = tasks.filter((t) => !t.archived);
    const doneToday = activeTasks.filter(
      (t) =>
        t.completed &&
        t.updatedAtUtc &&
        getLocalDateParts(new Date(t.updatedAtUtc), profile.timeZone).dateLocal === todayLocal
    ).length;
    const openCount = activeTasks.filter((t) => !t.completed).length;
    return { doneToday, openCount };
  }, [profile.timeZone, tasks, todayLocal]);

  const todayWorkout = useMemo(
    () => workoutLogs.find((w) => w.dateLocal === todayLocal) ?? null,
    [todayLocal, workoutLogs]
  );

  const todayMetric = useMemo(
    () => dailyMetrics.find((m) => m.dateLocal === todayLocal) ?? null,
    [dailyMetrics, todayLocal]
  );

  const filteredHabits = useMemo(() => {
    if (categoryFilter === 'all') return habits;
    return habits.filter((h) => h.category === categoryFilter);
  }, [categoryFilter, habits]);

  const missingStarters = useMemo(() => {
    const existingIds = new Set(habits.map((h) => h.id));
    const existingLowerTitles = new Set(habits.map((h) => h.title.trim().toLowerCase()));
    return STARTER_HABIT_TEMPLATES.filter(
      (tpl) => !existingIds.has(tpl.id) && !existingLowerTitles.has(tpl.title.toLowerCase())
    );
  }, [habits]);

  const allDoneToday = summary.totalHabits > 0 && summary.completedTodayCount === summary.totalHabits;

  const handleAddHabit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    if (trimmed.length > 80) {
      showToast('Habit title must be 80 characters or fewer.');
      return;
    }
    const nowIso = new Date().toISOString();
    const nextHabit: DailyHabit = {
      ownerId: profile.ownerId,
      id: `habit_${Date.now()}`,
      title: trimmed,
      category: newCategory,
      completedDates: [],
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    };
    await saveHabit(nextHabit);
    setNewTitle('');
    showToast(`Added "${trimmed}" to daily habits.`);
  };

  const handleRestoreStarter = async (tpl: (typeof STARTER_HABIT_TEMPLATES)[number]) => {
    const nowIso = new Date().toISOString();
    await saveHabit({
      ownerId: profile.ownerId,
      id: tpl.id,
      title: tpl.title,
      category: tpl.category,
      completedDates: [],
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    });
    showToast(`Added "${tpl.title}" habit.`);
  };

  const handleToggleAllToday = async () => {
    if (habits.length === 0) return;
    const targetState = !allDoneToday;
    await setAllHabitsForDate(todayLocal, targetState);
    showToast(
      targetState
        ? 'Checked off all habits for today.'
        : 'Cleared today’s habit check-offs.'
    );
  };

  const getLiveContextHint = (habit: DailyHabit): string | null => {
    const lower = habit.title.toLowerCase();
    if (habit.id === 'habit_homework' || lower.includes('homework')) {
      if (homeworkSignal.doneToday > 0) {
        return `${homeworkSignal.doneToday} task${homeworkSignal.doneToday === 1 ? '' : 's'} finished today · ${homeworkSignal.openCount} open`;
      }
      if (homeworkSignal.openCount > 0) {
        return `${homeworkSignal.openCount} open task${homeworkSignal.openCount === 1 ? '' : 's'} in Tasks`;
      }
      return 'All tasks clear';
    }
    if (habit.id === 'habit_gym' || lower.includes('gym') || lower.includes('workout')) {
      if (todayWorkout) {
        return `${todayWorkout.focusTitle} logged today`;
      }
      return 'No gym session logged today yet';
    }
    if (habit.id === 'habit_sleep' || lower.includes('sleep')) {
      if (todayMetric?.sleepHours !== undefined) {
        return `${todayMetric.sleepHours}h logged today`;
      }
    }
    return null;
  };

  return (
    <div className="space-y-5">
      {/* 1. Today's Progress & Streak Summary Card */}
      <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
              Daily Habit Check-In · {todayLocal}
            </div>
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-2xl font-bold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                {summary.completedTodayCount} / {summary.totalHabits}
              </span>
              <span className="text-xs font-medium text-[#6B7280] dark:text-[#94A3B8]">
                completed today ({summary.completionPctToday}%)
              </span>
            </div>
          </div>

          <button
            type="button"
            disabled={habits.length === 0}
            onClick={() => void handleToggleAllToday()}
            className={`min-h-[44px] px-4 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-40 ${
              allDoneToday
                ? 'border border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]'
                : 'bg-[#2563EB] text-white hover:bg-[#1D4ED8]'
            }`}
          >
            {allDoneToday ? (
              <>
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear Today</span>
              </>
            ) : (
              <>
                <CheckCheck className="w-4 h-4" />
                <span>Check All Today</span>
              </>
            )}
          </button>
        </div>

        {/* Clean Progress Bar */}
        <div className="h-2 rounded-full bg-[#ECEFF5] dark:bg-[#0D0F14] overflow-hidden">
          <div
            className={`cadence-bar-fill h-full transition-all duration-300 ${
              allDoneToday ? 'bg-[#15803D] dark:bg-[#34D399]' : 'bg-[#2563EB] dark:bg-[#60A5FA]'
            }`}
            style={{ width: `${summary.completionPctToday}%` }}
          />
        </div>

        {/* Simple Progress Streaks Strip */}
        <div className="grid grid-cols-3 gap-3 pt-1">
          <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3.5 py-2.5">
            <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">All-Done Streak</div>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-lg font-bold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
              <Flame
                className={`w-4 h-4 ${
                  summary.allDoneStreak > 0
                    ? 'text-[#B45309] dark:text-[#FBBF24]'
                    : 'text-[#9CA3AF] dark:text-[#4B5563]'
                }`}
              />
              <span>{summary.allDoneStreak}d</span>
            </div>
          </div>

          <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3.5 py-2.5">
            <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">Top Active Streak</div>
            <div className="mt-0.5 font-mono text-lg font-bold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
              {summary.bestSingleHabitStreak}d
            </div>
          </div>

          <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3.5 py-2.5">
            <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">Active Days (7d)</div>
            <div className="mt-0.5 font-mono text-lg font-bold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
              {summary.activeDaysLast7} / 7
            </div>
          </div>
        </div>

        {/* Simple 8:00 PM Daily Habit Nudge Toggle */}
        <div className="pt-3 border-t border-[#E4E7EF] dark:border-[#262B38] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                nudgeEnabled
                  ? 'bg-[#EFF6FF] dark:bg-[#1E3A8A]/35 text-[#2563EB] dark:text-[#60A5FA]'
                  : 'bg-[#F6F7FA] dark:bg-[#0D0F14] text-[#6B7280] dark:text-[#94A3B8]'
              }`}
            >
              {nudgeEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="text-xs font-semibold text-[#111827] dark:text-[#F1F5F9]">
                8:00 PM Homework &amp; Gym In-App Banner
              </div>
              <div className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                {nudgeEnabled ? (
                  uncheckedCoreHabits.length === 0 ? (
                    <span className="text-[#15803D] dark:text-[#34D399]">
                      Active (in-app banner only) · Homework &amp; Gym already checked off for today
                    </span>
                  ) : (
                    <span>
                      Active · Shows an in-app banner at 8:00 PM ({profile.timeZone}) while Cadence is open if{' '}
                      {uncheckedCoreHabits.map((h) => h.title).join(' or ')} is unchecked (no closed-app push alerts)
                    </span>
                  )
                ) : (
                  'Show an in-app banner at 8:00 PM when Cadence is open if Homework or Gym is still unchecked (does not send closed-app alerts; also controllable in Settings).'
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {nudgeEnabled && (
              <button
                type="button"
                onClick={handlePreviewNudge}
                className="min-h-[44px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
              >
                Test Nudge
              </button>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={nudgeEnabled}
              aria-label="Toggle 8:00 PM daily habit nudge for Homework and Gym"
              onClick={() => void handleToggleEveningNudge()}
              className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors before:absolute before:-inset-2 before:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB] ${
                nudgeEnabled
                  ? 'bg-[#2563EB] dark:bg-[#3B82F6]'
                  : 'bg-[#D1D5DB] dark:bg-[#334155]'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                  nudgeEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>
      </section>

      {/* 2. Category Filter + Checklist */}
      <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E4E7EF] dark:border-[#262B38] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter habits by category">
            {CATEGORY_ORDER.map((cat) => {
              const count =
                cat === 'all' ? habits.length : habits.filter((h) => h.category === cat).length;
              const active = categoryFilter === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategoryFilter(cat)}
                  className={`min-h-[44px] px-3 rounded-lg text-xs font-medium transition-colors ${
                    active
                      ? 'bg-[#111827] dark:bg-[#F1F5F9] text-white dark:text-[#0D0F14]'
                      : 'text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]'
                  }`}
                >
                  {cat === 'all' ? 'All' : HABIT_CATEGORY_LABELS[cat]} ({count})
                </button>
              );
            })}
          </div>
          <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
            Tap a habit to check off today, or tap any day in the 7-day strip
          </div>
        </div>

        {filteredHabits.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <div className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
              No habits in this category yet
            </div>
            <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
              Add a custom habit below or restore a starter habit like Homework or Gym.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
            {filteredHabits.map((habit) => {
              const stats = computeHabitStreak(habit.completedDates, todayLocal);
              const hint = getLiveContextHint(habit);
              const dateSet = new Set(habit.completedDates);

              return (
                <div
                  key={habit.id}
                  className="px-4 sm:px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-3.5"
                >
                  {/* Left: 1-Tap Check-off + Title + Streak Meta */}
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => void toggleHabitCompletion(habit.id, todayLocal)}
                      aria-pressed={stats.completedToday}
                      aria-label={
                        stats.completedToday
                          ? `Uncheck ${habit.title} for today`
                          : `Check off ${habit.title} for today`
                      }
                      className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${
                        stats.completedToday
                          ? 'bg-[#15803D] border-[#15803D] text-white dark:bg-[#059669] dark:border-[#059669]'
                          : 'bg-[#F6F7FA] dark:bg-[#0D0F14] border-[#D1D5DB] dark:border-[#334155] text-transparent hover:border-[#2563EB] dark:hover:border-[#60A5FA]'
                      }`}
                    >
                      <Check className={`w-5 h-5 ${stats.completedToday ? 'cadence-pop' : ''}`} />
                    </button>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-sm font-semibold ${
                            stats.completedToday
                              ? 'text-[#15803D] dark:text-[#34D399]'
                              : 'text-[#111827] dark:text-[#F1F5F9]'
                          }`}
                        >
                          {habit.title}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                          <CategoryIcon category={habit.category} className="w-3 h-3" />
                          <span>{HABIT_CATEGORY_LABELS[habit.category]}</span>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#6B7280] dark:text-[#94A3B8]">
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums font-medium text-[#111827] dark:text-[#F1F5F9]">
                          <Flame
                            className={`w-3.5 h-3.5 ${
                              stats.currentStreak > 0
                                ? 'text-[#B45309] dark:text-[#FBBF24]'
                                : 'text-[#9CA3AF] dark:text-[#4B5563]'
                            }`}
                          />
                          {stats.currentStreak}d streak
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">Best {stats.bestStreak}d</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{stats.last7Count}/7 this week</span>
                        {hint && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#4B5563] dark:text-[#94A3B8]">{hint}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: 7-Day Interactive Strip + Delete */}
                  <div className="flex items-center justify-between md:justify-end gap-2 pl-14 md:pl-0 shrink-0">
                    <div className="grid grid-cols-7 gap-1.5" aria-label={`Last 7 days for ${habit.title}`}>
                      {recentDays.map((day) => {
                        const checked = dateSet.has(day.dateLocal);
                        return (
                          <button
                            key={day.dateLocal}
                            type="button"
                            onClick={() => void toggleHabitCompletion(habit.id, day.dateLocal)}
                            aria-pressed={checked}
                            title={`${day.dayShort} (${day.dateLocal})`}
                            className={`relative w-10 min-h-[44px] rounded-lg border flex flex-col items-center justify-center gap-0.5 text-[10px] transition-colors before:absolute before:-inset-x-0.5 before:inset-y-0 before:content-[''] ${
                              checked
                                ? 'bg-[#15803D] border-[#15803D] text-white dark:bg-[#059669] dark:border-[#059669]'
                                : day.isToday
                                ? 'bg-[#EFF6FF] dark:bg-[#1E3A8A]/30 border-[#2563EB]/50 text-[#1D4ED8] dark:text-[#93C5FD]'
                                : 'bg-[#F6F7FA] dark:bg-[#0D0F14] border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#CBD5E1] hover:border-[#9CA3AF]'
                            }`}
                          >
                            <span className="sr-only">
                              {`${habit.title} on ${day.dayShort} ${day.dateLocal}: ${
                                checked ? 'completed' : 'not completed'
                              } `}
                            </span>
                            <span className="leading-none font-medium">{day.dayShort.slice(0, 1)}</span>
                            <span className="leading-none font-mono tabular-nums text-[9px]">
                              {day.dayNum}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        void deleteHabit(habit.id);
                        showToast(`Removed "${habit.title}" habit.`);
                      }}
                      className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[#6B7280] hover:text-[#B91C1C] hover:bg-[#FEE2E2]/50 dark:hover:bg-[#450A0A]/40 transition-colors"
                      aria-label={`Delete ${habit.title} habit`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Add Custom Habit Form + Starter Quick-Add */}
      <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
        <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
          Add a Daily Habit
        </h2>
        <form onSubmit={(e) => void handleAddHabit(e)} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            required
            maxLength={80}
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="e.g. LeetCode 1 problem, Review notes, 10k steps"
            aria-label="New habit title"
            className="flex-1 min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3.5 text-sm text-[#111827] dark:text-[#F1F5F9] placeholder:text-[#9CA3AF]"
          />
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value as HabitCategory)}
            aria-label="Habit category"
            className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-xs font-medium text-[#111827] dark:text-[#F1F5F9]"
          >
            <option value="academic">Academic</option>
            <option value="fitness">Fitness</option>
            <option value="wellness">Wellness</option>
            <option value="personal">Personal</option>
          </select>
          <button
            type="submit"
            className="min-h-[44px] px-5 rounded-xl bg-[#2563EB] text-white text-xs font-medium hover:bg-[#1D4ED8] inline-flex items-center justify-center gap-1.5 shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Add Habit</span>
          </button>
        </form>

        {missingStarters.length > 0 && (
          <div className="pt-1 flex flex-wrap items-center gap-2">
            <span className="text-xs text-[#6B7280] dark:text-[#94A3B8]">Quick add:</span>
            {missingStarters.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => void handleRestoreStarter(tpl)}
                className="min-h-[44px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
              >
                + {tpl.title}
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
