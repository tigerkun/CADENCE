import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDayBundle,
  buildMonthGridDays,
  listTermMonths,
  shiftYearMonth,
} from '../calendarViewHelpers';
import {
  DEFAULT_CALENDAR_LAYER_PREFS,
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
  type Course,
  type DayOrderOverride,
  type MessSchedule,
  type TaskItem,
  type WorkoutLog,
} from '../../types/cadence';

describe('M1c: Calendar Grid, Term Months & Day Bundle Aggregation', () => {
  it('builds 35/42-cell month grids cleanly across Sunday-first and Monday-first starts, including leap Feb 2028', () => {
    const nov2026Sun = buildMonthGridDays(2026, 11, 0);
    assert.equal(nov2026Sun.length, 35); // Nov 1 2026 is Sunday, 30 days -> 35 cells
    assert.equal(nov2026Sun[0].dateLocal, '2026-11-01');
    assert.equal(nov2026Sun[0].inCurrentMonth, true);
    assert.equal(nov2026Sun[29].dateLocal, '2026-11-30');
    assert.equal(nov2026Sun[30].dateLocal, '2026-12-01');
    assert.equal(nov2026Sun[30].inCurrentMonth, false);

    const feb2028Mon = buildMonthGridDays(2028, 2, 1);
    const inMonth = feb2028Mon.filter((c) => c.inCurrentMonth);
    assert.equal(inMonth.length, 29); // Leap year!
    assert.equal(inMonth[28].dateLocal, '2028-02-29');

    assert.deepEqual(shiftYearMonth(2026, 12, 1), { year: 2027, month: 1 });
    assert.deepEqual(shiftYearMonth(2026, 1, -1), { year: 2025, month: 12 });
  });

  it('lists exact months spanning a semester across year boundaries', () => {
    const months = listTermMonths('2026-08-03', '2026-12-18');
    assert.equal(months.length, 5);
    assert.equal(months[0].shortLabel, 'Aug 2026');
    assert.equal(months[4].shortLabel, 'Dec 2026');

    const crossYear = listTermMonths('2026-11-15', '2027-02-10');
    assert.equal(crossYear.length, 4);
    assert.equal(crossYear[2].shortLabel, 'Jan 2027');
  });

  it('builds a unified Day Sheet bundle honoring day-order overrides, workoutLogs check marks, and layer toggles', () => {
    const term: AcademicTerm = {
      ownerId: 'u1',
      semesterStartDate: '2026-08-01',
      semesterEndDate: '2026-12-18',
      updatedAtUtc: '2026-11-29T00:00:00Z',
      schemaVersion: SCHEMA_VERSION,
    };
    const courses: Course[] = [
      {
        ownerId: 'u1',
        id: 'c_cs301',
        code: 'CS301',
        name: 'Algorithms',
        color: '#0F766E',
        scheduleBlocksById: {
          b_wed: { blockId: 'b_wed', dayOfWeek: 3, startLocal: '10:00', endLocal: '11:00' },
        },
        schemaVersion: SCHEMA_VERSION,
      },
    ];
    const overrides: DayOrderOverride[] = [
      {
        ownerId: 'u1',
        dateLocal: '2026-11-21', // Saturday follows Wednesday
        followsDayOfWeek: 3,
        label: 'Working Saturday follows Wednesday',
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        schemaVersion: SCHEMA_VERSION,
      },
    ];
    const events: AcademicEvent[] = [
      {
        ownerId: 'u1',
        id: 'ae_exam_1',
        type: 'exam',
        title: 'CS301 Quiz 2',
        startDate: '2026-11-21',
        endDate: '2026-11-21',
        allDay: false,
        startTimeLocal: '14:00',
        endTimeLocal: '15:00',
        room: 'LH-201',
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        schemaVersion: SCHEMA_VERSION,
      },
    ];
    const tasks: TaskItem[] = [
      {
        ownerId: 'u1',
        id: 't_1',
        title: 'Submit Graph Lab',
        source: 'voice',
        dueAtUtc: '2026-11-21T16:30:00.000Z', // 22:00 IST on 2026-11-21
        hasDueTime: true,
        effort: 'medium',
        completed: false,
        subtasksById: {},
        updatedAtUtc: '2026-11-20T00:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ];
    const workouts: WorkoutLog[] = [
      {
        ownerId: 'u1',
        id: '2026-11-21_1',
        dateLocal: '2026-11-21',
        sessionIndex: 1,
        dayOfWeek: 6,
        focusTitle: 'Pull Day',
        exercises: [{ exerciseId: 'ex_pullup', sets: 3, reps: '8', weightKg: 0, completedSets: 3 }],
        loggedAtUtc: '2026-11-21T12:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ];
    const mess: MessSchedule = {
      ownerId: 'u1',
      cycleWeeks: 1,
      cycleStartDate: '2026-08-03',
      offDates: [],
      days: {
        w0_d6: [
          {
            type: 'Lunch',
            startLocal: '12:30',
            endLocal: '14:00',
            items: ['Rajma Chawal'],
            proteinGrams: 18,
            reminderEnabled: false,
            reminderMinutesBefore: 15,
          },
        ],
      },
      schemaVersion: SCHEMA_VERSION,
    };

    const bundleDefault = buildDayBundle({
      dateLocal: '2026-11-21',
      courses,
      term,
      academicEvents: events,
      dayOrderOverrides: overrides,
      attendanceLogs: [],
      tasks,
      gymDays: [],
      workoutLogs: workouts,
      messSchedule: mess,
      googleCalendarEvents: [],
      layers: DEFAULT_CALENDAR_LAYER_PREFS, // meals: false by default
      now: new Date('2026-11-20T06:00:00.000Z'),
    });

    assert.equal(bundleDefault.classes.length, 1);
    assert.equal(bundleDefault.classes[0].isDayOrderOverride, true);
    assert.equal(bundleDefault.examEvents.length, 1);
    assert.equal(bundleDefault.tasksDue.length, 1);
    assert.equal(bundleDefault.loggedWorkouts.length, 1);
    assert.equal(bundleDefault.messMeals.length, 0); // Meals layer OFF by default

    // Turning meals layer ON exposes meals cleanly
    const bundleWithMeals = buildDayBundle({
      dateLocal: '2026-11-21',
      courses,
      term,
      academicEvents: events,
      dayOrderOverrides: overrides,
      attendanceLogs: [],
      tasks,
      gymDays: [],
      workoutLogs: workouts,
      messSchedule: mess,
      googleCalendarEvents: [],
      layers: { ...DEFAULT_CALENDAR_LAYER_PREFS, meals: true },
      now: new Date('2026-11-20T06:00:00.000Z'),
    });
    assert.equal(bundleWithMeals.messMeals.length, 1);
    assert.equal(bundleWithMeals.messMeals[0].type, 'Lunch');
  });
});
