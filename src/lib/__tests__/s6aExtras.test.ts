import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ActionUndoStack,
  createActionDispatcher,
  type ActionExecutionContext,
  type CadenceStateSnapshot,
} from '../../actions';
import { createStarterGymDays } from '../../data/exercises';
import {
  createDefaultAcademicTerm,
  createDefaultProfile,
  createSampleCampusData,
} from '../../data/sampleCampus';
import {
  DEFAULT_COURSE_EMAIL_SUBJECT_TEMPLATE,
  buildCourseMailtoUrl,
  getCoursesWithOfficeHoursToday,
  getOfficeHoursForDay,
  renderCourseEmailSubject,
} from '../courseContacts';
import {
  SyllabusTopicsResponseSchema,
  computeExamPrepProgress,
  generateExamRevisionSchedule,
  revisionSessionToStudyBlock,
} from '../examPrep';
import { DEFAULT_FEATURE_FLAGS } from '../featureFlags';
import {
  computeEffortSuggestions,
  computeElapsedFocusMinutes,
  computeTaskEstimateVsActual,
  computeFocusRemainingSeconds,
  computeWeeklyStudyByCourse,
} from '../focusSessions';
import {
  DEFAULT_TEN_POINT_GRADE_SCALE,
  computeCgpaEstimate,
  computeCourseStanding,
  computeFinalNeededForTarget,
  lookupGradeBand,
} from '../grades';
import { createDefaultHabits } from '../habits';
import {
  buildPersonalReminderIcs,
  computeNextReminderDateLocal,
  daysInMonth,
  isLeapYear,
  isReminderDueOnDate,
  listRemindersDueOnDate,
} from '../personalReminders';
import {
  findStudyFreeGapsForDate,
  proposeDayStudyBlocks,
  proposeWeekStudyBlocks,
  proposalToAcceptedStudyBlock,
} from '../studyPlanner';
import {
  SCHEMA_VERSION,
  type CadenceBackupPayload,
  type Course,
  type CourseGradeRecord,
  type ExamPrepPlan,
  type FocusSession,
  type PersonalReminder,
  type StudyBlock,
  type TaskItem,
} from '../../types/cadence';
import {
  VOICE_ACTION_POLICY,
  executeVoiceCommandPlan,
  generateVoiceToolDeclarations,
  type VoiceCommandPlan,
} from '../../voice';

