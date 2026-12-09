import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildAttendanceLogId,
  computeCourseAttendance,
  countTermOccurrences,
} from '../attendance';
import {
  CALENDAR_INTENSITY_CONFIG,
  classifyIntensityBand,
} from '../calendarConstants';
import {
  isValidCalendarDate,
  validateAcademicEventFields,
} from '../dates';
import {
  buildSemesterIcsExport,
  icsExclusiveEndDateToInclusive,
  inclusiveEndDateToIcsExclusive,
  parseIcsCalendarFile,
} from '../ics';
import { migrateDoc } from '../migrations';
import {
  buildGoogleEventBody,
  buildSemesterSyncPlan,
  buildWorkoutLogId,
  computeDayWorkload,
  deriveDeterministicGoogleEventId,
  deriveLoggedWorkoutDates,
  detectMergedCrunchRanges,
  executeIdempotentSemesterSync,
  expandClassesForVisibleRange,
  getAcademicEventsForDate,
  getAcademicEventsOverlappingRange,
  getNextWorkoutSessionIndex,
  googleAllDayRangeToInclusive,
  inclusiveToGoogleAllDayRange,
  isGradedActiveTask,
  isValidGoogleCalendarEventId,
  normalizeGoogleCalendarEvent,
  type CalendarSyncTransport,
  type CalendarSyncTransportError,
  type GoogleCalendarEventBody,
} from '../semesterCalendar';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
  type AttendanceLog,
  type Course,
  type DayOrderOverride,
  type GymDay,
  type SchemaVersion,
  type TaskItem,
  type WorkoutLog,
} from '../../types/cadence';

const BASE_NOW = new Date('2026-11-29T06:00:00.000Z'); // Sun Nov 29 2026 11:30 AM IST

