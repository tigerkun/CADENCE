import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);

export function loadE2eDep(pkgName) {
  try {
    return require(pkgName);
  } catch {
    const extraDir = process.env.E2E_NODE_MODULES;
    if (extraDir) {
      return require(path.join(extraDir, pkgName));
    }
    throw new Error(
      `Missing ${pkgName}. Install in a temp dir and pass E2E_NODE_MODULES=<dir>/node_modules.`
    );
  }
}

export async function launchBrowser(chromium, args = []) {
  try {
    return await chromium.launch({ headless: true, args });
  } catch {
    return await chromium.launch({ headless: true, channel: 'chrome', args });
  }
}

export async function startVitePreview(port = 4173) {
  const viteBin = path.resolve('node_modules/vite/bin/vite.js');
  const child = spawn(
    process.execPath,
    [viteBin, 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: 'production' },
    }
  );
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return { url, child };
    } catch {
      // wait
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill('SIGTERM');
  throw new Error(`vite preview failed to start on ${url}`);
}

export function stopVitePreview(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
}

export function buildLargeLocalFixture(taskCount = 500) {
  const ownerId = 'local-owner';
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const pad = (n) => String(n).padStart(2, '0');
  const todayLocal = `${y}-${pad(m)}-${pad(now.getDate())}`;

  const courses = Array.from({ length: 8 }, (_, i) => ({
    ownerId,
    id: `c_${i}`,
    code: `CS${301 + i}`,
    name: `Course ${i}`,
    professor: `Prof ${i}`,
    location: `LH-${101 + i}`,
    color: ['#2563EB', '#059669', '#D97706', '#DC2626', '#7C3AED', '#0891B2', '#DB2777', '#4F46E5'][i],
    scheduleBlocksById: {
      b1: {
        blockId: 'b1',
        dayOfWeek: (i % 5) + 1,
        startLocal: '09:00',
        endLocal: '10:00',
        type: 'lecture',
      },
    },
    schemaVersion: 1,
  }));

  const tasks = Array.from({ length: taskCount }, (_, i) => {
    const dayOffset = (i % 150) - 30;
    const dueMs = Date.UTC(y, m - 1, now.getDate() + dayOffset, 12, 0, 0);
    return {
      ownerId,
      id: `t_${i}`,
      title: `Task ${i}`,
      source: 'manual',
      courseId: courses[i % 8].id,
      dueAtUtc: new Date(dueMs).toISOString(),
      hasDueTime: true,
      weightPct: (i % 5) * 5,
      effort: ['low', 'medium', 'high'][i % 3],
      completed: i % 5 === 0,
      subtasksById: {},
      updatedAtUtc: '2026-12-01T00:00:00.000Z',
      schemaVersion: 1,
    };
  });

  const semStart = `${y}-08-01`;
  const semEnd = `${y + (m >= 8 ? 0 : 0)}-12-20`;

  return {
    schemaVersion: 1,
    profile: {
      ownerId,
      theme: 'light',
      timeZone: 'Asia/Kolkata',
      walkTimeMinutes: 10,
      attendanceMode: 'semester_total',
      attendanceScope: 'per_subject',
      defaultTargetAttendancePct: 75,
      budgetCycleDay: 1,
      monthlyBudget: 8000,
      collegeSenderWhitelist: ['.edu', 'examcell', 'placement', 'dean', 'prof'],
      bankAlertEnabled: false,
      notifications: {
        classes: true,
        mess: true,
        homework: true,
        emailDigest: true,
        habitsEveningNudge: false,
        habitsNudgeTimeLocal: '20:00',
        quietHoursStart: '23:00',
        quietHoursEnd: '07:00',
      },
      calendarLayers: {
        classes: true,
        deadlines: true,
        homework: true,
        exams: true,
        gym: true,
        meals: false,
        holidays: true,
        dues: true,
        googleEvents: true,
        studyBlocks: true,
        reminders: true,
      },
      syncClassesToCalendar: false,
      gymSplitPreset: 'ppl',
      gymEquipment: ['barbell', 'dumbbell', 'machine', 'cable', 'bodyweight'],
      weightUnit: 'kg',
      defaultRestSeconds: 90,
      recoverySuggestionsEnabled: true,
      wakeLockEnabled: true,
      screenTimeGoalMinutes: 240,
      emailDigestDays: 14,
      emailAutoRefresh: true,
      bankSenderWhitelist: [],
      categoryBudgets: {},
      merchantCategoryMemory: {},
      messDietaryFilter: 'all',
      messFavoriteDishes: ['Paneer'],
      campusMapsPrefix: '',
      onboardingCompleted: true,
      schemaVersion: 1,
      updatedAtUtc: '2026-08-01T00:00:00.000Z',
    },
    academicTerm: {
      ownerId,
      id: 'active',
      semesterName: 'Monsoon 2026',
      semesterStartDate: semStart,
      semesterEndDate: semEnd,
      updatedAtUtc: '2026-08-01T00:00:00.000Z',
      schemaVersion: 1,
    },
    academicEvents: [
      {
        ownerId,
        id: 'ev_exam_1',
        title: 'Midterm Exam',
        type: 'exam',
        startDate: todayLocal,
        endDate: todayLocal,
        allDay: true,
        confirmed: true,
        source: 'manual',
        confidence: 1,
        schemaVersion: 1,
      },
    ],
    dayOrderOverrides: [],
    courses,
    attendanceLogs: [],
    tasks,
    messSchedule: {
      ownerId,
      cycleWeeks: 1,
      cycleStartDate: semStart,
      offDates: [],
      days: {
        w0_d0: [{ type: 'Lunch', startLocal: '12:30', endLocal: '14:00', items: ['Paneer', 'Dal'], proteinGrams: 24, reminderEnabled: false, reminderMinutesBefore: 15 }],
        w0_d1: [{ type: 'Lunch', startLocal: '12:30', endLocal: '14:00', items: ['Paneer', 'Dal'], proteinGrams: 24, reminderEnabled: false, reminderMinutesBefore: 15 }],
        w0_d2: [{ type: 'Lunch', startLocal: '12:30', endLocal: '14:00', items: ['Paneer', 'Dal'], proteinGrams: 24, reminderEnabled: false, reminderMinutesBefore: 15 }],
        w0_d3: [{ type: 'Lunch', startLocal: '12:30', endLocal: '14:00', items: ['Paneer', 'Dal'], proteinGrams: 24, reminderEnabled: false, reminderMinutesBefore: 15 }],
        w0_d4: [{ type: 'Lunch', startLocal: '12:30', endLocal: '14:00', items: ['Paneer', 'Dal'], proteinGrams: 24, reminderEnabled: false, reminderMinutesBefore: 15 }],
        w0_d5: [{ type: 'Lunch', startLocal: '12:30', endLocal: '14:00', items: ['Paneer', 'Dal'], proteinGrams: 24, reminderEnabled: false, reminderMinutesBefore: 15 }],
        w0_d6: [{ type: 'Lunch', startLocal: '12:30', endLocal: '14:00', items: ['Paneer', 'Dal'], proteinGrams: 24, reminderEnabled: false, reminderMinutesBefore: 15 }],
      },
      updatedAtUtc: '2026-08-01T00:00:00.000Z',
      schemaVersion: 1,
    },
    gymDays: [],
    workoutLogs: [],
    payments: [],
    paymentReviewQueue: [],
    recurringDues: [],
    dailyMetrics: [],
    habits: [],
    calendarEvents: [],
    emailDigest: [],
    emailReviewQueue: [],
    processedEmailIds: [],
    processedPaymentEmailIds: [],
    classroomCourses: [],
    commandHistory: [],
    studyBlocks: [],
    focusSessions: [],
    examPrepPlans: [],
    courseGrades: [],
    personalReminders: [],
    uiPrefs: {
      ownerId,
      accentPreset: 'blue',
      textSize: 'normal',
      density: 'comfortable',
      timeFormat: '12h',
      weekStartDay: 1,
      courseStylesById: {},
      todayCardOrder: ['study_blocks', 'assignments', 'reminders', 'office_hours', 'mess_today', 'email_digest', 'recovery_health', 'money_budget'],
      hiddenTodayCards: [],
      defaultTimetableView: 'week',
      defaultTimetableLayers: {
        classes: true,
        deadlines: true,
        homework: true,
        exams: true,
        gym: true,
        meals: false,
        holidays: true,
        dues: true,
        googleEvents: true,
        studyBlocks: true,
        reminders: true,
      },
      priorityPreset: 'balanced',
      recentSearches: [],
      updatedAtUtc: '2026-08-01T00:00:00.000Z',
      schemaVersion: 1,
    },
    driveBackupMeta: { autoBackupEnabled: false, includeWhiteboardImages: false, keptFileIds: [] },
    splitPeople: [],
    splitExpenses: [],
    splitSettlements: [],
    whiteboardNotes: [],
    lectureRecaps: [],
  };
}
