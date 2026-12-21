import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ACTION_REGISTRY,
  ActionUndoStack,
  MAX_UNDO_STACK_SIZE,
  createActionDispatcher,
  listRegisteredActions,
  listRegisteredQueries,
  queryAttendanceSummary,
  queryCourseAttendanceRisk,
  queryDailyHabitsStatus,
  queryFreeSlots,
  queryLocalSearch,
  queryNextClass,
  queryPendingTasks,
  querySpendingSummary,
  queryTodaySchedule,
  queryTodayWorkout,
  queryUpcomingDeadlines,
  queryWeekWorkload,
  queryWorkoutSummary,
  type ActionExecutionContext,
  type ActionInputMap,
  type ActionName,
  type CadenceStateSnapshot,
} from '../../actions';
import { createStarterGymDays } from '../../data/exercises';
import {
  createDefaultAcademicTerm,
  createDefaultProfile,
  createSampleCampusData,
} from '../../data/sampleCampus';
import { createDefaultHabits } from '../habits';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type Course,
  type DailyHabit,
  type DayOrderOverride,
  type PaymentItem,
  type PaymentReviewItem,
  type RecurringDue,
  type TaskItem,
  type WorkoutLog,
} from '../../types/cadence';

interface MockPersistenceCall {
  op: 'persist' | 'delete' | 'persistHabitsBatch';
  collection: string;
  docId: string;
}

