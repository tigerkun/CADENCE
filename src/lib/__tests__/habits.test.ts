import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeHabitStreak,
  computeOverallHabitSummary,
  createDefaultHabits,
  evaluateEveningHabitNudge,
  getRecentLocalDates,
  isWithinQuietHours,
  toggleHabitDate,
  getStreakState,
  computeWeeklyHabitCells,
  milestonesAchieved,
  nextMilestone,
  applyFreezeIfNeeded,
  computeHabitHeatmap,
} from '../habits';
import { SCHEMA_VERSION, type DailyHabit } from '../../types/cadence';

describe('Daily Habits & Progress Streaks', () => {
  it('seeds core student habits including Homework and Gym', () => {
    const defaults = createDefaultHabits('u1', '2026-11-30T00:00:00.000Z');
    const titles = defaults.map((h) => h.title);
    assert.ok(titles.includes('Homework'));
    assert.ok(titles.includes('Gym'));
    assert.ok(defaults.every((h) => h.completedDates.length === 0 && h.ownerId === 'u1'));
  });

  it('computes current streak, yesterday-alive streak, best streak, and 7-day count accurately', () => {
    // Completed 3 consecutive days up to today
    const active = computeHabitStreak(['2026-11-28', '2026-11-29', '2026-11-30'], '2026-11-30');
    assert.equal(active.completedToday, true);
    assert.equal(active.currentStreak, 3);
    assert.equal(active.bestStreak, 3);
    assert.equal(active.last7Count, 3);

    // Completed yesterday & day before, not yet today -> streak stays alive at 2
    const pendingToday = computeHabitStreak(['2026-11-28', '2026-11-29'], '2026-11-30');
    assert.equal(pendingToday.completedToday, false);
    assert.equal(pendingToday.currentStreak, 2);
    assert.equal(pendingToday.bestStreak, 2);

    // Missed yesterday -> current streak resets to 0, best streak preserved from earlier run
    const broken = computeHabitStreak(
      ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-27'],
      '2026-11-30'
    );
    assert.equal(broken.currentStreak, 0);
    assert.equal(broken.bestStreak, 4);
    assert.equal(broken.last7Count, 1);
  });

  it('toggles dates idempotently, sorts ascending, deduplicates, and ignores impossible dates', () => {
    const habit: DailyHabit = {
      ownerId: 'u1',
      id: 'habit_homework',
      title: 'Homework',
      category: 'academic',
      completedDates: ['2026-11-30', '2026-11-28', '2026-11-28'],
      createdAtUtc: '2026-11-01T00:00:00.000Z',
      updatedAtUtc: '2026-11-30T00:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    };

    const added = toggleHabitDate(habit, '2026-11-29', '2026-11-30T10:00:00.000Z');
    assert.deepEqual(added.completedDates, ['2026-11-28', '2026-11-29', '2026-11-30']);

    const removed = toggleHabitDate(added, '2026-11-29', '2026-11-30T10:01:00.000Z');
    assert.deepEqual(removed.completedDates, ['2026-11-28', '2026-11-30']);

    const invalidIgnored = toggleHabitDate(removed, '2026-02-31', '2026-11-30T10:02:00.000Z');
    assert.deepEqual(invalidIgnored.completedDates, ['2026-11-28', '2026-11-30']);
  });

  it('computes overall all-habits completion percentage and all-done streak across Homework & Gym', () => {
    const habits: DailyHabit[] = [
      {
        ownerId: 'u1',
        id: 'habit_homework',
        title: 'Homework',
        category: 'academic',
        completedDates: ['2026-11-28', '2026-11-29', '2026-11-30'],
        createdAtUtc: '2026-11-01T00:00:00.000Z',
        updatedAtUtc: '2026-11-30T00:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
      {
        ownerId: 'u1',
        id: 'habit_gym',
        title: 'Gym',
        category: 'fitness',
        completedDates: ['2026-11-29', '2026-11-30'],
        createdAtUtc: '2026-11-01T00:00:00.000Z',
        updatedAtUtc: '2026-11-30T00:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    const summary = computeOverallHabitSummary(habits, '2026-11-30');
    assert.equal(summary.totalHabits, 2);
    assert.equal(summary.completedTodayCount, 2);
    assert.equal(summary.completionPctToday, 100);
    assert.equal(summary.allDoneStreak, 2); // Both done on Nov 29 & Nov 30
    assert.equal(summary.bestSingleHabitStreak, 3);
    assert.equal(summary.activeDaysLast7, 3);

    const recent = getRecentLocalDates('2026-11-30', 7);
    assert.equal(recent.length, 7);
    assert.equal(recent[0].dateLocal, '2026-11-24');
    assert.equal(recent[6].dateLocal, '2026-11-30');
    assert.equal(recent[6].isToday, true);
  });

  it('evaluates 8:00 PM evening habit nudge for unchecked Homework and Gym goals', () => {
    const habits = createDefaultHabits('u1', '2026-11-30T00:00:00.000Z');

    // Before 8:00 PM -> does not nudge
    const beforeEight = evaluateEveningHabitNudge({
      enabled: true,
      habits,
      dateLocal: '2026-11-30',
      nowTimeLocal: '19:59',
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00',
    });
    assert.equal(beforeEight.shouldNudge, false);
    assert.equal(beforeEight.pendingHabits.length, 2);

    // At 8:00 PM -> nudges for both Homework and Gym
    const atEight = evaluateEveningHabitNudge({
      enabled: true,
      habits,
      dateLocal: '2026-11-30',
      nowTimeLocal: '20:00',
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00',
    });
    assert.equal(atEight.shouldNudge, true);
    assert.match(atEight.body, /Homework or Gym/);

    // Once Homework is checked off, only nudges for Gym
    const homeworkDone = habits.map((h) =>
      h.id === 'habit_homework' ? toggleHabitDate(h, '2026-11-30') : h
    );
    const onlyGymLeft = evaluateEveningHabitNudge({
      enabled: true,
      habits: homeworkDone,
      dateLocal: '2026-11-30',
      nowTimeLocal: '20:30',
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00',
    });
    assert.equal(onlyGymLeft.shouldNudge, true);
    assert.equal(onlyGymLeft.pendingHabits.length, 1);
    assert.equal(onlyGymLeft.pendingHabits[0].title, 'Gym');

    // Once both Homework and Gym are checked off -> silent
    const bothDone = homeworkDone.map((h) =>
      h.id === 'habit_gym' ? toggleHabitDate(h, '2026-11-30') : h
    );
    const allClear = evaluateEveningHabitNudge({
      enabled: true,
      habits: bothDone,
      dateLocal: '2026-11-30',
      nowTimeLocal: '20:45',
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00',
    });
    assert.equal(allClear.shouldNudge, false);

    // Quiet hours silence the nudge (23:15 inside 23:00-07:00)
    assert.equal(isWithinQuietHours('23:15', '23:00', '07:00'), true);
    assert.equal(isWithinQuietHours('20:15', '23:00', '07:00'), false);
    const duringQuiet = evaluateEveningHabitNudge({
      enabled: true,
      habits,
      dateLocal: '2026-11-30',
      nowTimeLocal: '23:15',
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00',
    });
    assert.equal(duringQuiet.shouldNudge, false);

    // Disabled or dismissed today -> silent
    assert.equal(
      evaluateEveningHabitNudge({
        enabled: false,
        habits,
        dateLocal: '2026-11-30',
        nowTimeLocal: '20:15',
      }).shouldNudge,
      false
    );
    assert.equal(
      evaluateEveningHabitNudge({
        enabled: true,
        habits,
        dateLocal: '2026-11-30',
        nowTimeLocal: '20:15',
        dismissedDateLocal: '2026-11-30',
      }).shouldNudge,
      false
    );
  });

  describe('streak state, milestones, weekly cells & freeze', () => {
    const baseHabits: DailyHabit[] = [
      {
        ownerId: 'u1',
        id: 'habit_homework',
        title: 'Homework',
        category: 'academic',
        completedDates: ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'],
        createdAtUtc: '2026-11-01T00:00:00.000Z',
        updatedAtUtc: '2026-11-30T00:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    const summaryFor = (completedToday: boolean) => {
      const dates = completedToday
        ? [...baseHabits[0].completedDates]
        : baseHabits[0].completedDates.filter((d) => d !== '2026-11-30');
      return computeOverallHabitSummary(
        [{ ...baseHabits[0], completedDates: dates }],
        '2026-11-30'
      );
    };

    it('getStreakState: active when all done today', () => {
      const activeSummary = computeOverallHabitSummary(
        [{ ...baseHabits[0], completedDates: ['2026-11-30'] }],
        '2026-11-30'
      );
      assert.equal(getStreakState(activeSummary, '2026-11-30'), 'active');
    });

    it('getStreakState: at_risk when yesterday done but today not', () => {
      assert.equal(getStreakState(summaryFor(false), '2026-11-30'), 'at_risk');
    });

    it('getStreakState: broken when nothing done recently', () => {
      const broken = computeOverallHabitSummary(
        [{ ...baseHabits[0], completedDates: [] }],
        '2026-11-30'
      );
      assert.equal(getStreakState(broken, '2026-11-30'), 'broken');
    });

    it('getStreakState: milestone when streak hits a milestone number', () => {
      const seven = computeOverallHabitSummary(
        [{ ...baseHabits[0], completedDates: ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'] }],
        '2026-11-30'
      );
      assert.equal(getStreakState(seven, '2026-11-30'), 'milestone');
    });

    it('milestonesAchieved and nextMilestone', () => {
      assert.deepEqual(milestonesAchieved(0), []);
      assert.deepEqual(milestonesAchieved(3), [3]);
      assert.deepEqual(milestonesAchieved(7), [3, 7]);
      assert.deepEqual(milestonesAchieved(100), [3, 7, 14, 30, 60, 100]);
      assert.equal(nextMilestone(2), 3);
      assert.equal(nextMilestone(3), 7);
      assert.equal(nextMilestone(365), null);
    });

    it('computeWeeklyHabitCells: 7 cells ending today, today last', () => {
      const cells = computeWeeklyHabitCells(baseHabits, '2026-11-30');
      assert.equal(cells.length, 7);
      assert.equal(cells[0].dateLocal, '2026-11-24');
      assert.equal(cells[6].dateLocal, '2026-11-30');
      assert.equal(cells[6].isToday, true);
      assert.equal(cells[6].status, 'filled');
      assert.equal(cells[0].status, 'filled');
    });

    it('computeWeeklyHabitCells: marks freeze day as ice-blue', () => {
      const cells = computeWeeklyHabitCells(baseHabits, '2026-11-30', ['2026-11-25']);
      const frozen = cells.find((c) => c.dateLocal === '2026-11-25');
      assert.equal(frozen?.status, 'freeze');
    });

    it('computeWeeklyHabitCells: partial day is half', () => {
      const habits: DailyHabit[] = [
        { ...baseHabits[0], completedDates: ['2026-11-24', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'] },
        {
          ownerId: 'u1', id: 'habit_gym', title: 'Gym', category: 'fitness',
          completedDates: ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'],
          createdAtUtc: '2026-11-01T00:00:00.000Z', updatedAtUtc: '2026-11-30T00:00:00.000Z', schemaVersion: SCHEMA_VERSION,
        },
      ];
      const cells = computeWeeklyHabitCells(habits, '2026-11-30');
      const partial = cells.find((c) => c.dateLocal === '2026-11-25');
      assert.equal(partial?.status, 'half');
      assert.equal(partial?.completedCount, 1);
      assert.equal(partial?.total, 2);
    });

    it('applyFreezeIfNeeded: consumes when at-risk and freeze available', () => {
      const stats = summaryFor(false);
      const decision = applyFreezeIfNeeded({ stats, todayLocal: '2026-11-30', freezeDates: [] });
      assert.equal(decision.shouldApply, true);
      assert.equal(decision.freezeDate, '2026-11-30');
      assert.equal(decision.reason, 'streak_saved');
    });

    it('applyFreezeIfNeeded: no freeze when already complete today', () => {
      const decision = applyFreezeIfNeeded({ stats: summaryFor(true), todayLocal: '2026-11-30', freezeDates: [] });
      assert.equal(decision.shouldApply, false);
      assert.equal(decision.reason, 'already_complete');
    });

    it('applyFreezeIfNeeded: 1 freeze per rolling 7 days', () => {
      const stats = summaryFor(false);
      const first = applyFreezeIfNeeded({ stats, todayLocal: '2026-11-30', freezeDates: ['2026-11-29'] });
      assert.equal(first.shouldApply, false);
      assert.equal(first.reason, 'no_freeze_available');
    });

    it('applyFreezeIfNeeded: does not consume when streak already broken', () => {
      const broken = computeOverallHabitSummary(
        [{ ...baseHabits[0], completedDates: [] }],
        '2026-11-30'
      );
      const decision = applyFreezeIfNeeded({ stats: broken, todayLocal: '2026-11-30', freezeDates: [] });
      assert.equal(decision.shouldApply, false);
      assert.equal(decision.reason, 'streak_already_broken');
    });
  });

  describe('habit heatmap', () => {
    const mkHabit = (id: string, dates: string[]): DailyHabit => ({
      ownerId: 'u1',
      id,
      title: id,
      category: 'personal',
      completedDates: dates,
      createdAtUtc: '2026-11-01T00:00:00.000Z',
      updatedAtUtc: '2026-11-30T00:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    });

    it('returns weeks*7 cells ending on todayLocal, oldest to newest', () => {
      const cells = computeHabitHeatmap([], '2026-11-30', 2);
      assert.equal(cells.length, 14);
      assert.equal(cells[0].dateLocal, '2026-11-17');
      assert.equal(cells[cells.length - 1].dateLocal, '2026-11-30');
      assert.ok(cells.every((c) => c.level === 0));
    });

    it('levels reflect fraction of habits completed per day', () => {
      const habits = [
        mkHabit('a', ['2026-11-30']),
        mkHabit('b', ['2026-11-30']),
        mkHabit('c', ['2026-11-29']),
      ];
      const cells = computeHabitHeatmap(habits, '2026-11-30', 1);
      const today = cells.find((c) => c.dateLocal === '2026-11-30');
      const yesterday = cells.find((c) => c.dateLocal === '2026-11-29');
      const older = cells.find((c) => c.dateLocal === '2026-11-28');
      assert.equal(today?.level, 2); // 2/3 habits -> >=50% but not all
      assert.equal(yesterday?.level, 1); // 1/3 -> <50%
      assert.equal(older?.level, 0);
    });

    it('level 3 requires ALL habits done that day', () => {
      const habits = [mkHabit('a', ['2026-11-30']), mkHabit('b', ['2026-11-30'])];
      const cells = computeHabitHeatmap(habits, '2026-11-30', 1);
      assert.equal(cells.find((c) => c.dateLocal === '2026-11-30')?.level, 3);
    });

    it('clamps weeks to a sane range', () => {
      assert.equal(computeHabitHeatmap([], '2026-11-30', 0).length, 7);
      assert.equal(computeHabitHeatmap([], '2026-11-30', 100).length, 26 * 7);
    });
  });
});