function makeCourse(overrides: Partial<Course> = {}): Course {
  return {
    ownerId: 'u1',
    id: 'course_cs301',
    code: 'CS301',
    name: 'Algorithms',
    location: 'LH-204',
    color: '#0F766E',
    scheduleBlocksById: {
      blk_mon: { blockId: 'blk_mon', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' }, // Mon
      blk_wed: { blockId: 'blk_wed', dayOfWeek: 3, startLocal: '09:00', endLocal: '10:00' }, // Wed
    },
    isSample: false,
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

function makeTerm(overrides: Partial<AcademicTerm> = {}): AcademicTerm {
  return {
    ownerId: 'u1',
    semesterStartDate: '2026-11-02', // Monday
    semesterEndDate: '2026-11-29', // Sunday (4 full weeks: Mon Nov 2 .. Sun Nov 29)
    schemaVersion: SCHEMA_VERSION,
    updatedAtUtc: BASE_NOW.toISOString(),
    ...overrides,
  };
}

function makeEvent(overrides: Partial<AcademicEvent>): AcademicEvent {
  return {
    ownerId: 'u1',
    id: 'ae_1',
    type: 'holiday',
    title: 'Sample Event',
    startDate: '2026-11-10',
    endDate: '2026-11-10',
    allDay: true,
    source: 'manual',
    confidence: 'high',
    confirmed: true,
    isSample: false,
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

function makeTask(overrides: Partial<TaskItem>): TaskItem {
  return {
    ownerId: 'u1',
    id: 'task_1',
    title: 'Assignment',
    source: 'manual',
    hasDueTime: true,
    effort: 'medium',
    completed: false,
    archived: false,
    subtasksById: {},
    updatedAtUtc: BASE_NOW.toISOString(),
    isSample: false,
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

describe('SC-1. Class Expansion with Holidays, Breaks & Working-Saturday Day-Order Override (A11)', () => {
  it('expands only visible range, marks holidays/breaks, and swaps a Working Saturday to Wednesday timetable', () => {
    const course = makeCourse();
    const satCourse = makeCourse({
      id: 'course_sat_lab',
      code: 'LAB101',
      name: 'Saturday Workshop',
      scheduleBlocksById: {
        blk_sat: { blockId: 'blk_sat', dayOfWeek: 6, startLocal: '10:00', endLocal: '12:00' },
      },
    });
    const term = makeTerm();
    const academicEvents: AcademicEvent[] = [
      makeEvent({
        id: 'ae_hol_wed',
        type: 'holiday',
        title: 'Founders Day',
        startDate: '2026-11-11', // Wednesday
        endDate: '2026-11-11',
      }),
      makeEvent({
        id: 'ae_break',
        type: 'break',
        title: 'Mid-Term Recess',
        startDate: '2026-11-16', // Monday
        endDate: '2026-11-18', // Wednesday
      }),
    ];
    const overrides: DayOrderOverride[] = [
      {
        ownerId: 'u1',
        dateLocal: '2026-11-14', // Saturday follows Wednesday (3)
        followsDayOfWeek: 3,
        label: 'Working Saturday (Wednesday timetable)',
        source: 'photo',
        confidence: 'high',
        confirmed: true,
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    // Visible range: Mon Nov 9 .. Sat Nov 14
    const expanded = expandClassesForVisibleRange({
      courses: [course, satCourse],
      term,
      academicEvents,
      dayOrderOverrides: overrides,
      attendanceLogs: [],
      rangeStart: '2026-11-09',
      rangeEnd: '2026-11-14',
    });

    // Dates outside visible range (like Nov 2 or Nov 16) are not lazily expanded
    assert.equal(expanded.has('2026-11-02'), false);
    assert.equal(expanded.has('2026-11-16'), false);

    // Mon Nov 9 -> CS301 regular Monday class
    assert.equal(expanded.get('2026-11-09')?.length, 1);
    assert.equal(expanded.get('2026-11-09')?.[0].isHoliday, false);

    // Wed Nov 11 -> flagged as Holiday ("Founders Day")
    const wedOccs = expanded.get('2026-11-11') ?? [];
    assert.equal(wedOccs.length, 1);
    assert.equal(wedOccs[0].isHoliday, true);
    assert.equal(wedOccs[0].holidayLabel, 'Founders Day');

    // Sat Nov 14 -> Working Saturday follows Wednesday: gets CS301 blk_wed, NOT LAB101 blk_sat!
    const satOccs = expanded.get('2026-11-14') ?? [];
    assert.equal(satOccs.length, 1);
    assert.equal(satOccs[0].course.id, 'course_cs301');
    assert.equal(satOccs[0].block.blockId, 'blk_wed');
    assert.equal(satOccs[0].isDayOrderOverride, true);
    // A11: attendance log ID uses the Saturday dateLocal
    assert.equal(satOccs[0].attendanceLogId, 'course_cs301_blk_wed_2026-11-14');
  });

  it('A11: Working-Saturday produces a valid attendance log id {courseId}_{blockId}_{dateLocal} and denominator counts it once', () => {
    const course = makeCourse(); // Mon + Wed blocks
    const term = makeTerm(); // Nov 2..29 => 4 Mondays (2,9,16,23) + 4 Wednesdays (4,11,18,25) = 8 raw occurrences
    const academicEvents: AcademicEvent[] = [
      makeEvent({
        id: 'ae_hol_wed',
        type: 'holiday',
        title: 'Holiday Wed',
        startDate: '2026-11-11',
        endDate: '2026-11-11',
      }),
      makeEvent({
        id: 'ae_break',
        type: 'break',
        title: 'Recess',
        startDate: '2026-11-16', // Mon
        endDate: '2026-11-18', // Wed -> excludes Mon 16 + Wed 18 (2 occurrences)
      }),
    ];
    const overrides: DayOrderOverride[] = [
      {
        ownerId: 'u1',
        dateLocal: '2026-11-14', // Saturday follows Wednesday -> adds 1 occurrence!
        followsDayOfWeek: 3,
        label: 'Working Saturday follows Wednesday',
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    // Expected denominator T:
    // 8 regular - 1 holiday (Nov 11) - 2 break (Nov 16, Nov 18) + 1 working Saturday (Nov 14) = 6
    const workingSatLogId = buildAttendanceLogId('course_cs301', 'blk_wed', '2026-11-14');
    assert.equal(workingSatLogId, 'course_cs301_blk_wed_2026-11-14');
    assert.match(workingSatLogId, /^[a-zA-Z0-9_-]+$/);

    const logs: AttendanceLog[] = [
      {
        ownerId: 'u1',
        id: workingSatLogId,
        courseId: 'course_cs301',
        blockId: 'blk_wed',
        dateLocal: '2026-11-14',
        status: 'attended',
        updatedAtUtc: BASE_NOW.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    const total = countTermOccurrences(course, term, logs, academicEvents, overrides);
    assert.equal(total, 6);

    const summary = computeCourseAttendance(
      course,
      term,
      logs,
      'semester_total',
      75,
      academicEvents,
      overrides
    );
    assert.equal(summary.totalTermOccurrences, 6);
    assert.equal(summary.attended, 1);
    assert.equal(summary.currentPct, 100);

    // If that working Saturday class is cancelled, denominator drops from 6 -> 5
    const cancelledLogs: AttendanceLog[] = [
      { ...logs[0], status: 'cancelled' },
    ];
    assert.equal(
      countTermOccurrences(course, term, cancelledLogs, academicEvents, overrides),
      5
    );
  });
});

describe('SC-2. Multi-Day Events Across Month Boundaries & Timezone-Invariant Local Dates (A3)', () => {
  it('projects multi-day breaks and exam weeks accurately across Nov -> Dec boundary', () => {
    const examWeek = makeEvent({
      id: 'ae_exam_wk',
      type: 'exam_week',
      title: 'End-Sem Exam Week',
      startDate: '2026-11-28',
      endDate: '2026-12-04',
      allDay: true,
    });

    assert.equal(getAcademicEventsForDate([examWeek], '2026-11-27').length, 0);
    assert.equal(getAcademicEventsForDate([examWeek], '2026-11-28').length, 1);
    assert.equal(getAcademicEventsForDate([examWeek], '2026-11-30').length, 1);
    assert.equal(getAcademicEventsForDate([examWeek], '2026-12-01').length, 1);
    assert.equal(getAcademicEventsForDate([examWeek], '2026-12-04').length, 1);
    assert.equal(getAcademicEventsForDate([examWeek], '2026-12-05').length, 0);

    // Overlaps both November view and December view
    assert.equal(
      getAcademicEventsOverlappingRange([examWeek], '2026-11-01', '2026-11-30').length,
      1
    );
    assert.equal(
      getAcademicEventsOverlappingRange([examWeek], '2026-12-01', '2026-12-31').length,
      1
    );
    assert.equal(
      getAcademicEventsOverlappingRange([examWeek], '2026-10-01', '2026-10-31').length,
      0
    );
  });

  it('A3: converts exclusive all-day end dates in BOTH directions for ICS and Google Calendar without timezone shifts', () => {
    // Google Calendar: inclusive Nov 28 .. Dec 02 -> exclusive end.date Dec 03
    const gRange = inclusiveToGoogleAllDayRange('2026-11-28', '2026-12-02');
    assert.deepEqual(gRange, {
      start: { date: '2026-11-28' },
      end: { date: '2026-12-03' },
    });

    // Reverse Google read: start Nov 28, exclusive end Dec 03 -> inclusive Nov 28 .. Dec 02
    const roundTrip = googleAllDayRangeToInclusive(gRange.start.date, gRange.end.date);
    assert.deepEqual(roundTrip, { startDate: '2026-11-28', endDate: '2026-12-02' });

    // Single-day all-day event on month end: Nov 30 -> Google exclusive end Dec 01 -> back to Nov 30
    const single = inclusiveToGoogleAllDayRange('2026-11-30', '2026-11-30');
    assert.equal(single.end.date, '2026-12-01');
    assert.deepEqual(googleAllDayRangeToInclusive(single.start.date, single.end.date), {
      startDate: '2026-11-30',
      endDate: '2026-11-30',
    });

    // ICS helpers across month/year boundary: Dec 30 .. Jan 02 inclusive <-> Jan 03 exclusive
    assert.equal(inclusiveEndDateToIcsExclusive('2027-01-02'), '2027-01-03');
    assert.equal(icsExclusiveEndDateToInclusive('2026-12-30', '2027-01-03'), '2027-01-02');

    // Date-only events never shift a day regardless of host/display timezone (A3)
    const icsSample = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:winter-break-2026',
      'DTSTART;VALUE=DATE:20261128',
      'DTEND;VALUE=DATE:20261203',
      'SUMMARY:Winter Break',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    for (const tz of ['Asia/Kolkata', 'America/Los_Angeles', 'UTC', 'Pacific/Kiritimati']) {
      const parsed = parseIcsCalendarFile(icsSample, tz);
      assert.equal(parsed.events.length, 1);
      assert.equal(parsed.events[0].startDate, '2026-11-28');
      assert.equal(parsed.events[0].endDate, '2026-12-02'); // exclusive Dec 03 - 1 day!
      assert.equal(parsed.events[0].allDay, true);
    }

    // Export back to ICS and re-parse with ical.js -> exact round-trip!
    const exportedIcs = buildSemesterIcsExport({
      academicEvents: [
        makeEvent({
          id: 'ae_wb',
          type: 'break',
          title: 'Winter Break',
          startDate: '2026-11-28',
          endDate: '2026-12-02',
          allDay: true,
        }),
      ],
      tasks: [],
      gymDays: [],
      semesterStartDate: '2026-08-01',
      semesterEndDate: '2026-12-20',
    });
    assert.ok(exportedIcs.includes('DTSTART;VALUE=DATE:20261128'));
    assert.ok(exportedIcs.includes('DTEND;VALUE=DATE:20261203')); // inclusive + 1 day!

    const reparsed = parseIcsCalendarFile(exportedIcs, 'Asia/Kolkata');
    assert.equal(reparsed.events[0].startDate, '2026-11-28');
    assert.equal(reparsed.events[0].endDate, '2026-12-02');
  });
});

describe('SC-3. Vetted ical.js Parser: Folded Lines, RRULE, EXDATE & Timezone Warnings (A8)', () => {
  it('parses RFC 5545 folded lines, weekly RRULE + EXDATE, and emits warnings for unsupported DST VTIMEZONE', () => {
    const complexIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VTIMEZONE',
      'TZID:America/New_York',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700308T020000',
      'TZOFFSETFROM:-0500',
      'TZOFFSETTO:-0400',
      'END:DAYLIGHT',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:cs301-rec',
      'DTSTART;TZID=America/New_York:20261102T090000',
      'DTEND;TZID=America/New_York:20261102T100000',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE',
      'EXDATE;VALUE=DATE:20261111',
      'SUMMARY:CS301 Data Structures and ',
      ' Algorithms Lecture',
      'LOCATION:LH-204',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const res = parseIcsCalendarFile(complexIcs, 'Asia/Kolkata');
    // Unfolded summary cleanly joined
    assert.equal(res.scheduleRows.length, 2);
    assert.equal(res.scheduleRows[0].summary, 'CS301 Data Structures and Algorithms Lecture');
    assert.deepEqual(res.scheduleRows.map((r) => r.dayOfWeek).sort(), [1, 3]);
    assert.deepEqual(res.scheduleRows[0].excludedDatesLocal, ['2026-11-11']);
    // Unsupported VTIMEZONE warning emitted (A8)
    assert.ok(res.warnings.length >= 1);
    assert.ok(res.warnings[0].includes('America/New_York'));
  });
});

describe('SC-4. Capped Workload Intensity & Merged Crunch-Week Detection (A7)', () => {
  it('computes capped intensity = min(100, top + 0.25 * sum(rest)) + exam bonus using constants file', () => {
    // Two tasks due on 2026-12-01 (in 2 days from BASE_NOW Nov 29 -> 48h..7d band = 24 urgency pts)
    // Task A: urgency 24 + weight 20 + high 20 = 64
    // Task B: urgency 24 + weight 10 (unknown) + med 13 = 47
    // Task C: urgency 24 + weight 10 + low 6 = 40
    // Expected taskScore = min(100, 64 + 0.25 * (47 + 40)) = min(100, round(64 + 21.75)) = 86
    const dueDec1 = '2026-12-01T12:00:00.000Z';
    const tasks: TaskItem[] = [
      makeTask({ id: 'tA', dueAtUtc: dueDec1, weightPct: 20, effort: 'high' }),
      makeTask({ id: 'tB', dueAtUtc: dueDec1, weightPct: null, effort: 'medium' }),
      makeTask({ id: 'tC', dueAtUtc: dueDec1, weightPct: 10, effort: 'low' }),
    ];

    const withoutExam = computeDayWorkload({
      dateLocal: '2026-12-01',
      tasks,
      academicEvents: [],
      timeZone: 'Asia/Kolkata',
      now: BASE_NOW,
    });
    assert.equal(withoutExam.taskScore, 86);
    assert.equal(withoutExam.examBonus, 0);
    assert.equal(withoutExam.totalIntensity, 86);
    assert.equal(withoutExam.band, 'high');

    // C7: Add 1 exam on Dec 1 -> examBonus (35) is applied BEFORE clamping strictly to 0..100!
    // 86 + 35 = 121 -> clamped strictly to 100!
    const exam = makeEvent({
      id: 'ae_ex1',
      type: 'exam',
      title: 'CS301 Midsem',
      startDate: '2026-12-01',
      endDate: '2026-12-01',
      allDay: false,
      startTimeLocal: '09:30',
      endTimeLocal: '11:30',
    });
    const withExam = computeDayWorkload({
      dateLocal: '2026-12-01',
      tasks,
      academicEvents: [exam],
      timeZone: 'Asia/Kolkata',
      now: BASE_NOW,
    });
    assert.equal(withExam.examBonus, CALENDAR_INTENSITY_CONFIG.examIntensityBonus);
    assert.equal(withExam.totalIntensity, CALENDAR_INTENSITY_CONFIG.maxIntensity);
    assert.equal(withExam.totalIntensity, 100);
    assert.equal(withExam.band, 'high');

    // Exam-only day (no tasks): 0 + 35 = 35 -> medium band (34..66)
    const examOnly = computeDayWorkload({
      dateLocal: '2026-12-01',
      tasks: [],
      academicEvents: [exam],
      timeZone: 'Asia/Kolkata',
      now: BASE_NOW,
    });
    assert.equal(examOnly.totalIntensity, 35);
    assert.equal(examOnly.band, 'medium');

    // Many tiny tasks cannot blow past maxIntensity (100)
    const manyTiny = Array.from({ length: 12 }, (_, i) =>
      makeTask({ id: `tiny_${i}`, dueAtUtc: dueDec1, weightPct: 0, effort: 'low' }) // 24+0+6 = 30 each
    );
    const tinyWorkload = computeDayWorkload({
      dateLocal: '2026-12-01',
      tasks: manyTiny,
      academicEvents: [],
      timeZone: 'Asia/Kolkata',
      now: BASE_NOW,
    });
    assert.equal(tinyWorkload.taskScore, 100);
    assert.equal(tinyWorkload.totalIntensity, 100);
    assert.equal(tinyWorkload.gradedCount, 0); // weightPct === 0 excluded from graded!

    // C7: Explicit intensity band boundary checks on 0..100 scale
    assert.equal(classifyIntensityBand(-5), 'none');
    assert.equal(classifyIntensityBand(0), 'none');
    assert.equal(classifyIntensityBand(1), 'low');
    assert.equal(classifyIntensityBand(33), 'low');
    assert.equal(classifyIntensityBand(34), 'medium');
    assert.equal(classifyIntensityBand(66), 'medium');
    assert.equal(classifyIntensityBand(67), 'high');
    assert.equal(classifyIntensityBand(100), 'high');
    assert.equal(classifyIntensityBand(150), 'high');
  });

  it('detects exactly 3 graded items in 3 days (even across a holiday), excludes 0%/completed/TURNED_IN, and merges overlapping windows', () => {
    const tasks: TaskItem[] = [
      // Graded (weight > 0) on Nov 10
      makeTask({ id: 'g1', dueAtUtc: '2026-11-10T10:00:00.000Z', weightPct: 15 }),
      // Nov 11 is a holiday!
      // Graded (unknown weight -> counts!) on Nov 12
      makeTask({ id: 'g2', dueAtUtc: '2026-11-12T10:00:00.000Z', weightPct: null }),
      // Non-graded (0% weight) on Nov 12 -> must NOT count
      makeTask({ id: 'u0', dueAtUtc: '2026-11-12T11:00:00.000Z', weightPct: 0 }),
      // Completed graded task on Nov 12 -> must NOT count
      makeTask({ id: 'done', dueAtUtc: '2026-11-12T12:00:00.000Z', weightPct: 20, completed: true }),
      // TURNED_IN graded task on Nov 12 -> must NOT count
      makeTask({ id: 'ti', dueAtUtc: '2026-11-12T13:00:00.000Z', weightPct: 20, classroomSubmissionState: 'TURNED_IN' }),
      // Additional graded deadline on Nov 13 -> creates overlapping 3-day window [Nov 11..13] / [Nov 12..14]
      makeTask({ id: 'g4', dueAtUtc: '2026-11-13T10:00:00.000Z', weightPct: 10 }),
    ];

    assert.equal(isGradedActiveTask(tasks[0]), true);
    assert.equal(isGradedActiveTask(tasks[1]), true);
    assert.equal(isGradedActiveTask(tasks[2]), false);
    assert.equal(isGradedActiveTask(tasks[3]), false);
    assert.equal(isGradedActiveTask(tasks[4]), false);

    const events: AcademicEvent[] = [
      makeEvent({ id: 'hol', type: 'holiday', title: 'Holiday', startDate: '2026-11-11', endDate: '2026-11-11' }),
      // 3rd graded item on Nov 12 (exam) -> Nov 10 (1) + Nov 11 (holiday, 0) + Nov 12 (2) = 3 in 3 days!
      makeEvent({ id: 'ex1', type: 'exam', title: 'Quiz 1', startDate: '2026-11-12', endDate: '2026-11-12', allDay: false, startTimeLocal: '10:00' }),
    ];

    const ranges = detectMergedCrunchRanges({
      rangeStart: '2026-11-01',
      rangeEnd: '2026-11-30',
      tasks,
      academicEvents: events,
      timeZone: 'Asia/Kolkata',
    });

    // Overlapping windows [Nov 10..12] and [Nov 12..13] merge into ONE single banner range [2026-11-10..2026-11-13]!
    assert.equal(ranges.length, 1);
    assert.equal(ranges[0].startDate, '2026-11-10');
    assert.equal(ranges[0].endDate, '2026-11-13');
    assert.equal(ranges[0].totalGradedItems, 4);
  });
});

describe('SC-5. Single workoutLogs Collection Check-Mark Derivation (A1)', () => {
  it('supports multiple sessions per day with {dateLocal}_{sessionIndex} IDs and derives calendar check marks', () => {
    const logs: WorkoutLog[] = [
      {
        ownerId: 'u1',
        id: buildWorkoutLogId('2026-11-29', 1),
        dateLocal: '2026-11-29',
        sessionIndex: 1,
        dayOfWeek: 0,
        focusTitle: 'Push Day',
        exercises: [{ exerciseId: 'ex_bench', sets: 4, reps: '8', weightKg: 60, completedSets: 4 }],
        loggedAtUtc: BASE_NOW.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      },
      {
        ownerId: 'u1',
        id: buildWorkoutLogId('2026-11-29', 2),
        dateLocal: '2026-11-29',
        sessionIndex: 2,
        dayOfWeek: 0,
        focusTitle: 'Evening Core',
        exercises: [{ exerciseId: 'ex_plank', sets: 3, reps: '60s', weightKg: 0, completedSets: 3 }],
        loggedAtUtc: BASE_NOW.toISOString(),
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    assert.equal(logs[0].id, '2026-11-29_1');
    assert.equal(logs[1].id, '2026-11-29_2');
    assert.equal(getNextWorkoutSessionIndex(logs, '2026-11-29'), 3);
    assert.equal(getNextWorkoutSessionIndex(logs, '2026-11-30'), 1);

    const byDate = deriveLoggedWorkoutDates(logs);
    assert.equal(byDate.get('2026-11-29')?.length, 2);
    assert.equal(byDate.has('2026-11-30'), false);
  });
});

describe('SC-6. Idempotent Semester Calendar Sync, Deterministic IDs, 409 Recovery & Series EXDATE (A4, A5)', () => {
  it('generates valid Google base32hex deterministic event IDs (a-v, 0-9, 5..1024 chars)', () => {
    const ids = [
      deriveDeterministicGoogleEventId('ae', 'exam_cs301_midsem'),
      deriveDeterministicGoogleEventId('task', 'task_12345'),
      deriveDeterministicGoogleEventId('gym', 'day_1'),
      deriveDeterministicGoogleEventId('cls', 'course_cs301_blk_mon'),
      deriveDeterministicGoogleEventId('ov', '2026-11-14_course_cs301_blk_wed'),
    ];
    for (const id of ids) {
      assert.equal(isValidGoogleCalendarEventId(id), true, `Expected valid base32hex ID, got ${id}`);
    }
    // Same inputs -> identical ID
    assert.equal(
      deriveDeterministicGoogleEventId('ae', 'exam_cs301_midsem'),
      deriveDeterministicGoogleEventId('ae', 'exam_cs301_midsem')
    );
  });

  it('skips isSample and unconfirmed low-confidence items, defaults class sync off, and builds recurring series with EXDATE when enabled', () => {
    const course = makeCourse();
    const term = makeTerm();
    const gymDays: GymDay[] = [
      {
        ownerId: 'u1',
        dayOfWeek: 1,
        focusTitle: 'Push Day',
        startLocal: '17:30',
        endLocal: '18:45',
        exercises: [{ exerciseId: 'ex_1', sets: 4, reps: '8', weightKg: 50, restSeconds: 90, completedSets: 0 }],
        schemaVersion: SCHEMA_VERSION,
      },
    ];
    const academicEvents: AcademicEvent[] = [
      makeEvent({ id: 'ae_hol', type: 'holiday', title: 'Holiday', startDate: '2026-11-09', endDate: '2026-11-09' }),
      makeEvent({ id: 'ae_sample', type: 'holiday', title: 'Sample Hol', isSample: true }),
      makeEvent({ id: 'ae_unconfirmed', type: 'exam', title: 'Unconfirmed Exam', confidence: 'low', confirmed: false }),
      makeEvent({ id: 'ae_confirmed_low', type: 'exam', title: 'Confirmed Exam', confidence: 'low', confirmed: true, startDate: '2026-11-20', endDate: '2026-11-20', allDay: false, startTimeLocal: '09:30', endTimeLocal: '11:30' }),
    ];
    const overrides: DayOrderOverride[] = [
      {
        ownerId: 'u1',
        dateLocal: '2026-11-14',
        followsDayOfWeek: 3,
        label: 'Working Saturday',
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    // Default: includeClasses is false (A5)
    const defaultPlan = buildSemesterSyncPlan({
      academicEvents,
      tasks: [makeTask({ id: 't_sample', isSample: true, dueAtUtc: '2026-11-15T10:00:00Z' })],
      gymDays,
      courses: [course],
      dayOrderOverrides: overrides,
      term,
    });
    assert.equal(defaultPlan.counts.classSeries, 0);
    assert.equal(defaultPlan.counts.overrideClasses, 0);
    assert.equal(defaultPlan.counts.gymSeries, 1);
    assert.equal(defaultPlan.counts.holidaysAndBreaks, 1);
    assert.equal(defaultPlan.counts.exams, 1); // confirmed low-confidence exam included; unconfirmed skipped
    assert.equal(defaultPlan.counts.skippedSampleOrUnconfirmed, 3);

    // Verify all-day Google body uses exclusive end.date (+1 day, A3)
    const holPlanned = defaultPlan.items.find((i) => i.itemId === 'ae_hol')!;
    const holBody = buildGoogleEventBody(holPlanned);
    assert.deepEqual(holBody.start, { date: '2026-11-09' });
    assert.deepEqual(holBody.end, { date: '2026-11-10' });

    // When includeClasses is enabled -> weekly recurring series with EXDATE for Mon Nov 9 holiday + 1 one-off for Working Saturday!
    const withClasses = buildSemesterSyncPlan({
      academicEvents,
      tasks: [],
      gymDays,
      courses: [course],
      dayOrderOverrides: overrides,
      term,
      includeClasses: true,
    });
    assert.equal(withClasses.counts.classSeries, 2); // Mon series + Wed series (NOT 8 individual class events!)
    assert.equal(withClasses.counts.overrideClasses, 1); // Working Saturday one-off for Wed block
    const monSeries = withClasses.items.find((i) => i.itemKind === 'courseBlock' && i.secondaryKey === 'blk_mon')!;
    assert.ok(monSeries.recurrence?.some((r) => r.startsWith('RRULE:FREQ=WEEKLY;BYDAY=MO')));
    assert.ok(monSeries.recurrence?.some((r) => r.startsWith('EXDATE:20261109T')));
  });

  it('A4: running sync twice creates zero duplicates, 409 recovers via update, edits update single event, deletes remove it, and 429 retries with backoff', async () => {
    const store = new Map<string, GoogleCalendarEventBody>();
    let activeCalls = 0;
    let peakConcurrency = 0;
    let simulated429Remaining = 1;
    const sleepLog: number[] = [];

    const transport: CalendarSyncTransport = {
      async insertEvent(body) {
        activeCalls += 1;
        peakConcurrency = Math.max(peakConcurrency, activeCalls);
        await new Promise((r) => setTimeout(r, 5));
        activeCalls -= 1;

        if (simulated429Remaining > 0) {
          simulated429Remaining -= 1;
          const err = new Error('Rate limit exceeded') as CalendarSyncTransportError;
          err.status = 429;
          throw err;
        }
        if (store.has(body.id)) {
          const err = new Error('Event ID already exists') as CalendarSyncTransportError;
          err.status = 409;
          throw err;
        }
        store.set(body.id, body);
        return { id: body.id };
      },
      async updateEvent(eventId, body) {
        activeCalls += 1;
        peakConcurrency = Math.max(peakConcurrency, activeCalls);
        await new Promise((r) => setTimeout(r, 5));
        activeCalls -= 1;

        store.set(eventId, { ...body, id: eventId });
        return { id: eventId };
      },
      async deleteEvent(eventId) {
        store.delete(eventId);
      },
    };

    const events: AcademicEvent[] = [
      makeEvent({ id: 'ae_h1', type: 'holiday', title: 'Holiday 1', startDate: '2026-11-05', endDate: '2026-11-05' }),
      makeEvent({ id: 'ae_e1', type: 'exam', title: 'CS301 Midsem', startDate: '2026-11-18', endDate: '2026-11-18', allDay: false, startTimeLocal: '09:30', endTimeLocal: '11:30' }),
    ];
    const plan1 = buildSemesterSyncPlan({
      academicEvents: events,
      tasks: [],
      gymDays: [],
      courses: [],
      dayOrderOverrides: [],
      term: makeTerm(),
    });

    // Run 1: creates 2 events (1 hits 429 and retries via backoff!)
    const res1 = await executeIdempotentSemesterSync({
      plannedItems: plan1.items,
      transport,
      concurrency: 5,
      baseBackoffMs: 10,
      sleepFn: async (ms) => {
        sleepLog.push(ms);
      },
    });
    assert.equal(res1.created, 2);
    assert.equal(res1.failed, 0);
    assert.equal(store.size, 2);
    assert.ok(sleepLog.length >= 1, 'Expected exponential backoff retry on 429');
    assert.ok(peakConcurrency <= 5);

    // Run 2 (simulating Firestore failed to save calendarEventId — existingCalendarEventId still undefined!):
    // Deterministic ID triggers 409 -> gracefully updates existing event instead of creating duplicates!
    const res2 = await executeIdempotentSemesterSync({
      plannedItems: plan1.items,
      transport,
      sleepFn: async () => {},
    });
    assert.equal(res2.created, 0);
    assert.equal(res2.updated, 2);
    assert.equal(store.size, 2);

    // Edit item title & pass saved calendarEventId -> updates the single event in place
    const savedIdMap = new Map(res2.syncedIds.map((s) => [s.itemId, s.calendarEventId]));
    const editedEvents = events.map((e) =>
      e.id === 'ae_e1'
        ? { ...e, title: 'CS301 Midsem (Room Updated)', calendarEventId: savedIdMap.get(e.id) }
        : { ...e, calendarEventId: savedIdMap.get(e.id) }
    );
    const plan3 = buildSemesterSyncPlan({
      academicEvents: editedEvents,
      tasks: [],
      gymDays: [],
      courses: [],
      dayOrderOverrides: [],
      term: makeTerm(),
    });
    const res3 = await executeIdempotentSemesterSync({
      plannedItems: plan3.items,
      transport,
      sleepFn: async () => {},
    });
    assert.equal(res3.updated, 2);
    assert.equal(store.size, 2);
    assert.equal(store.get(savedIdMap.get('ae_e1')!)?.summary, 'Exam: CS301 Midsem (Room Updated)');

    // Delete item -> removes its Google Calendar event cleanly
    const deletedEventId = savedIdMap.get('ae_h1')!;
    const res4 = await executeIdempotentSemesterSync({
      plannedItems: plan3.items.filter((i) => i.itemId !== 'ae_h1'),
      obsoleteEventIds: [deletedEventId],
      transport,
      sleepFn: async () => {},
    });
    assert.equal(res4.deleted, 1);
    assert.equal(store.size, 1);
    assert.equal(store.has(deletedEventId), false);
  });

  it('C6: deleted-event recovery sends status="confirmed" on 409 so re-syncing a deleted Google event brings back exactly 1 active event', async () => {
    // Google Calendar retains deleted event IDs with status='cancelled'; inserting the same ID throws 409.
    const googleBackingStore = new Map<
      string,
      { status: 'confirmed' | 'cancelled'; body: GoogleCalendarEventBody }
    >();
    let updatePayloads: GoogleCalendarEventBody[] = [];

    const transport: CalendarSyncTransport = {
      async insertEvent(body) {
        if (googleBackingStore.has(body.id)) {
          const err = new Error('The requested identifier already exists.') as CalendarSyncTransportError;
          err.status = 409;
          throw err;
        }
        googleBackingStore.set(body.id, { status: body.status, body });
        return { id: body.id };
      },
      async updateEvent(eventId, body) {
        updatePayloads.push(body);
        googleBackingStore.set(eventId, { status: body.status, body: { ...body, id: eventId } });
        return { id: eventId };
      },
      async deleteEvent(eventId) {
        const entry = googleBackingStore.get(eventId);
        if (entry) {
          entry.status = 'cancelled';
        }
      },
    };

    const exam = makeEvent({
      id: 'ae_recovery_exam',
      type: 'exam',
      title: 'CS301 End-Sem',
      startDate: '2026-12-10',
      endDate: '2026-12-10',
      allDay: false,
      startTimeLocal: '09:30',
      endTimeLocal: '12:30',
    });

    const plan = buildSemesterSyncPlan({
      academicEvents: [exam],
      tasks: [],
      gymDays: [],
      courses: [],
      dayOrderOverrides: [],
      term: makeTerm(),
    });

    // 1. Initial sync -> creates 1 confirmed event
    const sync1 = await executeIdempotentSemesterSync({
      plannedItems: plan.items,
      transport,
      sleepFn: async () => {},
    });
    assert.equal(sync1.created, 1);
    const eventId = sync1.syncedIds[0].calendarEventId;
    assert.equal(googleBackingStore.get(eventId)?.status, 'confirmed');

    // 2. Delete the event in Google Calendar -> Google retains the ID as status='cancelled'
    await transport.deleteEvent(eventId);
    assert.equal(googleBackingStore.get(eventId)?.status, 'cancelled');

    // 3. Re-sync (without existingCalendarEventId, e.g. user re-syncing) -> insert hits 409 ->
    //    recovery calls updateEvent with status: 'confirmed' -> exactly 1 confirmed event comes back!
    const sync2 = await executeIdempotentSemesterSync({
      plannedItems: plan.items,
      transport,
      sleepFn: async () => {},
    });
    assert.equal(sync2.created, 0);
    assert.equal(sync2.updated, 1);
    assert.equal(sync2.failed, 0);
    assert.equal(updatePayloads.length, 1);
    assert.equal(updatePayloads[0].status, 'confirmed');

    const activeEvents = Array.from(googleBackingStore.values()).filter(
      (e) => e.status === 'confirmed'
    );
    assert.equal(activeEvents.length, 1);
    assert.equal(googleBackingStore.size, 1);
  });
});

describe('SC-7. Calendar-Date Validation Rejecting Impossible Dates & Cross-Field Checks (C4)', () => {
  it('rejects impossible calendar dates like 2026-02-31, 2026-04-31, and non-leap 2026-02-29 while accepting 2028-02-29', () => {
    assert.equal(isValidCalendarDate('2026-02-31'), false);
    assert.equal(isValidCalendarDate('2026-04-31'), false);
    assert.equal(isValidCalendarDate('2026-02-29'), false); // 2026 is not a leap year
    assert.equal(isValidCalendarDate('2026-13-01'), false);
    assert.equal(isValidCalendarDate('2026-00-10'), false);
    assert.equal(isValidCalendarDate('2026-02-28'), true);
    assert.equal(isValidCalendarDate('2028-02-29'), true); // 2028 is a leap year
    assert.equal(isValidCalendarDate('2026-12-31'), true);
  });

  it('validates AcademicEvent forms against impossible dates, length caps, and allDay time rules', () => {
    const badDateErrs = validateAcademicEventFields({
      title: 'Impossible Holiday',
      startDate: '2026-02-31',
      endDate: '2026-02-31',
      allDay: true,
    });
    assert.ok(badDateErrs.some((e) => e.includes('not a valid calendar date')));

    const allDayWithTimeErrs = validateAcademicEventFields({
      title: 'Diwali',
      startDate: '2026-11-08',
      endDate: '2026-11-08',
      allDay: true,
      startTimeLocal: '09:00',
    });
    assert.ok(allDayWithTimeErrs.some((e) => e.includes('All-day events cannot have')));

    const timedReversedErrs = validateAcademicEventFields({
      title: 'Exam',
      startDate: '2026-12-08',
      endDate: '2026-12-08',
      allDay: false,
      startTimeLocal: '14:00',
      endTimeLocal: '12:00',
    });
    assert.ok(timedReversedErrs.some((e) => e.includes('after start time')));

    const validOvernightErrs = validateAcademicEventFields({
      title: 'Hackathon',
      startDate: '2026-12-08',
      endDate: '2026-12-09',
      allDay: false,
      startTimeLocal: '23:00',
      endTimeLocal: '01:00',
    });
    assert.deepEqual(validOvernightErrs, []);
  });
});

describe('SC-8. Schema Migration Path migrateDoc v0 -> v1 & Forward-Compatible SchemaVersion (C5)', () => {
  it('migrates legacy v0 task and exam documents to v1 cleanly and permits SchemaVersion = 2', () => {
    const v0Task: Record<string, unknown> = {
      id: 'task_legacy_1',
      title: 'Old Classroom Homework',
      firstSeenAtUtc: '2026-08-10T10:00:00.000Z',
      openedAtUtc: '2026-08-11T08:00:00.000Z',
      lastSyncedAtUtc: '2026-08-11T09:00:00.000Z',
    };
    const migratedTask = migrateDoc(v0Task, 0);
    assert.equal(migratedTask.schemaVersion, 1);
    assert.equal(migratedTask.firstSeenAt, '2026-08-10T10:00:00.000Z');
    assert.equal(migratedTask.openedAt, '2026-08-11T08:00:00.000Z');
    assert.equal(migratedTask.lastSyncedAt, '2026-08-11T09:00:00.000Z');
    assert.equal('firstSeenAtUtc' in migratedTask, false);

    // Legacy v0 exam document -> unified v1 AcademicEvent shape
    const v0Exam: Record<string, unknown> = {
      id: 'exam_legacy_1',
      label: 'CS301 Mid-Sem',
      startUtc: '2026-10-12T04:00:00.000Z', // 09:30 IST
      endUtc: '2026-10-12T06:00:00.000Z', // 11:30 IST
    };
    const migratedExam = migrateDoc(v0Exam, 0);
    assert.equal(migratedExam.schemaVersion, 1);
    assert.equal(migratedExam.type, 'exam');
    assert.equal(migratedExam.title, 'CS301 Mid-Sem');
    assert.equal(migratedExam.startDate, '2026-10-12');
    assert.equal(migratedExam.startTimeLocal, '09:30');
    assert.equal(migratedExam.endTimeLocal, '11:30');
    assert.equal(migratedExam.allDay, false);

    // Already v1 doc is untouched
    const v1Doc = { id: 'ae_1', title: 'Holiday', schemaVersion: 1 };
    assert.deepEqual(migrateDoc(v1Doc), v1Doc);

    // Verify SchemaVersion type accepts v2 without compile error
    const futureVersion: SchemaVersion = 2;
    assert.equal(futureVersion, 2);
  });
});

describe('SC-9. Timed Google Calendar Events Converted to Asia/Kolkata Local Dates Including Midnight Spans (C9)', () => {
  it('converts timed events spanning midnight (23:00 IST -> 01:00 IST next day) and UTC evening shifts accurately', () => {
    // 1. Timed event crossing midnight in Asia/Kolkata: Nov 29 23:00 IST -> Nov 30 01:00 IST
    const overnight = normalizeGoogleCalendarEvent(
      {
        id: 'g_overnight',
        summary: 'Late Night Study Jam',
        start: { dateTime: '2026-11-29T17:30:00.000Z' }, // 23:00 IST on Nov 29
        end: { dateTime: '2026-11-29T19:30:00.000Z' }, // 01:00 IST on Nov 30
      },
      'Asia/Kolkata'
    );
    assert.ok(overnight);
    assert.equal(overnight.allDay, false);
    assert.equal(overnight.startDateLocal, '2026-11-29');
    assert.equal(overnight.endDateLocal, '2026-11-30');

    // 2. UTC evening event (19:00Z -> 20:00Z on Nov 29) is already Nov 30 00:30..01:30 in IST!
    const utcShift = normalizeGoogleCalendarEvent(
      {
        id: 'g_utc_shift',
        summary: 'Global Webinar',
        start: { dateTime: '2026-11-29T19:00:00.000Z' },
        end: { dateTime: '2026-11-29T20:00:00.000Z' },
      },
      'Asia/Kolkata'
    );
    assert.ok(utcShift);
    assert.equal(utcShift.startDateLocal, '2026-11-30');
    assert.equal(utcShift.endDateLocal, '2026-11-30');

    // 3. Timed event ending at exact IST midnight (22:00..00:00) stays on Nov 29
    const exactMidnightEnd = normalizeGoogleCalendarEvent(
      {
        id: 'g_exact_midnight',
        summary: 'Hostel Curfew Check',
        start: { dateTime: '2026-11-29T22:00:00+05:30' },
        end: { dateTime: '2026-11-30T00:00:00+05:30' },
      },
      'Asia/Kolkata'
    );
    assert.ok(exactMidnightEnd);
    assert.equal(exactMidnightEnd.startDateLocal, '2026-11-29');
    assert.equal(exactMidnightEnd.endDateLocal, '2026-11-29');

    // 4. All-day multi-day Google event converts exclusive end.date -> inclusive endDateLocal
    const allDayMulti = normalizeGoogleCalendarEvent(
      {
        id: 'g_allday',
        summary: 'Tech Fest',
        start: { date: '2026-11-28' },
        end: { date: '2026-12-03' },
      },
      'Asia/Kolkata'
    );
    assert.ok(allDayMulti);
    assert.equal(allDayMulti.allDay, true);
    assert.equal(allDayMulti.startDateLocal, '2026-11-28');
    assert.equal(allDayMulti.endDateLocal, '2026-12-02');
  });
});