function createTestHarness(seedNowIso = '2026-08-18T04:30:00.000Z') {
  const ownerId = 'owner_test_uid';
  const sample = createSampleCampusData(ownerId);
  const gymDays = createStarterGymDays(ownerId);
  const habits = createDefaultHabits(ownerId);

  let state: CadenceStateSnapshot = {
    ownerId,
    profile: { ...createDefaultProfile(ownerId), timeZone: 'Asia/Kolkata' },
    academicTerm: {
      ...createDefaultAcademicTerm(ownerId),
      semesterStartDate: '2026-08-01',
      semesterEndDate: '2026-12-15',
    },
    academicEvents: [
      {
        ownerId,
        id: 'ev_seed_exam',
        type: 'exam',
        title: 'CS304 Midsem Exam',
        startDate: '2026-08-21',
        endDate: '2026-08-21',
        allDay: false,
        courseId: sample.courses[0].id,
        startTimeLocal: '10:00',
        room: 'LH-101',
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        isSample: false,
        schemaVersion: SCHEMA_VERSION,
      },
      ...sample.academicEvents,
    ],
    dayOrderOverrides: [
      {
        ownerId,
        dateLocal: '2026-08-22',
        followsDayOfWeek: 2,
        label: 'Saturday follows Tuesday timetable',
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        isSample: false,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    courses: sample.courses.map((c, idx) => (idx === 0 ? { ...c, isSample: false } : c)),
    attendanceLogs: [...sample.attendanceLogs],
    tasks: [
      {
        ownerId,
        id: 'task_seed_real',
        title: 'Submit OS lab report',
        courseId: sample.courses[0].id,
        dueAtUtc: '2026-08-20T12:30:00.000Z',
        hasDueTime: true,
        effort: 'high',
        completed: false,
        source: 'manual',
        subtasksById: {},
        archived: false,
        isSample: false,
        firstSeenAt: '2026-08-17T06:00:00.000Z',
        openedAt: null,
        updatedAtUtc: seedNowIso,
        schemaVersion: SCHEMA_VERSION,
      },
      ...sample.tasks,
    ],
    messSchedule: { ...sample.messSchedule },
    gymDays,
    workoutLogs: [
      {
        ownerId,
        id: '2026-08-17_1',
        dateLocal: '2026-08-17',
        sessionIndex: 1,
        dayOfWeek: 1,
        focusTitle: 'Push Day',
        durationMinutes: 55,
        exercises: [{ exerciseId: 'ex_bench', sets: 3, reps: '8', weightKg: 60, completedSets: 3 }],
        loggedAtUtc: '2026-08-17T13:00:00.000Z',
        isSample: false,
        schemaVersion: SCHEMA_VERSION,
      },
      ...sample.workoutLogs,
    ],
    payments: [
      {
        ownerId,
        id: 'pay_seed_1',
        amount: 240,
        currency: 'INR',
        merchant: 'Campus Cafe',
        category: 'Food',
        paymentMethod: 'UPI',
        source: 'manual',
        timestampUtc: '2026-08-18T03:00:00.000Z',
        isSample: false,
        schemaVersion: SCHEMA_VERSION,
      },
      ...sample.payments,
    ],
    paymentReviewQueue: [
      {
        id: 'prq_seed_1',
        emailId: 'gmail_alert_1',
        amount: 185,
        merchant: 'Swiggy Instamart',
        category: 'Food',
        paymentMethod: 'UPI',
        timestampUtc: '2026-08-18T04:00:00.000Z',
        snippet: 'Debited Rs 185 via UPI',
      },
    ],
    recurringDues: [
      {
        ownerId,
        id: 'due_seed_1',
        title: 'Hostel Mess Bill',
        amount: 4500,
        dueDateLocal: '2026-09-01',
        paid: false,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    dailyMetrics: [
      {
        ownerId,
        dateLocal: '2026-08-18',
        steps: 6400,
        sleepHours: 7.2,
        source: 'manual',
        updatedAtUtc: seedNowIso,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    habits,
    calendarEvents: [
      {
        id: 'gcal_seed_1',
        summary: 'CS304 Extra Tutorial',
        startIso: '2026-08-18T10:30:00.000Z',
        endIso: '2026-08-18T11:30:00.000Z',
        allDay: false,
      },
    ],
    emailDigest: [
      {
        id: 'mail_seed_1',
        from: 'academics@campus.edu',
        senderCategory: 'Exam Cell',
        subject: 'Midsem Seating Plan',
        snippet: 'Room LH-101 assigned',
        dateUtc: '2026-08-18T02:00:00.000Z',
        firstSeenAtUtc: '2026-08-18T02:05:00.000Z',
        opened: false,
      },
    ],
    emailReviewQueue: [
      {
        id: 'emrev_seed_1',
        messageId: 'gmail_msg_seed_1',
        from: 'prof.sharma@campus.edu',
        subject: 'OS Lab 4 Deadline',
        receivedAtUtc: '2026-08-18T02:00:00.000Z',
        firstSeenAt: '2026-08-18T02:05:00.000Z',
        opened: false,
        category: 'assignment',
        title: 'Submit OS Lab 4',
        summary: 'Upload PDF report before 5 PM Friday.',
        dateLocal: '2026-08-21',
        timeLocal: '17:00',
        confidence: 'high',
        status: 'pending',
      },
    ],
    processedEmailIds: [],
    processedPaymentEmailIds: [],
    studyBlocks: [
      {
        ownerId,
        id: 'sb_seed_1',
        title: 'Revise OS Scheduling',
        dateLocal: '2026-08-18',
        startLocal: '16:00',
        endLocal: '16:45',
        durationMinutes: 45,
        status: 'accepted',
        source: 'planner',
        updatedAtUtc: seedNowIso,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    focusSessions: [
      {
        ownerId,
        id: 'fs_seed_1',
        taskId: 'task_seed_real',
        courseId: sample.courses[0].id,
        title: 'Submit OS lab report',
        mode: 'pomodoro_25_5',
        plannedMinutes: 25,
        actualMinutes: 25,
        startedAtUtc: '2026-08-18T02:00:00.000Z',
        endedAtUtc: '2026-08-18T02:25:00.000Z',
        dateLocal: '2026-08-18',
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    examPrepPlans: [],
    courseGrades: [],
    personalReminders: [
      {
        ownerId,
        id: 'prem_seed_1',
        title: 'Call parents',
        timeLocal: '20:00',
        recurrence: 'daily',
        nextDueDateLocal: '2026-08-18',
        completedDates: [],
        active: true,
        updatedAtUtc: seedNowIso,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    splitPeople: [
      {
        ownerId,
        id: 'sp_seed_1',
        name: 'Aarav',
        updatedAtUtc: seedNowIso,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    splitExpenses: [
      {
        ownerId,
        id: 'sexp_seed_1',
        title: 'Canteen Snacks',
        totalPaise: 20000,
        paidByPersonId: 'me',
        splitMode: 'equal',
        shares: [
          { personId: 'me', amountPaise: 10000 },
          { personId: 'sp_seed_1', amountPaise: 10000 },
        ],
        dateLocal: '2026-08-18',
        category: 'Food',
        updatedAtUtc: seedNowIso,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    splitSettlements: [],
    whiteboardNotes: [
      {
        ownerId,
        id: 'wb_seed_1',
        title: 'OS Scheduling Board',
        dateLocal: '2026-08-18',
        extractedText: 'Round Robin quantum = 4ms',
        keyPoints: ['Avoid starvation'],
        extractedByAi: false,
        imageSizeBytes: 12000,
        updatedAtUtc: seedNowIso,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    lectureRecaps: [
      {
        ownerId,
        id: 'lrec_seed_1',
        title: 'OS Virtual Memory Lecture',
        dateLocal: '2026-08-18',
        durationSeconds: 900,
        summaryBullets: ['Paging avoids external fragmentation'],
        keyTerms: ['TLB', 'Page Fault'],
        examHints: ['Know multi-level page table size formula'],
        extractedTasks: [],
        audioKept: false,
        updatedAtUtc: seedNowIso,
        schemaVersion: SCHEMA_VERSION,
      },
    ],
  };

  const persistenceCalls: MockPersistenceCall[] = [];
  const undoStack = new ActionUndoStack();
  let undoChangeEvents = 0;

  const ctx: ActionExecutionContext = {
    getState: () => state,
    applyPatch: (patch) => {
      state = { ...state, ...patch };
    },
    persistDoc: async (collection, docId) => {
      persistenceCalls.push({ op: 'persist', collection, docId });
    },
    deleteDoc: async (collection, docId) => {
      persistenceCalls.push({ op: 'delete', collection, docId });
    },
    persistHabitsBatch: async (list) => {
      persistenceCalls.push({ op: 'persistHabitsBatch', collection: 'habits', docId: `batch(${list.length})` });
    },
    now: () => new Date(seedNowIso),
  };

  const dispatcher = createActionDispatcher(ctx, undoStack, () => {
    undoChangeEvents += 1;
  });

  return {
    getState: () => state,
    persistenceCalls,
    undoStack,
    getUndoChangeEvents: () => undoChangeEvents,
    dispatcher,
  };
}

interface ActionTestSpec<K extends ActionName = ActionName> {
  validInput: (state: CadenceStateSnapshot) => ActionInputMap[K];
  invalidInput: unknown;
  assertApplied: (before: CadenceStateSnapshot, after: CadenceStateSnapshot, calls: MockPersistenceCall[]) => void;
  assertUndone: (before: CadenceStateSnapshot, afterUndo: CadenceStateSnapshot, calls: MockPersistenceCall[]) => void;
}

const ACTION_TEST_SPECS: { [K in ActionName]: ActionTestSpec<K> } = {
  'profile.update': {
    validInput: () => ({ patch: { defaultTargetAttendancePct: 85, theme: 'dark' } }),
    invalidInput: { patch: 'invalid' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.profile.defaultTargetAttendancePct, 85);
      assert.equal(after.profile.theme, 'dark');
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'settings' && c.docId === 'profile'));
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.profile.defaultTargetAttendancePct, before.profile.defaultTargetAttendancePct);
      assert.equal(afterUndo.profile.theme, before.profile.theme);
    },
  },

  'academicTerm.update': {
    validInput: () => ({ patch: { semesterEndDate: '2026-12-22' } }),
    invalidInput: { patch: { semesterEndDate: '2026-02-31' } },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.academicTerm.semesterEndDate, '2026-12-22');
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'settings' && c.docId === 'academicTerm'));
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.academicTerm.semesterEndDate, before.academicTerm.semesterEndDate);
    },
  },

  'course.save': {
    validInput: (state) => {
      const course: Course = {
        ownerId: state.ownerId,
        id: 'course_new_cs401',
        code: 'CS401',
        name: 'Distributed Systems',
        color: '#2563EB',
        location: 'LH-204',
        scheduleBlocksById: {
          b1: { blockId: 'b1', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' },
        },
        schemaVersion: SCHEMA_VERSION,
      };
      return { course };
    },
    invalidInput: { course: { id: '', code: 'CS401', name: '' } },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.courses.some((c) => c.id === 'course_new_cs401'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'courses' && c.docId === 'course_new_cs401'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.courses.some((c) => c.id === 'course_new_cs401'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'courses' && c.docId === 'course_new_cs401'));
    },
  },

  'course.delete': {
    validInput: (state) => ({ courseId: state.courses[0].id }),
    invalidInput: { courseId: '' },
    assertApplied: (before, after, calls) => {
      assert.equal(after.courses.some((c) => c.id === before.courses[0].id), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'courses' && c.docId === before.courses[0].id));
    },
    assertUndone: (before, afterUndo, calls) => {
      assert.ok(afterUndo.courses.some((c) => c.id === before.courses[0].id));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'courses' && c.docId === before.courses[0].id));
    },
  },

  'attendance.setStatus': {
    validInput: (state) => ({
      courseId: state.courses[0].id,
      blockId: Object.values(state.courses[0].scheduleBlocksById)[0]?.blockId ?? 'blk_1',
      dateLocal: '2026-08-18',
      status: 'attended',
    }),
    invalidInput: { courseId: 'c1', blockId: 'b1', dateLocal: '2026-02-30', status: 'invalid_status' },
    assertApplied: (before, after, calls) => {
      assert.ok(after.attendanceLogs.some((l) => l.courseId === before.courses[0].id && l.dateLocal === '2026-08-18' && l.status === 'attended'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'attendanceLogs'));
    },
    assertUndone: (before, afterUndo) => {
      assert.deepEqual(afterUndo.attendanceLogs, before.attendanceLogs);
    },
  },

  'task.save': {
    validInput: (state) => {
      const task: TaskItem = {
        ownerId: state.ownerId,
        id: 'task_new_1',
        title: 'Finish DBMS Normalization Sheet',
        dueAtUtc: '2026-08-21T11:30:00.000Z',
        hasDueTime: true,
        effort: 'high',
        completed: false,
        source: 'manual',
        subtasksById: {},
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      };
      return { task };
    },
    invalidInput: { task: { id: 'task_bad', title: '   ' } },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.tasks.some((t) => t.id === 'task_new_1'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'tasks' && c.docId === 'task_new_1'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.tasks.some((t) => t.id === 'task_new_1'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'tasks' && c.docId === 'task_new_1'));
    },
  },

  'task.delete': {
    validInput: () => ({ taskId: 'task_seed_real' }),
    invalidInput: { taskId: '' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.tasks.some((t) => t.id === 'task_seed_real'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'tasks' && c.docId === 'task_seed_real'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.ok(afterUndo.tasks.some((t) => t.id === 'task_seed_real'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'tasks' && c.docId === 'task_seed_real'));
    },
  },

  'task.markOpened': {
    validInput: () => ({ taskId: 'task_seed_real' }),
    invalidInput: { taskId: 42 },
    assertApplied: (_b, after, calls) => {
      const found = after.tasks.find((t) => t.id === 'task_seed_real');
      assert.ok(found?.openedAt);
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'tasks' && c.docId === 'task_seed_real'));
    },
    assertUndone: (_b, afterUndo) => {
      const found = afterUndo.tasks.find((t) => t.id === 'task_seed_real');
      assert.equal(found?.openedAt, null);
    },
  },

  'academicEvent.save': {
    validInput: (state) => {
      const event: AcademicEvent = {
        ownerId: state.ownerId,
        id: 'ev_new_holiday',
        type: 'holiday',
        title: 'Independence Day',
        startDate: '2026-08-15',
        endDate: '2026-08-15',
        allDay: true,
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        schemaVersion: SCHEMA_VERSION,
      };
      return { event };
    },
    invalidInput: { event: { id: 'ev_bad', title: 'Bad', startDate: 'not-a-date', endDate: '2026-08-15' } },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.academicEvents.some((e) => e.id === 'ev_new_holiday'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'academicEvents' && c.docId === 'ev_new_holiday'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.academicEvents.some((e) => e.id === 'ev_new_holiday'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'academicEvents' && c.docId === 'ev_new_holiday'));
    },
  },

  'academicEvent.delete': {
    validInput: () => ({ eventId: 'ev_seed_exam' }),
    invalidInput: { eventId: '' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.academicEvents.some((e) => e.id === 'ev_seed_exam'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'academicEvents' && c.docId === 'ev_seed_exam'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.ok(afterUndo.academicEvents.some((e) => e.id === 'ev_seed_exam'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'academicEvents' && c.docId === 'ev_seed_exam'));
    },
  },

  'dayOrderOverride.save': {
    validInput: (state) => {
      const override: DayOrderOverride = {
        ownerId: state.ownerId,
        dateLocal: '2026-08-29',
        followsDayOfWeek: 3,
        label: 'Compensatory Wednesday classes',
        source: 'manual',
        confidence: 'high',
        confirmed: true,
        schemaVersion: SCHEMA_VERSION,
      };
      return { override };
    },
    invalidInput: { override: { dateLocal: '2026-13-99' } },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.dayOrderOverrides.some((o) => o.dateLocal === '2026-08-29'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'dayOrderOverrides' && c.docId === '2026-08-29'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.dayOrderOverrides.some((o) => o.dateLocal === '2026-08-29'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'dayOrderOverrides' && c.docId === '2026-08-29'));
    },
  },

  'dayOrderOverride.delete': {
    validInput: () => ({ dateLocal: '2026-08-22' }),
    invalidInput: { dateLocal: 'invalid-date' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.dayOrderOverrides.some((o) => o.dateLocal === '2026-08-22'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'dayOrderOverrides' && c.docId === '2026-08-22'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.ok(afterUndo.dayOrderOverrides.some((o) => o.dateLocal === '2026-08-22'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'dayOrderOverrides' && c.docId === '2026-08-22'));
    },
  },

  'workoutLog.save': {
    validInput: (state) => {
      const log: WorkoutLog = {
        ownerId: state.ownerId,
        id: '2026-08-18_1',
        dateLocal: '2026-08-18',
        sessionIndex: 1,
        dayOfWeek: 2,
        focusTitle: 'Pull Day',
        durationMinutes: 60,
        exercises: [{ exerciseId: 'ex_pullups', sets: 3, reps: '10', weightKg: 0, completedSets: 3 }],
        loggedAtUtc: '2026-08-18T13:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      };
      return { log };
    },
    invalidInput: { log: { dateLocal: '2026-08-18', sessionIndex: 0 } },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.workoutLogs.some((w) => w.id === '2026-08-18_1'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'workoutLogs' && c.docId === '2026-08-18_1'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.workoutLogs.some((w) => w.id === '2026-08-18_1'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'workoutLogs' && c.docId === '2026-08-18_1'));
    },
  },

  'workoutLog.delete': {
    validInput: () => ({ logId: '2026-08-17_1' }),
    invalidInput: { logId: '' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.workoutLogs.some((w) => w.id === '2026-08-17_1'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'workoutLogs' && c.docId === '2026-08-17_1'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.ok(afterUndo.workoutLogs.some((w) => w.id === '2026-08-17_1'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'workoutLogs' && c.docId === '2026-08-17_1'));
    },
  },

  'messSchedule.save': {
    validInput: (state) => ({
      mess: {
        ...state.messSchedule,
        cycleWeeks: 2,
        isSample: false,
      },
    }),
    invalidInput: { mess: null },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.messSchedule.cycleWeeks, 2);
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'settings' && c.docId === 'messSchedule'));
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.messSchedule.cycleWeeks, before.messSchedule.cycleWeeks);
    },
  },

  'gymDay.save': {
    validInput: (state) => ({
      day: {
        ...state.gymDays[0],
        focusTitle: 'Updated Upper Power',
      },
    }),
    invalidInput: { day: { dayOfWeek: 9 } },
    assertApplied: (before, after, calls) => {
      const d = after.gymDays.find((g) => g.dayOfWeek === before.gymDays[0].dayOfWeek);
      assert.equal(d?.focusTitle, 'Updated Upper Power');
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'gymDays' && c.docId === `day_${before.gymDays[0].dayOfWeek}`));
    },
    assertUndone: (before, afterUndo) => {
      const d = afterUndo.gymDays.find((g) => g.dayOfWeek === before.gymDays[0].dayOfWeek);
      assert.equal(d?.focusTitle, before.gymDays[0].focusTitle);
    },
  },

  'supplements.save': {
    validInput: (state) => ({
      supplements: [
        {
          id: 'sup_1',
          name: 'Multivitamin',
          dose: '1 tab',
          timeLocal: '08:00',
          daysOfWeek: [1, 2, 3, 4, 5],
          reminderEnabled: true,
          reminderMinutesBefore: 15,
          ownerId: state.ownerId,
          schemaVersion: SCHEMA_VERSION,
        },
      ],
    }),
    invalidInput: { supplements: 'not an array' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.supplements?.length, 1);
      assert.equal(after.supplements?.[0]?.name, 'Multivitamin');
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'supplements' && c.docId === 'list'));
    },
    assertUndone: (before, afterUndo) => {
      assert.deepStrictEqual(afterUndo.supplements, before.supplements);
    },
  },

  'payment.save': {
    validInput: (state) => {
      const payment: PaymentItem = {
        ownerId: state.ownerId,
        id: 'pay_new_coffee',
        amount: 95,
        currency: 'INR',
        merchant: 'Night Canteen',
        category: 'Food',
        paymentMethod: 'UPI',
        source: 'manual',
        timestampUtc: '2026-08-18T14:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      };
      return { payment };
    },
    invalidInput: { payment: { id: 'pay_bad', amount: -50, merchant: '' } },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.payments.some((p) => p.id === 'pay_new_coffee'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'payments' && c.docId === 'pay_new_coffee'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.payments.some((p) => p.id === 'pay_new_coffee'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'payments' && c.docId === 'pay_new_coffee'));
    },
  },

  'payment.delete': {
    validInput: () => ({ paymentId: 'pay_seed_1' }),
    invalidInput: { paymentId: '' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.payments.some((p) => p.id === 'pay_seed_1'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'payments' && c.docId === 'pay_seed_1'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.ok(afterUndo.payments.some((p) => p.id === 'pay_seed_1'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'payments' && c.docId === 'pay_seed_1'));
    },
  },

  'paymentReview.add': {
    validInput: () => {
      const item: PaymentReviewItem = {
        id: 'prq_new_2',
        emailId: 'gmail_alert_2',
        amount: 240,
        merchant: 'Campus Cafe Duplicate',
        category: 'Food',
        paymentMethod: 'UPI',
        timestampUtc: '2026-08-18T03:15:00.000Z',
        snippet: 'Debited Rs 240',
      };
      return { item };
    },
    invalidInput: { item: { id: '' } },
    assertApplied: (_b, after) => {
      const added = after.paymentReviewQueue.find((q) => q.id === 'prq_new_2');
      assert.ok(added);
      assert.equal(added?.possibleDuplicateOfId, 'pay_seed_1');
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal(afterUndo.paymentReviewQueue.some((q) => q.id === 'prq_new_2'), false);
    },
  },

  'paymentReview.approve': {
    validInput: () => ({ id: 'prq_seed_1' }),
    invalidInput: { id: '' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.paymentReviewQueue.some((q) => q.id === 'prq_seed_1'), false);
      assert.ok(after.payments.some((p) => p.externalEmailId === 'gmail_alert_1'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'payments'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.ok(afterUndo.paymentReviewQueue.some((q) => q.id === 'prq_seed_1'));
      assert.equal(afterUndo.payments.some((p) => p.externalEmailId === 'gmail_alert_1'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'payments'));
    },
  },

  'paymentReview.dismiss': {
    validInput: () => ({ id: 'prq_seed_1' }),
    invalidInput: { id: '' },
    assertApplied: (_b, after) => {
      assert.equal(after.paymentReviewQueue.some((q) => q.id === 'prq_seed_1'), false);
    },
    assertUndone: (_b, afterUndo) => {
      assert.ok(afterUndo.paymentReviewQueue.some((q) => q.id === 'prq_seed_1'));
    },
  },

  'recurringDue.save': {
    validInput: (state) => {
      const due: RecurringDue = {
        ownerId: state.ownerId,
        id: 'due_new_wifi',
        title: 'Hostel WiFi Plan',
        amount: 600,
        dueDateLocal: '2026-09-05',
        paid: false,
        schemaVersion: SCHEMA_VERSION,
      };
      return { due };
    },
    invalidInput: { due: { id: 'due_bad', title: '' } },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.recurringDues.some((d) => d.id === 'due_new_wifi'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'recurringDues' && c.docId === 'due_new_wifi'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.recurringDues.some((d) => d.id === 'due_new_wifi'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'recurringDues' && c.docId === 'due_new_wifi'));
    },
  },

  'recurringDue.delete': {
    validInput: () => ({ dueId: 'due_seed_1' }),
    invalidInput: { dueId: '' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.recurringDues.some((d) => d.id === 'due_seed_1'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'recurringDues' && c.docId === 'due_seed_1'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.ok(afterUndo.recurringDues.some((d) => d.id === 'due_seed_1'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'recurringDues' && c.docId === 'due_seed_1'));
    },
  },

  'dailyMetric.save': {
    validInput: () => ({
      patch: {
        dateLocal: '2026-08-19',
        steps: 9100,
        sleepHours: 7.5,
        source: 'manual',
      },
    }),
    invalidInput: { patch: { dateLocal: 'bad-date', source: 'manual' } },
    assertApplied: (_b, after, calls) => {
      const m = after.dailyMetrics.find((x) => x.dateLocal === '2026-08-19');
      assert.equal(m?.steps, 9100);
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'dailyMetrics' && c.docId === '2026-08-19'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.dailyMetrics.some((x) => x.dateLocal === '2026-08-19'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'dailyMetrics' && c.docId === '2026-08-19'));
    },
  },

  'habit.save': {
    validInput: (state) => {
      const habit: DailyHabit = {
        ownerId: state.ownerId,
        id: 'habit_new_read',
        title: 'Read 20 pages',
        category: 'personal',
        completedDates: [],
        createdAtUtc: '2026-08-18T00:00:00.000Z',
        updatedAtUtc: '2026-08-18T00:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      };
      return { habit };
    },
    invalidInput: { habit: { id: '', title: '' } },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.habits.some((h) => h.id === 'habit_new_read'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'habits' && c.docId === 'habit_new_read'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.habits.some((h) => h.id === 'habit_new_read'), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'habits' && c.docId === 'habit_new_read'));
    },
  },

  'habit.toggle': {
    validInput: (state) => ({ habitId: state.habits[0].id, dateLocal: '2026-08-18' }),
    invalidInput: { habitId: '', dateLocal: '2026-02-30' },
    assertApplied: (before, after, calls) => {
      const id = before.habits[0].id;
      const h = after.habits.find((x) => x.id === id);
      assert.ok(h?.completedDates.includes('2026-08-18'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'habits' && c.docId === id));
    },
    assertUndone: (before, afterUndo) => {
      const id = before.habits[0].id;
      const h = afterUndo.habits.find((x) => x.id === id);
      assert.deepEqual(h?.completedDates, before.habits[0].completedDates);
    },
  },

  'habit.setAllForDate': {
    validInput: () => ({ dateLocal: '2026-08-18', completed: true }),
    invalidInput: { dateLocal: '2026-08-18', completed: 'yes' },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.habits.length > 0);
      assert.ok(after.habits.every((h) => h.completedDates.includes('2026-08-18')));
      assert.ok(calls.some((c) => c.op === 'persistHabitsBatch' && c.collection === 'habits'));
    },
    assertUndone: (before, afterUndo) => {
      assert.deepEqual(afterUndo.habits, before.habits);
    },
  },

  'habit.delete': {
    validInput: (state) => ({ habitId: state.habits[0].id }),
    invalidInput: { habitId: '' },
    assertApplied: (before, after, calls) => {
      assert.equal(after.habits.some((h) => h.id === before.habits[0].id), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'habits' && c.docId === before.habits[0].id));
    },
    assertUndone: (before, afterUndo, calls) => {
      assert.ok(afterUndo.habits.some((h) => h.id === before.habits[0].id));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'habits' && c.docId === before.habits[0].id));
    },
  },

  'email.markOpened': {
    validInput: () => ({ emailId: 'mail_seed_1' }),
    invalidInput: { emailId: '' },
    assertApplied: (_b, after) => {
      assert.equal(after.emailDigest.find((e) => e.id === 'mail_seed_1')?.opened, true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal(afterUndo.emailDigest.find((e) => e.id === 'mail_seed_1')?.opened, false);
    },
  },

  'calendarEvent.linkCourse': {
    validInput: (state) => ({ eventId: 'gcal_seed_1', courseId: state.courses[0].id }),
    invalidInput: { eventId: '', courseId: '' },
    assertApplied: (before, after) => {
      assert.equal(after.calendarEvents.find((e) => e.id === 'gcal_seed_1')?.linkedCourseId, before.courses[0].id);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal(afterUndo.calendarEvents.find((e) => e.id === 'gcal_seed_1')?.linkedCourseId, undefined);
    },
  },

  'sampleData.loadWeek': {
    validInput: () => ({}),
    invalidInput: 'not-an-object',
    assertApplied: (_b, after) => {
      assert.ok(after.courses.length > 0);
      assert.ok(after.courses.every((c) => c.isSample));
    },
    assertUndone: (before, afterUndo) => {
      assert.deepEqual(afterUndo.courses, before.courses);
      assert.deepEqual(afterUndo.tasks, before.tasks);
    },
  },

  'sampleData.clear': {
    validInput: () => ({}),
    invalidInput: 'not-an-object',
    assertApplied: (_b, after) => {
      assert.equal(after.courses.some((c) => c.isSample), false);
      assert.equal(after.tasks.some((t) => t.isSample), false);
      assert.ok(after.tasks.some((t) => t.id === 'task_seed_real'), 'real student task must survive sampleData.clear');
    },
    assertUndone: (before, afterUndo) => {
      assert.deepEqual(afterUndo.courses, before.courses);
      assert.deepEqual(afterUndo.tasks, before.tasks);
      assert.deepEqual(afterUndo.messSchedule, before.messSchedule);
    },
  },

  navigateTo: {
    validInput: () => ({ tab: 'timetable', subtab: 'calendar' }),
    invalidInput: { tab: 'nonexistent_tab' },
    assertApplied: (_b, after) => {
      assert.equal(after.activeTab, 'timetable');
      assert.equal(after.subtabHint, 'calendar');
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.activeTab, before.activeTab ?? 'today');
      assert.equal(afterUndo.subtabHint, before.subtabHint);
    },
  },

  setLayer: {
    validInput: () => ({ layer: 'meals', enabled: true }),
    invalidInput: { layer: 'unknown_layer', enabled: 'yes' },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.profile.calendarLayers?.meals, true);
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'settings' && c.docId === 'profile'));
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.profile.calendarLayers?.meals, before.profile.calendarLayers?.meals);
    },
  },

  startRestTimer: {
    validInput: () => ({ seconds: 90, label: 'Bench Press Rest' }),
    invalidInput: { seconds: 2 },
    assertApplied: (_b, after) => {
      assert.equal(after.activeRestTimer?.durationSec, 90);
      assert.equal(after.activeRestTimer?.label, 'Bench Press Rest');
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.activeRestTimer, before.activeRestTimer ?? null);
    },
  },

  startFocusTimer: {
    validInput: () => ({ minutes: 25, label: 'DBMS Revision' }),
    invalidInput: { minutes: 0 },
    assertApplied: (_b, after) => {
      assert.equal(after.activeFocusTimer?.durationMin, 25);
      assert.equal(after.activeFocusTimer?.label, 'DBMS Revision');
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.activeFocusTimer, before.activeFocusTimer ?? null);
    },
  },

  skipMeal: {
    validInput: () => ({ dateLocal: '2026-08-18', mealType: 'Dinner' }),
    invalidInput: { dateLocal: '2026-02-30', mealType: 'Dinner' },
    assertApplied: (_b, after, calls) => {
      assert.ok(after.messSchedule.skippedMealsByDate?.['2026-08-18']?.includes('Dinner'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'settings' && c.docId === 'messSchedule'));
    },
    assertUndone: (before, afterUndo) => {
      assert.deepEqual(afterUndo.messSchedule, before.messSchedule);
    },
  },

  logWater: {
    validInput: () => ({ ml: 500, dateLocal: '2026-08-18' }),
    invalidInput: { liters: -1 },
    assertApplied: (before, after, calls) => {
      const prevL = before.dailyMetrics.find((m) => m.dateLocal === '2026-08-18')?.waterLiters ?? 0;
      const nextL = after.dailyMetrics.find((m) => m.dateLocal === '2026-08-18')?.waterLiters ?? 0;
      assert.equal(nextL, Number((prevL + 0.5).toFixed(2)));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'dailyMetrics' && c.docId === '2026-08-18'));
    },
    assertUndone: (before, afterUndo) => {
      const beforeM = before.dailyMetrics.find((m) => m.dateLocal === '2026-08-18');
      const afterM = afterUndo.dailyMetrics.find((m) => m.dateLocal === '2026-08-18');
      assert.deepEqual(afterM, beforeM);
    },
  },

  logProtein: {
    validInput: () => ({ grams: 30, dateLocal: '2026-08-18' }),
    invalidInput: { grams: 0 },
    assertApplied: (before, after, calls) => {
      const prevG = before.dailyMetrics.find((m) => m.dateLocal === '2026-08-18')?.proteinGrams ?? 0;
      const nextG = after.dailyMetrics.find((m) => m.dateLocal === '2026-08-18')?.proteinGrams ?? 0;
      assert.equal(nextG, prevG + 30);
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'dailyMetrics' && c.docId === '2026-08-18'));
    },
    assertUndone: (before, afterUndo) => {
      const beforeM = before.dailyMetrics.find((m) => m.dateLocal === '2026-08-18');
      const afterM = afterUndo.dailyMetrics.find((m) => m.dateLocal === '2026-08-18');
      assert.deepEqual(afterM, beforeM);
    },
  },

  startWorkout: {
    validInput: () => ({ dayOfWeek: 2, focusTitle: 'Pull Day' }),
    invalidInput: { dayOfWeek: 9 },
    assertApplied: (_b, after) => {
      assert.equal(after.activeWorkout?.focusTitle, 'Pull Day');
      assert.equal(after.activeWorkout?.dayOfWeek, 2);
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.activeWorkout, before.activeWorkout ?? null);
    },
  },

  logWorkoutSet: {
    validInput: () => ({ exerciseName: 'Bench Press', reps: '8', weightKg: 60, sets: 1 }),
    invalidInput: { reps: '8', weightKg: -10 },
    assertApplied: (_b, after) => {
      assert.ok(after.activeWorkout);
      assert.ok(after.activeWorkout!.exercises.length >= 1);
      assert.equal(after.activeWorkout!.exercises[0].weightKg, 60);
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.activeWorkout, before.activeWorkout ?? null);
    },
  },

  finishWorkout: {
    validInput: () => ({ durationMinutes: 50, notes: 'Felt strong', dateLocal: '2026-08-18' }),
    invalidInput: { durationMinutes: 999 },
    assertApplied: (_b, after, calls) => {
      assert.equal(after.activeWorkout, null);
      assert.ok(after.workoutLogs.some((w) => w.dateLocal === '2026-08-18' && w.durationMinutes === 50));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'workoutLogs'));
    },
    assertUndone: (_b, afterUndo, calls) => {
      assert.equal(afterUndo.workoutLogs.some((w) => w.dateLocal === '2026-08-18' && w.durationMinutes === 50), false);
      assert.ok(calls.some((c) => c.op === 'delete' && c.collection === 'workoutLogs'));
    },
  },

  acceptEmailItem: {
    validInput: () => ({ id: 'emrev_seed_1', edits: { title: 'OS Lab 4 Final Submission' } }),
    invalidInput: { id: '' },
    assertApplied: (_b, after, calls) => {
      const updated = (after.emailReviewQueue ?? []).find((e) => e.id === 'emrev_seed_1');
      assert.equal(updated?.status, 'accepted');
      assert.ok(after.tasks.some((t) => t.title === 'OS Lab 4 Final Submission' && t.source === 'email'));
      assert.ok((after.processedEmailIds ?? []).includes('gmail_msg_seed_1'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'tasks'));
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.tasks.length, before.tasks.length);
      const restored = (afterUndo.emailReviewQueue ?? []).find((e) => e.id === 'emrev_seed_1');
      assert.equal(restored?.status, 'pending');
    },
  },

  dismissEmailItem: {
    validInput: () => ({ id: 'emrev_seed_1' }),
    invalidInput: { id: '' },
    assertApplied: (_b, after) => {
      const updated = (after.emailReviewQueue ?? []).find((e) => e.id === 'emrev_seed_1');
      assert.equal(updated?.status, 'dismissed');
      assert.ok((after.processedEmailIds ?? []).includes('gmail_msg_seed_1'));
    },
    assertUndone: (_b, afterUndo) => {
      const restored = (afterUndo.emailReviewQueue ?? []).find((e) => e.id === 'emrev_seed_1');
      assert.equal(restored?.status, 'pending');
    },
  },

  acceptTransaction: {
    validInput: () => ({ id: 'prq_seed_1', edits: { category: 'Food & Canteen' } }),
    invalidInput: { id: '' },
    assertApplied: (before, after, calls) => {
      assert.equal(after.paymentReviewQueue.some((p) => p.id === 'prq_seed_1'), false);
      assert.equal(after.payments.length, before.payments.length + 1);
      assert.equal(after.payments[0].category, 'Food & Canteen');
      assert.ok((after.processedPaymentEmailIds ?? []).includes('gmail_alert_1'));
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'payments'));
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.payments.length, before.payments.length);
      assert.equal(afterUndo.paymentReviewQueue.some((p) => p.id === 'prq_seed_1'), true);
    },
  },

  dismissTransaction: {
    validInput: () => ({ id: 'prq_seed_1' }),
    invalidInput: { id: '' },
    assertApplied: (before, after) => {
      assert.equal(after.payments.length, before.payments.length);
      assert.equal(after.paymentReviewQueue.some((p) => p.id === 'prq_seed_1'), false);
      assert.ok((after.processedPaymentEmailIds ?? []).includes('gmail_alert_1'));
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal(afterUndo.paymentReviewQueue.some((p) => p.id === 'prq_seed_1'), true);
    },
  },
  'studyBlock.save': {
    invalidInput: { block: { id: 'bad' } },
    validInput: (s) => ({
      block: {
        ownerId: s.ownerId,
        id: 'sb_test_new',
        title: 'DBMS Normalization Study',
        dateLocal: '2026-08-18',
        startLocal: '17:00',
        endLocal: '18:00',
        durationMinutes: 60,
        status: 'accepted',
        source: 'planner',
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (_b, after) => {
      assert.equal((after.studyBlocks ?? []).some((b) => b.id === 'sb_test_new'), true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.studyBlocks ?? []).some((b) => b.id === 'sb_test_new'), false);
    },
  },
  'studyBlock.delete': {
    invalidInput: { blockId: '' },
    validInput: () => ({ blockId: 'sb_seed_1' }),
    assertApplied: (_b, after) => {
      assert.equal((after.studyBlocks ?? []).some((b) => b.id === 'sb_seed_1'), false);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.studyBlocks ?? []).some((b) => b.id === 'sb_seed_1'), true);
    },
  },
  'focusSession.log': {
    invalidInput: { session: { id: 'bad', actualMinutes: 0 } },
    validInput: (s) => ({
      session: {
        ownerId: s.ownerId,
        id: 'fs_test_new',
        taskId: 'task_seed_real',
        courseId: s.courses[0].id,
        title: 'Deep work',
        mode: 'deep_50_10',
        plannedMinutes: 50,
        actualMinutes: 48,
        startedAtUtc: '2026-08-18T05:00:00.000Z',
        endedAtUtc: '2026-08-18T05:48:00.000Z',
        dateLocal: '2026-08-18',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (_b, after) => {
      assert.equal((after.focusSessions ?? []).some((x) => x.id === 'fs_test_new'), true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.focusSessions ?? []).some((x) => x.id === 'fs_test_new'), false);
    },
  },
  'focusSession.delete': {
    invalidInput: { sessionId: '' },
    validInput: () => ({ sessionId: 'fs_seed_1' }),
    assertApplied: (_b, after) => {
      assert.equal((after.focusSessions ?? []).some((x) => x.id === 'fs_seed_1'), false);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.focusSessions ?? []).some((x) => x.id === 'fs_seed_1'), true);
    },
  },
  'examPrep.save': {
    invalidInput: { plan: { id: '' } },
    validInput: (s) => ({
      plan: {
        ownerId: s.ownerId,
        id: 'ev_seed_exam',
        examEventId: 'ev_seed_exam',
        courseId: s.courses[0].id,
        topics: [{ id: 'top_1', title: 'Deadlocks', done: false, confidence: 'low' }],
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (_b, after) => {
      assert.equal((after.examPrepPlans ?? []).some((p) => p.examEventId === 'ev_seed_exam'), true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.examPrepPlans ?? []).some((p) => p.examEventId === 'ev_seed_exam'), false);
    },
  },
  'courseGrade.save': {
    invalidInput: { record: { courseId: '' } },
    validInput: (s) => ({
      record: {
        ownerId: s.ownerId,
        id: s.courses[0].id,
        courseId: s.courses[0].id,
        credits: 4,
        targetPct: 85,
        components: [{ id: 'gc_1', name: 'Midsem', weightPct: 30, maxScore: 100, score: 82 }],
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (before, after) => {
      assert.equal((after.courseGrades ?? []).some((g) => g.courseId === before.courses[0].id), true);
    },
    assertUndone: (before, afterUndo) => {
      assert.equal((afterUndo.courseGrades ?? []).some((g) => g.courseId === before.courses[0].id), false);
    },
  },
  'personalReminder.save': {
    invalidInput: { reminder: { title: '' } },
    validInput: (s) => ({
      reminder: {
        ownerId: s.ownerId,
        id: 'prem_test_new',
        title: 'Laundry pickup',
        timeLocal: '18:00',
        recurrence: 'every_n_days',
        intervalDays: 3,
        nextDueDateLocal: '2026-08-19',
        completedDates: [],
        active: true,
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (_b, after) => {
      assert.equal((after.personalReminders ?? []).some((r) => r.id === 'prem_test_new'), true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.personalReminders ?? []).some((r) => r.id === 'prem_test_new'), false);
    },
  },
  'personalReminder.complete': {
    invalidInput: { reminderId: '' },
    validInput: () => ({ reminderId: 'prem_seed_1', dateLocal: '2026-08-18' }),
    assertApplied: (_b, after) => {
      const rem = (after.personalReminders ?? []).find((r) => r.id === 'prem_seed_1');
      assert.ok(rem);
      assert.equal(rem.nextDueDateLocal, '2026-08-19');
    },
    assertUndone: (_b, afterUndo) => {
      const rem = (afterUndo.personalReminders ?? []).find((r) => r.id === 'prem_seed_1');
      assert.equal(rem?.nextDueDateLocal, '2026-08-18');
    },
  },
  'personalReminder.snooze': {
    invalidInput: { reminderId: '', days: 0 },
    validInput: () => ({ reminderId: 'prem_seed_1', days: 2 }),
    assertApplied: (_b, after) => {
      const rem = (after.personalReminders ?? []).find((r) => r.id === 'prem_seed_1');
      assert.equal(rem?.snoozedUntilLocal, '2026-08-20');
    },
    assertUndone: (_b, afterUndo) => {
      const rem = (afterUndo.personalReminders ?? []).find((r) => r.id === 'prem_seed_1');
      assert.equal(rem?.snoozedUntilLocal, undefined);
    },
  },
  'personalReminder.delete': {
    invalidInput: { reminderId: '' },
    validInput: () => ({ reminderId: 'prem_seed_1' }),
    assertApplied: (_b, after) => {
      assert.equal((after.personalReminders ?? []).some((r) => r.id === 'prem_seed_1'), false);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.personalReminders ?? []).some((r) => r.id === 'prem_seed_1'), true);
    },
  },
  'course.updateContact': {
    invalidInput: { courseId: '' },
    validInput: (s) => ({
      courseId: s.courses[0].id,
      professor: 'Dr. Kavita Rao',
      professorEmail: 'k.rao@college.edu',
      officeHours: [{ dayOfWeek: 2, startLocal: '15:00', endLocal: '16:00', room: 'CS-402' }],
    }),
    assertApplied: (before, after) => {
      const c = after.courses.find((x) => x.id === before.courses[0].id);
      assert.equal(c?.professorEmail, 'k.rao@college.edu');
      assert.equal(c?.officeHours?.length, 1);
    },
    assertUndone: (before, afterUndo) => {
      const c = afterUndo.courses.find((x) => x.id === before.courses[0].id);
      assert.equal(c?.professorEmail, before.courses[0].professorEmail);
    },
  },
  'driveBackup.recordMeta': {
    invalidInput: { meta: 'invalid' },
    validInput: () => ({
      meta: {
        autoBackupEnabled: false,
        lastBackupAtUtc: '2026-08-18T05:00:00.000Z',
        lastBackupFileName: 'cadence-backup-2026-08-18T05-00-00Z.json',
      },
    }),
    assertApplied: (_b, after, calls) => {
      assert.equal(after.driveBackupMeta?.autoBackupEnabled, false);
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'settings' && c.docId === 'driveBackupMeta'));
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.driveBackupMeta?.autoBackupEnabled, before.driveBackupMeta?.autoBackupEnabled ?? true);
    },
  },
  'uiPrefs.update': {
    invalidInput: { patch: 'not-an-object' },
    validInput: () => ({ patch: { accentPreset: 'emerald', priorityPreset: 'grade_heavy', timeFormat: '24h' } }),
    assertApplied: (_b, after, calls) => {
      assert.equal(after.uiPrefs?.accentPreset, 'emerald');
      assert.equal(after.uiPrefs?.priorityPreset, 'grade_heavy');
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'settings' && c.docId === 'uiPrefs'));
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.uiPrefs?.accentPreset, before.uiPrefs?.accentPreset ?? 'sage');
    },
  },
  'uiPrefs.reset': {
    invalidInput: 'bad-input',
    validInput: () => ({}),
    assertApplied: (_b, after, calls) => {
      assert.equal(after.uiPrefs?.accentPreset, 'sage');
      assert.equal(after.uiPrefs?.priorityPreset, 'balanced');
      assert.ok(calls.some((c) => c.op === 'persist' && c.collection === 'settings' && c.docId === 'uiPrefs'));
    },
    assertUndone: (before, afterUndo) => {
      assert.equal(afterUndo.uiPrefs?.accentPreset, before.uiPrefs?.accentPreset ?? 'sage');
    },
  },
  'billSplit.savePerson': {
    invalidInput: { person: { id: '', name: '' } },
    validInput: (s) => ({
      person: {
        ownerId: s.ownerId,
        id: 'sp_test_new',
        name: 'Diya',
        upiId: 'diya@upi',
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (_b, after) => {
      assert.equal((after.splitPeople ?? []).some((p) => p.id === 'sp_test_new'), true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.splitPeople ?? []).some((p) => p.id === 'sp_test_new'), false);
    },
  },
  'billSplit.saveExpense': {
    invalidInput: { expense: { id: 'bad', title: '', totalPaise: 0 } },
    validInput: (s) => ({
      expense: {
        ownerId: s.ownerId,
        id: 'sexp_test_new',
        title: 'Auto Rickshaw',
        totalPaise: 9000,
        paidByPersonId: 'me',
        splitMode: 'equal',
        shares: [
          { personId: 'me', amountPaise: 4500 },
          { personId: 'sp_seed_1', amountPaise: 4500 },
        ],
        dateLocal: '2026-08-18',
        category: 'Transport',
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (_b, after) => {
      assert.equal((after.splitExpenses ?? []).some((e) => e.id === 'sexp_test_new'), true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.splitExpenses ?? []).some((e) => e.id === 'sexp_test_new'), false);
    },
  },
  'billSplit.deleteExpense': {
    invalidInput: { expenseId: '' },
    validInput: () => ({ expenseId: 'sexp_seed_1' }),
    assertApplied: (_b, after) => {
      assert.equal((after.splitExpenses ?? []).some((e) => e.id === 'sexp_seed_1'), false);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.splitExpenses ?? []).some((e) => e.id === 'sexp_seed_1'), true);
    },
  },
  'billSplit.recordSettlement': {
    invalidInput: { settlement: { id: '', amountPaise: 0 } },
    validInput: (s) => ({
      settlement: {
        ownerId: s.ownerId,
        id: 'sset_test_new',
        fromPersonId: 'sp_seed_1',
        toPersonId: 'me',
        amountPaise: 10000,
        dateLocal: '2026-08-18',
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (_b, after) => {
      assert.equal((after.splitSettlements ?? []).some((x) => x.id === 'sset_test_new'), true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.splitSettlements ?? []).some((x) => x.id === 'sset_test_new'), false);
    },
  },
  'whiteboardNote.save': {
    invalidInput: { note: { id: '', title: '' } },
    validInput: (s) => ({
      note: {
        ownerId: s.ownerId,
        id: 'wb_test_new',
        title: 'DBMS B+ Tree Notes',
        dateLocal: '2026-08-18',
        extractedText: 'Order p = 4, leaf nodes linked.',
        keyPoints: ['Balanced height'],
        extractedByAi: false,
        imageSizeBytes: 50000,
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (_b, after) => {
      assert.equal((after.whiteboardNotes ?? []).some((n) => n.id === 'wb_test_new'), true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.whiteboardNotes ?? []).some((n) => n.id === 'wb_test_new'), false);
    },
  },
  'whiteboardNote.delete': {
    invalidInput: { noteId: '' },
    validInput: () => ({ noteId: 'wb_seed_1' }),
    assertApplied: (_b, after) => {
      assert.equal((after.whiteboardNotes ?? []).some((n) => n.id === 'wb_seed_1'), false);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.whiteboardNotes ?? []).some((n) => n.id === 'wb_seed_1'), true);
    },
  },
  'lectureRecap.save': {
    invalidInput: { recap: { id: '', title: '', durationSeconds: 2000 } },
    validInput: (s) => ({
      recap: {
        ownerId: s.ownerId,
        id: 'lrec_test_new',
        title: 'Algorithms Dynamic Programming',
        dateLocal: '2026-08-18',
        durationSeconds: 1200,
        summaryBullets: ['Optimal substructure + overlapping subproblems'],
        keyTerms: ['Memoization'],
        examHints: ['Knapsack recurrence'],
        extractedTasks: [],
        audioKept: false,
        updatedAtUtc: '2026-08-18T04:30:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    }),
    assertApplied: (_b, after) => {
      assert.equal((after.lectureRecaps ?? []).some((r) => r.id === 'lrec_test_new'), true);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.lectureRecaps ?? []).some((r) => r.id === 'lrec_test_new'), false);
    },
  },
  'lectureRecap.delete': {
    invalidInput: { recapId: '' },
    validInput: () => ({ recapId: 'lrec_seed_1' }),
    assertApplied: (_b, after) => {
      assert.equal((after.lectureRecaps ?? []).some((r) => r.id === 'lrec_seed_1'), false);
    },
    assertUndone: (_b, afterUndo) => {
      assert.equal((afterUndo.lectureRecaps ?? []).some((r) => r.id === 'lrec_seed_1'), true);
    },
  },
};

describe('S3a/S3b/S5/S6a/S6b Typed Action Layer — Registry, Validation, Execution & Undo', () => {
  it('covers 100% of registered actions with valid metadata (description, riskLevel, jsonSchema)', () => {
    const registered = listRegisteredActions();
    const registryKeys = Object.keys(ACTION_REGISTRY) as ActionName[];
    const specKeys = Object.keys(ACTION_TEST_SPECS) as ActionName[];

    assert.equal(registered.length, 69, 'Expected 69 registered Cadence actions (32 S3a + 10 S3b + 4 S5 + 11 S6a + 11 S6b + 1 supplements)');
    assert.deepEqual(new Set(specKeys), new Set(registryKeys), 'Every registered action must have a unit test spec');

    for (const meta of registered) {
      assert.ok(meta.description.trim().length >= 10, `${meta.name} missing description`);
      assert.ok(['low', 'medium', 'high'].includes(meta.riskLevel), `${meta.name} invalid riskLevel`);
      assert.equal(meta.jsonSchema.type, 'object', `${meta.name} jsonSchema.type must be object`);
      assert.equal(typeof meta.jsonSchema.properties, 'object', `${meta.name} jsonSchema.properties missing`);
    }
  });

  for (const actionName of Object.keys(ACTION_TEST_SPECS) as ActionName[]) {
    it(`action "${actionName}" validates input, executes, summarizes, and undoes cleanly`, async () => {
      const harness = createTestHarness();
      const spec = ACTION_TEST_SPECS[actionName] as ActionTestSpec<typeof actionName>;

      // 1. Invalid input rejected cleanly before mutating state or pushing undo
      const badRes = await harness.dispatcher.dispatch(actionName, spec.invalidInput as never);
      assert.equal(badRes.ok, false, `${actionName} should reject invalid input`);
      if (!badRes.ok) {
        assert.ok(badRes.error.length > 0);
      }
      assert.equal(harness.undoStack.size(), 0);

      // 2. Valid input mutates state & persistence and records undo summary
      const before = structuredClone(harness.getState());
      const validInput = spec.validInput(before);
      const res = await harness.dispatcher.dispatch(actionName, validInput);
      assert.equal(res.ok, true, `${actionName} should succeed on valid input`);
      if (res.ok) {
        assert.equal(res.actionName, actionName);
        assert.ok(res.summary.trim().length > 0, `${actionName} must produce a human summary`);
        assert.ok(['low', 'medium', 'high'].includes(res.riskLevel));
        assert.ok(res.undoEntryId.startsWith('undo_'));
      }
      assert.equal(harness.undoStack.size(), 1);
      spec.assertApplied(before, harness.getState(), harness.persistenceCalls);

      // 3. Undo restores both state and persistence cleanly
      const undoRes = await harness.dispatcher.undoLast();
      assert.equal(undoRes.ok, true, `${actionName} undo must succeed`);
      if (undoRes.ok) {
        assert.equal(undoRes.actionName, actionName);
      }
      assert.equal(harness.undoStack.size(), 0);
      spec.assertUndone(before, harness.getState(), harness.persistenceCalls);
    });
  }

  it('rejects unknown action names without throwing', async () => {
    const harness = createTestHarness();
    const res = await harness.dispatcher.dispatch('unknown.action' as ActionName, {} as never);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.match(res.error, /Unknown action/);
    }
  });

  it('handles update-vs-create undo for task.save and attendance.setStatus (overwrite + clear)', async () => {
    const harness = createTestHarness();

    // Update existing task -> undo restores original title/completed
    const originalTask = harness.getState().tasks.find((t) => t.id === 'task_seed_real')!;
    const updRes = await harness.dispatcher.dispatch('task.save', {
      task: { ...originalTask, title: 'Renamed OS report', completed: true },
    });
    assert.equal(updRes.ok, true);
    if (updRes.ok) assert.match(updRes.summary, /Complete task/);
    assert.equal(harness.getState().tasks.find((t) => t.id === 'task_seed_real')?.completed, true);

    await harness.dispatcher.undoLast();
    const restoredTask = harness.getState().tasks.find((t) => t.id === 'task_seed_real')!;
    assert.equal(restoredTask.title, originalTask.title);
    assert.equal(restoredTask.completed, false);

    // Attendance set -> overwrite -> clear (null) -> undo restores previous status
    const cid = harness.getState().courses[0].id;
    const bid = Object.values(harness.getState().courses[0].scheduleBlocksById)[0]?.blockId ?? 'b1';
    await harness.dispatcher.dispatch('attendance.setStatus', {
      courseId: cid,
      blockId: bid,
      dateLocal: '2026-08-18',
      status: 'attended',
    });
    await harness.dispatcher.dispatch('attendance.setStatus', {
      courseId: cid,
      blockId: bid,
      dateLocal: '2026-08-18',
      status: null,
    });
    assert.equal(
      harness.getState().attendanceLogs.some((l) => l.courseId === cid && l.dateLocal === '2026-08-18'),
      false
    );
    await harness.dispatcher.undoLast();
    assert.equal(
      harness.getState().attendanceLogs.find((l) => l.courseId === cid && l.dateLocal === '2026-08-18')?.status,
      'attended'
    );
  });

  it('enforces the 20-item FIFO undo stack cap and LIFO reverse rollback order', async () => {
    assert.equal(MAX_UNDO_STACK_SIZE, 20);
    const harness = createTestHarness();

    // Dispatch 25 profile defaultTargetAttendancePct updates (61..85)
    for (let i = 1; i <= 25; i++) {
      const res = await harness.dispatcher.dispatch('profile.update', {
        patch: { defaultTargetAttendancePct: 60 + i },
      });
      assert.equal(res.ok, true);
    }

    // Stack must cap at 20 (oldest 5 evicted FIFO)
    assert.equal(harness.undoStack.size(), 20);
    assert.equal(harness.getState().profile.defaultTargetAttendancePct, 85);

    // List summaries should be newest-first
    const summaries = harness.undoStack.listSummaries();
    assert.equal(summaries.length, 20);
    assert.equal(summaries[0].actionName, 'profile.update');

    // Undo all 20 entries in strict LIFO order -> lands at value after step 5 (65)
    for (let expectedAfterUndo = 84; expectedAfterUndo >= 65; expectedAfterUndo--) {
      const undo = await harness.dispatcher.undoLast();
      assert.equal(undo.ok, true);
      assert.equal(harness.getState().profile.defaultTargetAttendancePct, expectedAfterUndo);
    }

    assert.equal(harness.undoStack.size(), 0);
    const emptyUndo = await harness.dispatcher.undoLast();
    assert.equal(emptyUndo.ok, false);
  });
});

describe('S3a Read-Only Deterministic Query Functions', () => {
  it('queryTodaySchedule respects normal days, day-order overrides, and holidays without mutating state', () => {
    const harness = createTestHarness();
    const state = harness.getState();
    const snapshotBefore = JSON.stringify(state);

    // Tuesday 2026-08-18 (normal class day)
    const tue = queryTodaySchedule(state, '2026-08-18');
    assert.equal(tue.dateLocal, '2026-08-18');
    assert.equal(tue.effectiveDayOfWeek, 2);
    assert.equal(tue.isHolidayOrBreak, false);

    // Saturday 2026-08-22 has a day-order override to follow Tuesday (2)
    const satOverride = queryTodaySchedule(state, '2026-08-22');
    assert.equal(satOverride.effectiveDayOfWeek, 2);
    assert.equal(satOverride.dayOrderNote, 'Saturday follows Tuesday timetable');
    assert.equal(satOverride.classes.length, tue.classes.length);

    // Holiday suppresses classes
    const withHoliday: CadenceStateSnapshot = {
      ...state,
      academicEvents: [
        ...state.academicEvents,
        {
          ownerId: state.ownerId,
          id: 'ev_hol_test',
          type: 'holiday',
          title: 'Campus Holiday',
          startDate: '2026-08-18',
          endDate: '2026-08-18',
          allDay: true,
          source: 'manual',
          confidence: 'high',
          confirmed: true,
          schemaVersion: SCHEMA_VERSION,
        },
      ],
    };
    const holidayRes = queryTodaySchedule(withHoliday, '2026-08-18');
    assert.equal(holidayRes.isHolidayOrBreak, true);
    assert.equal(holidayRes.classes.length, 0);

    // Pure / read-only check
    assert.equal(JSON.stringify(state), snapshotBefore);
  });

  it('queryNextClass accurately detects upcoming, in_progress, and done_for_today states', () => {
    const harness = createTestHarness();
    const state = harness.getState();
    const tueSchedule = queryTodaySchedule(state, '2026-08-18');
    assert.ok(tueSchedule.classes.length > 0, 'Need at least one Tuesday class in fixture');

    const first = tueSchedule.classes[0];
    const [startH, startM] = first.startLocal.split(':').map(Number);

    // 30 minutes before first class in IST (+05:30)
    const beforeDate = new Date(Date.UTC(2026, 7, 18, startH, startM - 30) - 5.5 * 3600 * 1000);
    const upcoming = queryNextClass(state, beforeDate);
    assert.equal(upcoming.status, 'upcoming');
    assert.equal(upcoming.classItem?.courseId, first.courseId);

    // 10 minutes into first class
    const duringDate = new Date(Date.UTC(2026, 7, 18, startH, startM + 10) - 5.5 * 3600 * 1000);
    const inProgress = queryNextClass(state, duringDate);
    assert.equal(inProgress.status, 'in_progress');
    assert.equal(inProgress.classItem?.courseId, first.courseId);

    // Late night 23:30 IST -> done for today
    const lateDate = new Date(Date.UTC(2026, 7, 18, 23, 30) - 5.5 * 3600 * 1000);
    const done = queryNextClass(state, lateDate);
    assert.equal(done.status, 'done_for_today');
    assert.equal(done.classItem, null);
  });

  it('queryPendingTasks, queryUpcomingDeadlines, queryAttendanceSummary, and queryCourseAttendanceRisk return deterministic metrics', () => {
    const harness = createTestHarness();
    const state = harness.getState();
    const refNow = new Date('2026-08-18T04:30:00.000Z');

    const pending = queryPendingTasks(state, { courseId: state.courses[0].id, limit: 5, now: refNow });
    assert.ok(pending.length >= 1);
    assert.ok(pending.every((p) => p.task.courseId === state.courses[0].id));

    const deadlines = queryUpcomingDeadlines(state, { withinDays: 7, now: refNow });
    assert.ok(deadlines.some((d) => d.kind === 'task' && d.id === 'task_seed_real'));
    assert.ok(deadlines.some((d) => d.kind === 'exam' && d.id === 'ev_seed_exam'));

    const allAttendance = queryAttendanceSummary(state);
    assert.equal(allAttendance.length, state.courses.length);

    const singleAttendance = queryAttendanceSummary(state, state.courses[0].id);
    assert.equal(singleAttendance.length, 1);

    // Force a missed attendance risk scenario on course 0
    const riskyState: CadenceStateSnapshot = {
      ...state,
      attendanceLogs: [
        {
          ownerId: state.ownerId,
          id: `${state.courses[0].id}__b1__2026-08-10`,
          courseId: state.courses[0].id,
          blockId: 'b1',
          dateLocal: '2026-08-10',
          status: 'missed',
          updatedAtUtc: '2026-08-10T10:00:00.000Z',
          schemaVersion: SCHEMA_VERSION,
        },
      ],
      profile: { ...state.profile, attendanceMode: 'to_date', defaultTargetAttendancePct: 75 },
    };
    const risky = queryCourseAttendanceRisk(riskyState);
    assert.ok(risky.some((r) => r.course.id === state.courses[0].id));
  });

  it('querySpendingSummary, queryDailyHabitsStatus, queryWorkoutSummary, and queryLocalSearch work deterministically', () => {
    const harness = createTestHarness();
    const state = harness.getState();
    const refNow = new Date('2026-08-18T04:30:00.000Z');

    const spend = querySpendingSummary(state, { monthPrefix: '2026-08', now: refNow });
    assert.ok(spend.totalInr >= 240);
    assert.ok(spend.byCategory['Food'] >= 240);

    const habitsBefore = queryDailyHabitsStatus(state, '2026-08-18', refNow);
    assert.equal(habitsBefore.totalCount, state.habits.length);
    assert.equal(habitsBefore.completedCount, 0);
    assert.equal(habitsBefore.pendingTitles.length, state.habits.length);

    const workouts = queryWorkoutSummary(state, { lastDays: 7, now: refNow });
    assert.ok(workouts.totalSessions >= 1);
    assert.ok(workouts.totalDurationMin >= 55);

    const search = queryLocalSearch(state, 'Campus Cafe');
    assert.ok(search.payments.some((p) => p.id === 'pay_seed_1'));

    const emptySearch = queryLocalSearch(state, '   ');
    assert.equal(emptySearch.courses.length + emptySearch.tasks.length + emptySearch.events.length + emptySearch.payments.length, 0);
  });

  it('queryFreeSlots finds deterministic gaps >= minMinutes excluding classes, exams, gym, and timed Google events', () => {
    const harness = createTestHarness();
    const state = harness.getState();
    const refNow = new Date('2026-08-18T04:30:00.000Z');

    const slots30 = queryFreeSlots(state, '2026-08-18', 30, refNow);
    assert.equal(slots30.dateLocal, '2026-08-18');
    assert.equal(slots30.minMinutes, 30);
    assert.ok(slots30.busyBlocks.length > 0, 'Should detect classes + timed calendar event + gym');
    assert.ok(slots30.freeSlots.length > 0);
    for (const s of slots30.freeSlots) {
      assert.ok(s.durationMinutes >= 30);
      // Verify no free slot overlaps any busy block
      for (const b of slots30.busyBlocks) {
        assert.ok(s.endLocal <= b.startLocal || s.startLocal >= b.endLocal, `Overlap between free ${s.startLocal}-${s.endLocal} and busy ${b.startLocal}-${b.endLocal}`);
      }
    }

    // Strict filter: 240-min slots must be a subset of 30-min slots
    const slots240 = queryFreeSlots(state, '2026-08-18', 240, refNow);
    assert.ok(slots240.freeSlots.every((s) => s.durationMinutes >= 240));
  });

  it('queryWeekWorkload and queryTodayWorkout work deterministically and register all 16 queries', () => {
    const harness = createTestHarness();
    const state = harness.getState();
    const refNow = new Date('2026-08-18T04:30:00.000Z');

    const workload = queryWeekWorkload(state, '2026-08-18', refNow);
    assert.equal(workload.startDate, '2026-08-18');
    assert.equal(workload.endDate, '2026-08-24');
    assert.equal(workload.days.length, 7);
    assert.ok(workload.totalExams >= 1);
    assert.ok(workload.totalGradedTasks >= 1);
    assert.ok(workload.heaviestDay !== null);

    const todayWorkout = queryTodayWorkout(state, '2026-08-18', refNow);
    assert.equal(todayWorkout.dateLocal, '2026-08-18');
    assert.ok(todayWorkout.focusTitle.length > 0);
    assert.ok(todayWorkout.exercises.length > 0);
    assert.match(todayWorkout.disclaimer, /not medical advice/i);

    const registeredQueries = listRegisteredQueries();
    assert.equal(registeredQueries.length, 27, 'Expected 27 registered read-only queries (16 S5 + 6 S6a + 5 S6b)');
  });

  it('routes all UI mutations in store.tsx through dispatchAction and keeps components free of direct Firestore writes', () => {
    const storeSource = fs.readFileSync(path.resolve(process.cwd(), 'src/services/store.tsx'), 'utf8');
    for (const actionName of Object.keys(ACTION_REGISTRY) as ActionName[]) {
      assert.ok(
        storeSource.includes(`'${actionName}'`),
        `store.tsx must route existing mutation through action '${actionName}'`
      );
    }

    const componentsDir = path.resolve(process.cwd(), 'src/components');
    const componentFiles = fs.readdirSync(componentsDir).filter((f) => f.endsWith('.tsx') || f.endsWith('.ts'));
    for (const file of componentFiles) {
      const content = fs.readFileSync(path.join(componentsDir, file), 'utf8');
      assert.equal(
        /\b(setDoc|deleteDoc|writeBatch)\s*\(/.test(content),
        false,
        `${file} must not write directly to Firestore outside the action layer`
      );
    }
  });
});