function makeBaseSnapshot(seedNowIso = '2026-08-18T03:00:00.000Z'): CadenceStateSnapshot {
  const ownerId = 'u_s6a_test';
  const sample = createSampleCampusData(ownerId);
  const gymDays = createStarterGymDays(ownerId);
  const habits = createDefaultHabits(ownerId);

  const courses: Course[] = [
    {
      ownerId,
      id: 'c_os',
      code: 'CS302',
      name: 'Operating Systems',
      professor: 'Dr. Rao',
      professorEmail: 'rao@college.edu',
      professorPhone: '+91 9876543210',
      officeHours: [
        { dayOfWeek: 2, startLocal: '15:00', endLocal: '16:30', room: 'CS-402' },
        { dayOfWeek: 4, startLocal: '11:00', endLocal: '12:00', room: 'CS-402' },
      ],
      location: 'LH-204',
      color: '#0F766E',
      scheduleBlocksById: {
        b1: { blockId: 'b1', dayOfWeek: 2, startLocal: '09:00', endLocal: '10:00' },
        b2: { blockId: 'b2', dayOfWeek: 2, startLocal: '10:00', endLocal: '11:00' }, // back-to-back
      },
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 'c_dbms',
      code: 'CS301',
      name: 'Database Systems',
      professor: 'Dr. Nair',
      professorEmail: 'nair@college.edu',
      officeHours: [{ dayOfWeek: 3, startLocal: '14:00', endLocal: '15:00', room: 'CS-305' }],
      location: 'LH-102',
      color: '#059669',
      scheduleBlocksById: {
        b1: { blockId: 'b1', dayOfWeek: 2, startLocal: '14:00', endLocal: '15:00' },
      },
      schemaVersion: SCHEMA_VERSION,
    },
  ];

  const tasks: TaskItem[] = [
    {
      ownerId,
      id: 't_high',
      title: 'OS Virtual Memory Project',
      courseId: 'c_os',
      subjectLabel: 'CS302',
      dueAtUtc: '2026-08-19T12:00:00.000Z',
      hasDueTime: true,
      weightPct: 25,
      effort: 'high',
      completed: false,
      source: 'manual',
      subtasksById: {},
      updatedAtUtc: seedNowIso,
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 't_med',
      title: 'DBMS B+ Tree Sheet',
      courseId: 'c_dbms',
      subjectLabel: 'CS301',
      dueAtUtc: '2026-08-20T12:00:00.000Z',
      hasDueTime: true,
      weightPct: 10,
      effort: 'medium',
      completed: false,
      source: 'manual',
      subtasksById: {},
      updatedAtUtc: seedNowIso,
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 't_low',
      title: 'Read Chapter 4 Notes',
      courseId: 'c_os',
      subjectLabel: 'CS302',
      dueAtUtc: '2026-08-25T12:00:00.000Z',
      hasDueTime: false,
      weightPct: 0,
      effort: 'low',
      completed: false,
      source: 'manual',
      subtasksById: {},
      updatedAtUtc: seedNowIso,
      schemaVersion: SCHEMA_VERSION,
    },
  ];

  return {
    ownerId,
    profile: {
      ...createDefaultProfile(ownerId),
      timeZone: 'Asia/Kolkata',
      walkTimeMinutes: 10,
      wakeTimeLocal: '07:00',
      sleepTimeLocal: '23:00',
    },
    academicTerm: {
      ...createDefaultAcademicTerm(ownerId),
      semesterStartDate: '2026-08-01',
      semesterEndDate: '2026-12-15',
    },
    academicEvents: [
      {
        ownerId,
        id: 'exam_os_midsem',
        type: 'exam',
        title: 'OS Midsem Exam',
        courseId: 'c_os',
        startDate: '2026-08-25',
        endDate: '2026-08-25',
        allDay: false,
        startTimeLocal: '09:30',
        room: 'Main Hall A',
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    dayOrderOverrides: [],
    courses,
    attendanceLogs: [],
    tasks,
    messSchedule: {
      ...sample.messSchedule,
      offDates: [],
      skippedMealsByDate: {},
    },
    gymDays,
    workoutLogs: [],
    payments: [],
    paymentReviewQueue: [],
    recurringDues: [],
    dailyMetrics: [],
    habits,
    calendarEvents: [],
    emailDigest: [],
    emailReviewQueue: [],
    processedEmailIds: [],
    processedPaymentEmailIds: [],
    studyBlocks: [],
    focusSessions: [],
    examPrepPlans: [],
    courseGrades: [],
    personalReminders: [
      {
        ownerId,
        id: 'rem_water',
        title: 'Refill water bottle',
        timeLocal: '10:00',
        recurrence: 'daily',
        nextDueDateLocal: '2026-08-18',
        completedDates: [],
        active: true,
        updatedAtUtc: seedNowIso,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
  };
}

function createVoiceTestHarness(seedNowIso = '2026-08-18T03:00:00.000Z') {
  let state = makeBaseSnapshot(seedNowIso);
  const undoStack = new ActionUndoStack();
  const ctx: ActionExecutionContext = {
    getState: () => state,
    applyPatch: (patch) => {
      state = { ...state, ...patch };
    },
    persistDoc: async () => {},
    deleteDoc: async () => {},
    persistHabitsBatch: async () => {},
    now: () => new Date(seedNowIso),
  };
  const dispatcher = createActionDispatcher(ctx, undoStack);
  return {
    getState: () => state,
    setState: (next: CadenceStateSnapshot) => {
      state = next;
    },
    dispatcher,
    undoStack,
    now: () => new Date(seedNowIso),
  };
}

describe('X1: Plan My Day / Week — Free Gaps, Priority Allocation & Re-plan Stability', () => {
  it('respects wake/sleep hours, class walk buffers, back-to-back classes, meals, gym, midnight clamp, and >=45m gap minimum', () => {
    const snap = makeBaseSnapshot();
    const gaps = findStudyFreeGapsForDate({
      dateLocal: '2026-08-18', // Tuesday
      courses: snap.courses,
      term: snap.academicTerm,
      academicEvents: snap.academicEvents,
      dayOrderOverrides: snap.dayOrderOverrides,
      attendanceLogs: snap.attendanceLogs,
      messSchedule: snap.messSchedule,
      gymDays: snap.gymDays,
      calendarEvents: [],
      existingStudyBlocks: [],
      walkTimeMinutes: 10,
      wakeTimeLocal: '07:00',
      sleepTimeLocal: '23:00',
      timeZone: 'Asia/Kolkata',
      now: new Date('2026-08-18T00:00:00.000Z'), // 05:30 IST
    });

    assert.ok(gaps.length >= 1, 'Should find free gaps on Tuesday');
    for (const g of gaps) {
      assert.ok(g.durationMinutes >= 45, `Gap ${g.startLocal}-${g.endLocal} must be >= 45m`);
      assert.ok(g.startMin >= 7 * 60, 'Gap must start at or after wake hour');
      assert.ok(g.endMin <= 23 * 60, 'Gap must end at or before sleep hour');
      // Must not overlap 08:50..11:10 (back-to-back 09:00-11:00 classes + 10m walk buffers)
      assert.equal(g.startMin < 11 * 60 + 10 && g.endMin > 8 * 60 + 50, false);
    }

    // Past-time handling: at 22:30 IST there should be zero >=45m gaps before 23:00 sleep
    const lateGaps = findStudyFreeGapsForDate({
      dateLocal: '2026-08-18',
      courses: snap.courses,
      term: snap.academicTerm,
      academicEvents: snap.academicEvents,
      dayOrderOverrides: [],
      attendanceLogs: [],
      messSchedule: snap.messSchedule,
      gymDays: snap.gymDays,
      calendarEvents: [],
      existingStudyBlocks: [],
      walkTimeMinutes: 10,
      wakeTimeLocal: '07:00',
      sleepTimeLocal: '23:00',
      timeZone: 'Asia/Kolkata',
      now: new Date('2026-08-18T17:00:00.000Z'), // 22:30 IST
    });
    assert.equal(lateGaps.length, 0, 'Past-time clamp must eliminate slots before sleep');

    // Midnight wrap edge case: sleep=00:00 clamps cleanly to 24:00 (1440)
    const midnightGaps = findStudyFreeGapsForDate({
      dateLocal: '2026-08-18',
      courses: [],
      term: snap.academicTerm,
      academicEvents: [],
      dayOrderOverrides: [],
      attendanceLogs: [],
      messSchedule: { ...snap.messSchedule, days: {} },
      gymDays: [],
      calendarEvents: [],
      existingStudyBlocks: [],
      walkTimeMinutes: 0,
      wakeTimeLocal: '21:00',
      sleepTimeLocal: '00:00',
      timeZone: 'Asia/Kolkata',
      now: new Date('2026-08-18T15:30:00.000Z'), // 21:00 IST
    });
    assert.equal(midnightGaps.length, 1);
    assert.equal(midnightGaps[0].endLocal, '23:59');
  });

  it('allocates deterministically by priority, splits high-effort <=90m + 10m break, avoids overlap, and preserves accepted blocks on re-plan', () => {
    const snap = makeBaseSnapshot();
    const refNow = new Date('2026-08-18T00:00:00.000Z'); // 05:30 IST

    const run1 = proposeDayStudyBlocks({
      dateLocal: '2026-08-18',
      tasks: snap.tasks,
      courses: snap.courses,
      term: snap.academicTerm,
      academicEvents: snap.academicEvents,
      dayOrderOverrides: [],
      attendanceLogs: [],
      messSchedule: { ...snap.messSchedule, days: {} },
      gymDays: [],
      calendarEvents: [],
      existingStudyBlocks: [],
      walkTimeMinutes: 10,
      wakeTimeLocal: '07:00',
      sleepTimeLocal: '23:00',
      timeZone: 'Asia/Kolkata',
      now: refNow,
    });

    const run2 = proposeDayStudyBlocks({
      dateLocal: '2026-08-18',
      tasks: snap.tasks,
      courses: snap.courses,
      term: snap.academicTerm,
      academicEvents: snap.academicEvents,
      dayOrderOverrides: [],
      attendanceLogs: [],
      messSchedule: { ...snap.messSchedule, days: {} },
      gymDays: [],
      calendarEvents: [],
      existingStudyBlocks: [],
      walkTimeMinutes: 10,
      wakeTimeLocal: '07:00',
      sleepTimeLocal: '23:00',
      timeZone: 'Asia/Kolkata',
      now: refNow,
    });

    // Deterministic output
    assert.deepEqual(run1, run2);
    assert.ok(run1.length >= 2);
    // Highest-priority task (t_high) scheduled first and split <= 90m
    assert.equal(run1[0].taskId, 't_high');
    for (const p of run1) {
      assert.ok(p.durationMinutes <= 90, 'Every study block must be <= 90 min');
    }

    // No overlap between proposed blocks (and at least 10m break between split parts)
    const sorted = run1.slice().sort((a, b) => a.startLocal.localeCompare(b.startLocal));
    for (let i = 1; i < sorted.length; i++) {
      assert.ok(sorted[i - 1].endLocal <= sorted[i].startLocal, 'Proposed blocks must never overlap');
    }

    // Accept the first block, then re-plan: accepted block must not be overlapped or altered
    const accepted: StudyBlock = proposalToAcceptedStudyBlock(run1[0], snap.ownerId, refNow.toISOString());
    const replanned = proposeDayStudyBlocks({
      dateLocal: '2026-08-18',
      tasks: snap.tasks,
      courses: snap.courses,
      term: snap.academicTerm,
      academicEvents: snap.academicEvents,
      dayOrderOverrides: [],
      attendanceLogs: [],
      messSchedule: { ...snap.messSchedule, days: {} },
      gymDays: [],
      calendarEvents: [],
      existingStudyBlocks: [accepted],
      walkTimeMinutes: 10,
      wakeTimeLocal: '07:00',
      sleepTimeLocal: '23:00',
      timeZone: 'Asia/Kolkata',
      now: refNow,
    });
    for (const p of replanned) {
      const overlapsAccepted = p.startLocal < accepted.endLocal && p.endLocal > accepted.startLocal;
      assert.equal(overlapsAccepted, false, 'Re-plan must never overlap accepted blocks');
    }

    // Weekly planner proposes blocks across multiple days
    const week = proposeWeekStudyBlocks({
      startDateLocal: '2026-08-18',
      days: 5,
      tasks: snap.tasks,
      courses: snap.courses,
      term: snap.academicTerm,
      academicEvents: snap.academicEvents,
      dayOrderOverrides: [],
      attendanceLogs: [],
      messSchedule: snap.messSchedule,
      gymDays: snap.gymDays,
      calendarEvents: [],
      existingStudyBlocks: [accepted],
      walkTimeMinutes: 10,
      wakeTimeLocal: '07:00',
      sleepTimeLocal: '23:00',
      timeZone: 'Asia/Kolkata',
      now: refNow,
    });
    assert.ok(week.length >= 2, 'Week planner should propose multiple study blocks');
  });
});

describe('X2: Focus Sessions — End-Timestamp Math, Weekly Aggregation & Effort Suggestions', () => {
  it('computes accurate remaining and elapsed time across backgrounding', () => {
    const startMs = Date.parse('2026-08-18T10:00:00.000Z');
    const endMs = startMs + 25 * 60 * 1000;
    // Simulate tab backgrounded for 18 minutes
    const afterBgMs = startMs + 18 * 60 * 1000;
    assert.equal(computeFocusRemainingSeconds(endMs, afterBgMs), 7 * 60);
    assert.equal(computeElapsedFocusMinutes(startMs, afterBgMs), 18);
    // Past end time clamps cleanly to 0
    assert.equal(computeFocusRemainingSeconds(endMs, endMs + 5000), 0);
  });

  it('aggregates weekly minutes by course and suggests effort updates only after >=3 consistent sessions', () => {
    const snap = makeBaseSnapshot();
    const sessionsFew: FocusSession[] = [
      {
        ownerId: snap.ownerId,
        id: 'fs_1',
        taskId: 't_low',
        courseId: 'c_os',
        title: 'Read Chapter 4 Notes',
        mode: 'pomodoro_25_5',
        plannedMinutes: 45,
        actualMinutes: 75,
        startedAtUtc: '2026-08-16T10:00:00.000Z',
        endedAtUtc: '2026-08-16T11:15:00.000Z',
        dateLocal: '2026-08-16',
        schemaVersion: SCHEMA_VERSION,
      },
      {
        ownerId: snap.ownerId,
        id: 'fs_2',
        taskId: 't_low',
        courseId: 'c_os',
        title: 'Read Chapter 4 Notes',
        mode: 'pomodoro_25_5',
        plannedMinutes: 45,
        actualMinutes: 80,
        startedAtUtc: '2026-08-17T10:00:00.000Z',
        endedAtUtc: '2026-08-17T11:20:00.000Z',
        dateLocal: '2026-08-17',
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    // Fewer than 3 sessions -> no effort suggestion
    assert.equal(computeEffortSuggestions(snap.tasks, sessionsFew).length, 0);

    const sessionsThree: FocusSession[] = [
      ...sessionsFew,
      {
        ownerId: snap.ownerId,
        id: 'fs_3',
        taskId: 't_low',
        courseId: 'c_os',
        title: 'Read Chapter 4 Notes',
        mode: 'deep_50_10',
        plannedMinutes: 50,
        actualMinutes: 85,
        startedAtUtc: '2026-08-18T10:00:00.000Z',
        endedAtUtc: '2026-08-18T11:25:00.000Z',
        dateLocal: '2026-08-18',
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    const estActual = computeTaskEstimateVsActual(snap.tasks[2], sessionsThree);
    assert.equal(estActual.sessionCount, 3);
    assert.equal(estActual.actualMinutes, 240);
    assert.equal(estActual.estimatedMinutes, 45);

    const suggestions = computeEffortSuggestions(snap.tasks, sessionsThree);
    assert.equal(suggestions.length, 1);
    assert.equal(suggestions[0].taskId, 't_low');
    assert.equal(suggestions[0].suggestedEffort, 'medium');

    const weekly = computeWeeklyStudyByCourse(sessionsThree, snap.courses, '2026-08-18');
    assert.equal(weekly.totalMinutes, 240);
    assert.equal(weekly.bars.length, 1);
    assert.equal(weekly.bars[0].code, 'CS302');
  });
});

describe('X3: Exam Prep Mode — Progress, Backward Revision Schedule & Syllabus Schema', () => {
  it('calculates progress, builds backward first-pass + final-review + weak-topic schedule, and validates syllabus JSON', () => {
    const snap = makeBaseSnapshot();
    const exam = snap.academicEvents[0];
    const plan: ExamPrepPlan = {
      ownerId: snap.ownerId,
      id: exam.id,
      examEventId: exam.id,
      courseId: 'c_os',
      topics: [
        { id: 'tp_1', title: 'Process Scheduling', done: true, confidence: 'high' },
        { id: 'tp_2', title: 'Deadlocks & Banker', done: false, confidence: 'low' },
        { id: 'tp_3', title: 'Virtual Memory Paging', done: false, confidence: 'medium' },
      ],
      updatedAtUtc: '2026-08-18T03:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    };

    const progress = computeExamPrepProgress(plan, exam, '2026-08-18');
    assert.equal(progress.daysUntilExam, 7);
    assert.equal(progress.totalTopics, 3);
    assert.equal(progress.doneTopics, 1);
    assert.equal(progress.progressPct, 33);
    assert.equal(progress.weakTopics, 1);

    const rev = generateExamRevisionSchedule({
      exam,
      plan,
      todayLocal: '2026-08-18',
      courses: snap.courses,
      term: snap.academicTerm,
      academicEvents: snap.academicEvents,
      dayOrderOverrides: [],
      attendanceLogs: [],
      messSchedule: snap.messSchedule,
      gymDays: snap.gymDays,
      calendarEvents: [],
      existingStudyBlocks: [],
      walkTimeMinutes: 10,
      wakeTimeLocal: '07:00',
      sleepTimeLocal: '23:00',
      timeZone: 'Asia/Kolkata',
      now: new Date('2026-08-18T00:00:00.000Z'),
    });

    assert.ok(rev.sessions.length >= 3, 'Should schedule first pass, weak repeat, and review pass');
    assert.ok(rev.sessions.some((s) => s.pass === 'first_pass'));
    assert.ok(rev.sessions.some((s) => s.pass === 'weak_repeat' && s.topicId === 'tp_2'));
    assert.ok(rev.sessions.some((s) => s.pass === 'final_review'));
    for (const s of rev.sessions) {
      assert.ok(s.dateLocal < exam.startDate, 'Revision sessions must be strictly before exam date');
    }

    const blk = revisionSessionToStudyBlock(rev.sessions[0], exam, snap.ownerId, '2026-08-18T03:00:00.000Z');
    assert.equal(blk.source, 'exam_prep');
    assert.ok(blk.title.includes(exam.title));

    // No-gap fallback when exam is today
    const sameDayRev = generateExamRevisionSchedule({
      exam: { ...exam, startDate: '2026-08-18', endDate: '2026-08-18' },
      plan,
      todayLocal: '2026-08-18',
      courses: snap.courses,
      term: snap.academicTerm,
      academicEvents: snap.academicEvents,
      dayOrderOverrides: [],
      attendanceLogs: [],
      messSchedule: snap.messSchedule,
      gymDays: snap.gymDays,
      calendarEvents: [],
      existingStudyBlocks: [],
      walkTimeMinutes: 10,
      wakeTimeLocal: '07:00',
      sleepTimeLocal: '23:00',
      timeZone: 'Asia/Kolkata',
    });
    assert.equal(sameDayRev.sessions.length, 0);
    assert.ok(sameDayRev.warning && sameDayRev.warning.length > 10);

    // Strict Zod schema validation
    const okParsed = SyllabusTopicsResponseSchema.safeParse({
      topics: [{ title: 'Deadlocks', suggestedConfidence: 'low' }],
    });
    assert.equal(okParsed.success, true);
    const badParsed = SyllabusTopicsResponseSchema.safeParse({ topics: [] });
    assert.equal(badParsed.success, false);
  });
});

describe('X4: Grades Tracker — Weighted Standing, Final-Needed & CGPA', () => {
  it('calculates standing, weight != 100% warnings, final-needed outcomes, and CGPA with custom scale', () => {
    const partialRecord: CourseGradeRecord = {
      ownerId: 'u_test',
      id: 'c_os',
      courseId: 'c_os',
      credits: 4,
      targetPct: 80,
      components: [
        { id: 'c1', name: 'Quiz 1', weightPct: 20, maxScore: 20, score: 16 }, // 16 / 20
        { id: 'c2', name: 'Midsem', weightPct: 30, maxScore: 50, score: 40 }, // 24 / 30
        { id: 'c3', name: 'Endsem', weightPct: 50, maxScore: 100, score: null },
      ],
      updatedAtUtc: '2026-08-18T03:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    };

    const st = computeCourseStanding(partialRecord, DEFAULT_TEN_POINT_GRADE_SCALE);
    assert.equal(st.totalWeightPct, 100);
    assert.equal(st.weightWarning, null);
    assert.equal(st.gradedWeightPct, 50);
    assert.equal(st.currentNormalizedPct, 80); // 40 / 50 * 100
    assert.equal(st.currentBand?.grade, 'A+');
    assert.equal(st.currentBand?.points, 9);

    // Achievable: need 80% on remaining 50% weight to hold 80%
    const achievable = computeFinalNeededForTarget(partialRecord, 80);
    assert.equal(achievable.status, 'achievable');
    assert.equal(achievable.requiredPctOnRemaining, 80);

    // Impossible: need 110% on remaining 50% to reach 95%
    const impossible = computeFinalNeededForTarget(partialRecord, 95);
    assert.equal(impossible.status, 'impossible');

    // Guaranteed: already earned 40 weighted pts, target 35% -> guaranteed
    const guaranteed = computeFinalNeededForTarget(partialRecord, 35);
    assert.equal(guaranteed.status, 'guaranteed');

    // Weight warning when != 100%
    const underWeight: CourseGradeRecord = {
      ...partialRecord,
      components: partialRecord.components.slice(0, 2),
    };
    const stUnder = computeCourseStanding(underWeight);
    assert.equal(stUnder.totalWeightPct, 50);
    assert.ok(stUnder.weightWarning && stUnder.weightWarning.includes('50%'));

    // CGPA estimate
    const cgpa = computeCgpaEstimate([partialRecord], makeBaseSnapshot().courses);
    assert.equal(cgpa.gradedCourseCount, 1);
    assert.equal(cgpa.cgpa, 9);

    // Custom grade scale lookup
    const customBand = lookupGradeBand(86, [
      { grade: 'S', minPct: 85, points: 10 },
      { grade: 'A', minPct: 70, points: 8 },
    ]);
    assert.equal(customBand.grade, 'S');
    assert.equal(customBand.points, 10);
  });
});

describe('X5: Personal Recurring Reminders — Month-End/Leap-Year Math, Snooze & .ics Export', () => {
  it('handles daily, weekdays, specific_weekdays, every_n_days, and monthly_day across leap/non-leap years', () => {
    assert.equal(isLeapYear(2024), true);
    assert.equal(isLeapYear(2025), false);
    assert.equal(isLeapYear(2000), true);
    assert.equal(isLeapYear(1900), false);
    assert.equal(daysInMonth(2024, 2), 29);
    assert.equal(daysInMonth(2025, 2), 28);

    const base: PersonalReminder = {
      ownerId: 'u_test',
      id: 'rem_1',
      title: 'Pay mess bill',
      timeLocal: '09:00',
      recurrence: 'monthly_day',
      dayOfMonth: 31,
      nextDueDateLocal: '2024-01-31',
      completedDates: [],
      active: true,
      updatedAtUtc: '2024-01-31T00:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    };

    // Leap year Jan 31 -> Feb 29 -> Mar 31
    assert.equal(computeNextReminderDateLocal(base, '2024-01-31'), '2024-02-29');
    assert.equal(computeNextReminderDateLocal(base, '2024-02-29'), '2024-03-31');

    // Non-leap year Jan 31 -> Feb 28 -> Mar 31
    assert.equal(computeNextReminderDateLocal(base, '2025-01-31'), '2025-02-28');
    assert.equal(computeNextReminderDateLocal(base, '2025-02-28'), '2025-03-31');

    // Weekdays: Friday 2026-08-21 -> Monday 2026-08-24
    assert.equal(
      computeNextReminderDateLocal({ ...base, recurrence: 'weekdays' }, '2026-08-21'),
      '2026-08-24'
    );

    // Specific weekdays: Mon/Wed/Fri from Wed 2026-08-19 -> Fri 2026-08-21
    assert.equal(
      computeNextReminderDateLocal(
        { ...base, recurrence: 'specific_weekdays', weekdays: [1, 3, 5] },
        '2026-08-19'
      ),
      '2026-08-21'
    );

    // Every N days: +3
    assert.equal(
      computeNextReminderDateLocal({ ...base, recurrence: 'every_n_days', intervalDays: 3 }, '2026-08-18'),
      '2026-08-21'
    );

    // Due-date check + snooze respect
    assert.equal(isReminderDueOnDate({ ...base, nextDueDateLocal: '2026-08-18' }, '2026-08-18'), true);
    assert.equal(
      isReminderDueOnDate(
        { ...base, nextDueDateLocal: '2026-08-18', snoozedUntilLocal: '2026-08-20' },
        '2026-08-18'
      ),
      false
    );
    assert.equal(
      listRemindersDueOnDate(
        [{ ...base, nextDueDateLocal: '2026-08-18', snoozedUntilLocal: '2026-08-20' }],
        '2026-08-20'
      ).length,
      1
    );

    // .ics export
    const ics = buildPersonalReminderIcs(
      { ...base, nextDueDateLocal: '2026-08-20' },
      'Asia/Kolkata'
    );
    assert.ok(ics.includes('BEGIN:VCALENDAR'));
    assert.ok(ics.includes('SUMMARY:Pay mess bill'));
    assert.ok(ics.includes('RRULE:FREQ=MONTHLY;BYMONTHDAY=31'));
  });
});

describe('X6: Course Contacts — Mailto Templates, Header Safety & Office Hours Today', () => {
  it('renders subject templates safely, rejects CRLF header injection, and filters office hours for today', () => {
    const snap = makeBaseSnapshot();
    const osCourse = snap.courses[0];

    const subj = renderCourseEmailSubject(osCourse, DEFAULT_COURSE_EMAIL_SUBJECT_TEMPLATE);
    assert.ok(subj.includes('[CS302]'));

    const mailto = buildCourseMailtoUrl(osCourse);
    assert.ok(mailto && mailto.startsWith('mailto:rao@college.edu?subject='));
    assert.ok(mailto.includes('CS302'));

    // Reject header injection in email address
    const badMailto = buildCourseMailtoUrl({
      ...osCourse,
      professorEmail: 'rao@college.edu\r\nBcc:evil@attacker.com',
    });
    assert.equal(badMailto, null);

    // Tuesday (day 2) has CS302 office hours; Wednesday (day 3) has CS301
    assert.equal(getOfficeHoursForDay(osCourse, 2).length, 1);
    const tuesdayOffice = getCoursesWithOfficeHoursToday(snap.courses, 2);
    assert.equal(tuesdayOffice.length, 1);
    assert.equal(tuesdayOffice[0].course.code, 'CS302');
  });
});

describe('S6a Common Requirements — Feature Flags, Backup Round-Trip, Voice Registry & 24+ Voice Fixtures', () => {
  it('keeps S6a flags ON by default, S6b lecture/whiteboard OFF, and Google Calendar Writes OFF', () => {
    assert.equal(DEFAULT_FEATURE_FLAGS.googleCalendarWritesEnabled, false);
    assert.equal(DEFAULT_FEATURE_FLAGS.trustRoutineReminderWrites, false);
    assert.equal(DEFAULT_FEATURE_FLAGS.planMyDayEnabled, true);
    assert.equal(DEFAULT_FEATURE_FLAGS.focusSessionsEnabled, true);
    assert.equal(DEFAULT_FEATURE_FLAGS.examPrepEnabled, true);
    assert.equal(DEFAULT_FEATURE_FLAGS.gradesTrackerEnabled, true);
    assert.equal(DEFAULT_FEATURE_FLAGS.personalRemindersEnabled, true);
    assert.equal(DEFAULT_FEATURE_FLAGS.courseContactsEnabled, true);
    assert.equal(DEFAULT_FEATURE_FLAGS.lectureRecapEnabled, false);
    assert.equal(DEFAULT_FEATURE_FLAGS.whiteboardPhotosEnabled, false);
  });

  it('round-trips all 5 S6a collections in CadenceBackupPayload JSON export/import', () => {
    const snap = makeBaseSnapshot();
    const payload: CadenceBackupPayload = {
      schemaVersion: SCHEMA_VERSION,
      exportedAtUtc: '2026-08-18T03:00:00.000Z',
      profile: snap.profile,
      academicTerm: snap.academicTerm,
      academicEvents: snap.academicEvents,
      dayOrderOverrides: [],
      courses: snap.courses,
      attendanceLogs: [],
      tasks: snap.tasks,
      messSchedule: snap.messSchedule,
      gymDays: snap.gymDays,
      workoutLogs: [],
      payments: [],
      recurringDues: [],
      dailyMetrics: [],
      habits: snap.habits,
      studyBlocks: [
        {
          ownerId: snap.ownerId,
          id: 'sb_rt_1',
          title: 'OS Study',
          dateLocal: '2026-08-18',
          startLocal: '16:00',
          endLocal: '17:00',
          durationMinutes: 60,
          status: 'accepted',
          source: 'planner',
          updatedAtUtc: '2026-08-18T03:00:00.000Z',
          schemaVersion: SCHEMA_VERSION,
        },
      ],
      focusSessions: [
        {
          ownerId: snap.ownerId,
          id: 'fs_rt_1',
          taskId: 't_high',
          courseId: 'c_os',
          title: 'OS Project',
          mode: 'pomodoro_25_5',
          plannedMinutes: 25,
          actualMinutes: 25,
          startedAtUtc: '2026-08-18T04:00:00.000Z',
          endedAtUtc: '2026-08-18T04:25:00.000Z',
          dateLocal: '2026-08-18',
          schemaVersion: SCHEMA_VERSION,
        },
      ],
      examPrepPlans: [
        {
          ownerId: snap.ownerId,
          id: 'exam_os_midsem',
          examEventId: 'exam_os_midsem',
          courseId: 'c_os',
          topics: [{ id: 't1', title: 'Deadlocks', done: false, confidence: 'low' }],
          updatedAtUtc: '2026-08-18T03:00:00.000Z',
          schemaVersion: SCHEMA_VERSION,
        },
      ],
      courseGrades: [
        {
          ownerId: snap.ownerId,
          id: 'c_os',
          courseId: 'c_os',
          credits: 4,
          targetPct: 85,
          components: [{ id: 'g1', name: 'Quiz 1', weightPct: 20, maxScore: 20, score: 18 }],
          updatedAtUtc: '2026-08-18T03:00:00.000Z',
          schemaVersion: SCHEMA_VERSION,
        },
      ],
      personalReminders: snap.personalReminders,
    };

    const roundTripped = JSON.parse(JSON.stringify(payload)) as CadenceBackupPayload;
    assert.equal(roundTripped.studyBlocks?.length, 1);
    assert.equal(roundTripped.focusSessions?.length, 1);
    assert.equal(roundTripped.examPrepPlans?.length, 1);
    assert.equal(roundTripped.courseGrades?.length, 1);
    assert.equal(roundTripped.personalReminders?.length, 1);
  });

  it('enforces destructive confirmation on S6a deletes and keeps voice declarations compact', () => {
    assert.equal(VOICE_ACTION_POLICY['studyBlock.delete'], 'confirm');
    assert.equal(VOICE_ACTION_POLICY['focusSession.delete'], 'confirm');
    assert.equal(VOICE_ACTION_POLICY['personalReminder.delete'], 'confirm');

    const decls = generateVoiceToolDeclarations();
    const names = new Set(decls.map((d) => d.toolName));
    for (const expected of [
      'studyBlock_save',
      'studyBlock_delete',
      'focusSession_log',
      'focusSession_delete',
      'examPrep_save',
      'courseGrade_save',
      'personalReminder_save',
      'personalReminder_complete',
      'personalReminder_snooze',
      'personalReminder_delete',
      'course_updateContact',
      'queryStudyPlan',
      'queryFocusSummary',
      'queryExamPrepStatus',
      'queryGradeStanding',
      'queryPersonalReminders',
      'queryCourseContact',
    ]) {
      assert.ok(names.has(expected), `Voice registry missing ${expected}`);
    }

    // Verify compact voice context serialization stays strictly under 3,000-token budget
    const compactContext = JSON.stringify({
      courses: makeBaseSnapshot().courses.map((c) => ({ id: c.id, code: c.code, name: c.name })),
      tasks: makeBaseSnapshot().tasks.map((t) => ({ id: t.id, title: t.title, effort: t.effort })),
      reminders: makeBaseSnapshot().personalReminders?.map((r) => ({ id: r.id, title: r.title })),
      exams: makeBaseSnapshot().academicEvents.map((e) => ({ id: e.id, title: e.title, startDate: e.startDate })),
    });
    const approxTokens = Math.ceil(compactContext.length / 4);
    assert.ok(approxTokens < 3000, `Voice context (${approxTokens} tokens) must stay under 3,000-token cap`);
  });

  it('executes 24 voice fixtures (4 per feature X1–X6) end-to-end with confirmation gates & undo', async () => {
    const h = createVoiceTestHarness();

    const runPlan = (plan: VoiceCommandPlan, confirmed = false) =>
      executeVoiceCommandPlan(
        plan,
        {
          getState: h.getState,
          dispatcher: h.dispatcher,
        },
        {
          now: h.now(),
          confirmedByUser: confirmed,
        }
      );

    // --- X1 (4 fixtures) ---
    // 1. Query study plan today
    const x1q = await runPlan({
      transcript: 'Plan my day',
      calls: [{ id: 'c1', toolName: 'queryStudyPlan', args: { dateLocal: '2026-08-18' } }],
    });
    assert.equal(x1q.status, 'answered');

    // 2. Save study block via flat voice args
    const x1save = await runPlan({
      transcript: 'Schedule a 60 minute study block for OS at 4 PM today',
      calls: [
        {
          id: 'c2',
          toolName: 'studyBlock_save',
          args: { title: 'OS Virtual Memory Block', dateLocal: '2026-08-18', startLocal: '16:00', durationMinutes: 60 },
        },
      ],
    });
    assert.equal(x1save.status, 'executed');
    assert.equal((h.getState().studyBlocks ?? []).length, 1);
    const savedBlockId = h.getState().studyBlocks![0].id;

    // 3. Delete study block requires confirmation first
    const x1delGate = await runPlan({
      transcript: 'Delete my OS study block',
      calls: [{ id: 'c3', toolName: 'studyBlock_delete', args: { id: savedBlockId } }],
    });
    assert.equal(x1delGate.status, 'needs_confirmation');

    // 4. Confirm delete study block executes cleanly
    const x1delOk = await runPlan(
      {
        transcript: 'Delete my OS study block',
        calls: [{ id: 'c4', toolName: 'studyBlock_delete', args: { id: savedBlockId } }],
      },
      true
    );
    assert.equal(x1delOk.status, 'executed');
    assert.equal((h.getState().studyBlocks ?? []).length, 0);

    // --- X2 (4 fixtures) ---
    // 5. Log focus session via flat voice args
    const x2log = await runPlan({
      transcript: 'Log 50 minutes focus on OS Virtual Memory Project',
      calls: [
        {
          id: 'c5',
          toolName: 'focusSession_log',
          args: { taskId: 'OS Virtual Memory Project', actualMinutes: 50, mode: 'deep_50_10' },
        },
      ],
    });
    assert.equal(x2log.status, 'executed');
    assert.equal((h.getState().focusSessions ?? []).length, 1);
    const loggedSessionId = h.getState().focusSessions![0].id;

    // 6. Query weekly focus summary
    const x2q = await runPlan({
      transcript: 'How much have I studied this week',
      calls: [{ id: 'c6', toolName: 'queryFocusSummary', args: { dateLocal: '2026-08-18' } }],
    });
    assert.equal(x2q.status, 'answered');

    // 7. Delete focus session requires confirmation
    const x2delGate = await runPlan({
      transcript: 'Delete that focus session',
      calls: [{ id: 'c7', toolName: 'focusSession_delete', args: { id: loggedSessionId } }],
    });
    assert.equal(x2delGate.status, 'needs_confirmation');

    // 8. Confirm delete focus session
    const x2delOk = await runPlan(
      {
        transcript: 'Delete that focus session',
        calls: [{ id: 'c8', toolName: 'focusSession_delete', args: { id: loggedSessionId } }],
      },
      true
    );
    assert.equal(x2delOk.status, 'executed');
    assert.equal((h.getState().focusSessions ?? []).length, 0);

    // --- X3 (4 fixtures) ---
    // 9. Add exam prep topic via flat voice args
    const x3add = await runPlan({
      transcript: 'Add Deadlocks topic to OS Midsem exam prep',
      calls: [
        {
          id: 'c9',
          toolName: 'examPrep_save',
          args: { examEventId: 'exam_os_midsem', topicTitle: 'Deadlocks', confidence: 'low' },
        },
      ],
    });
    assert.equal(x3add.status, 'executed');

    // 10. Mark topic done via voice
    const x3done = await runPlan({
      transcript: 'Mark Deadlocks done with high confidence for OS Midsem',
      calls: [
        {
          id: 'c10',
          toolName: 'examPrep_save',
          args: { examEventId: 'exam_os_midsem', topicTitle: 'Deadlocks', done: true, confidence: 'high' },
        },
      ],
    });
    assert.equal(x3done.status, 'executed');

    // 11. Query exam prep status for OS Midsem
    const x3q1 = await runPlan({
      transcript: 'How is my OS Midsem prep going',
      calls: [{ id: 'c11', toolName: 'queryExamPrepStatus', args: { examEventId: 'exam_os_midsem' } }],
    });
    assert.equal(x3q1.status, 'answered');

    // 12. Query overall exam prep status
    const x3q2 = await runPlan({
      transcript: 'Show all exam prep plans',
      calls: [{ id: 'c12', toolName: 'queryExamPrepStatus', args: {} }],
    });
    assert.equal(x3q2.status, 'answered');

    // --- X4 (4 fixtures) ---
    // 13. Save course grade component via flat voice args
    const x4add1 = await runPlan({
      transcript: 'I got 42 out of 50 on CS302 Midsem worth 30 percent',
      calls: [
        {
          id: 'c13',
          toolName: 'courseGrade_save',
          args: { courseId: 'CS302', componentName: 'Midsem', weightPct: 30, maxScore: 50, score: 42 },
        },
      ],
    });
    assert.equal(x4add1.status, 'executed');

    // 14. Add ungraded Endsem component
    const x4add2 = await runPlan({
      transcript: 'Add CS302 Endsem worth 70 percent out of 100',
      calls: [
        {
          id: 'c14',
          toolName: 'courseGrade_save',
          args: { courseId: 'CS302', componentName: 'Endsem', weightPct: 70, maxScore: 100 },
        },
      ],
    });
    assert.equal(x4add2.status, 'executed');

    // 15. Query grade standing + what do I need for 85%
    const x4q1 = await runPlan({
      transcript: 'What do I need on the CS302 final to get 85 percent',
      calls: [{ id: 'c15', toolName: 'queryGradeStanding', args: { courseId: 'CS302', targetPct: 85 } }],
    });
    assert.equal(x4q1.status, 'answered');

    // 16. Query overall CGPA standing
    const x4q2 = await runPlan({
      transcript: 'What is my estimated CGPA',
      calls: [{ id: 'c16', toolName: 'queryGradeStanding', args: {} }],
    });
    assert.equal(x4q2.status, 'answered');

    // --- X5 (4 fixtures) ---
    // 17. Create recurring personal reminder
    const x5add = await runPlan({
      transcript: 'Remind me to do laundry every 3 days at 6 PM',
      calls: [
        {
          id: 'c17',
          toolName: 'personalReminder_save',
          args: { title: 'Do laundry', recurrence: 'every_n_days', intervalDays: 3, timeLocal: '18:00' },
        },
      ],
    });
    assert.equal(x5add.status, 'executed');

    // 18. Snooze reminder by 1 day
    const x5snooze = await runPlan({
      transcript: 'Snooze refill water bottle by 1 day',
      calls: [{ id: 'c18', toolName: 'personalReminder_snooze', args: { id: 'rem_water', days: 1 } }],
    });
    assert.equal(x5snooze.status, 'executed');

    // 19. Complete reminder
    const x5done = await runPlan({
      transcript: 'Mark refill water bottle done',
      calls: [{ id: 'c19', toolName: 'personalReminder_complete', args: { id: 'rem_water', dateLocal: '2026-08-18' } }],
    });
    assert.equal(x5done.status, 'executed');

    // 20. Query personal reminders + verify delete gate
    const x5q = await runPlan({
      transcript: 'What reminders do I have today',
      calls: [{ id: 'c20', toolName: 'queryPersonalReminders', args: { dateLocal: '2026-08-18' } }],
    });
    assert.equal(x5q.status, 'answered');
    const x5delGate = await runPlan({
      transcript: 'Delete refill water bottle reminder',
      calls: [{ id: 'c20b', toolName: 'personalReminder_delete', args: { id: 'rem_water' } }],
    });
    assert.equal(x5delGate.status, 'needs_confirmation');

    // --- X6 (4 fixtures) ---
    // 21. Query course contact for CS302
    const x6q1 = await runPlan({
      transcript: 'Who teaches CS302 and what is their email',
      calls: [{ id: 'c21', toolName: 'queryCourseContact', args: { courseId: 'CS302' } }],
    });
    assert.equal(x6q1.status, 'answered');

    // 22. Query office hours today
    const x6q2 = await runPlan({
      transcript: 'Which professors have office hours today',
      calls: [{ id: 'c22', toolName: 'queryCourseContact', args: { dateLocal: '2026-08-18' } }],
    });
    assert.equal(x6q2.status, 'answered');

    // 23. Update course contact professor email (F2: replacing non-empty email requires 1-tap confirm with old/new values)
    const x6updPlan: VoiceCommandPlan = {
      transcript: 'Update CS301 professor email to dr.nair@iit.ac.in',
      calls: [
        {
          id: 'c23',
          toolName: 'course_updateContact',
          args: { courseId: 'CS301', professorEmail: 'dr.nair@iit.ac.in' },
        },
      ],
    };
    const x6updGate = await runPlan(x6updPlan, false);
    assert.equal(x6updGate.status, 'needs_confirmation');
    if (x6updGate.status === 'needs_confirmation') {
      assert.equal(x6updGate.pendingActions[0].overwriteDiffs?.[0]?.oldValue, 'nair@college.edu');
      assert.equal(x6updGate.pendingActions[0].overwriteDiffs?.[0]?.newValue, 'dr.nair@iit.ac.in');
    }
    const x6upd = await runPlan(x6updPlan, true);
    assert.equal(x6upd.status, 'executed');
    assert.equal(h.getState().courses.find((c) => c.id === 'c_dbms')?.professorEmail, 'dr.nair@iit.ac.in');

    // 24. Undo last voice contact update restores previous email
    const undoRes = await h.dispatcher.undoLast();
    assert.equal(undoRes.ok, true);
    assert.equal(h.getState().courses.find((c) => c.id === 'c_dbms')?.professorEmail, 'nair@college.edu');
  });
});
