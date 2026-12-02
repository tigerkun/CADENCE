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
});
