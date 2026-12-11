import type {
  AcademicEvent,
  Course,
  DayOrderOverride,
  GymDay,
  MessSchedule,
  PersonalReminder,
  StudyBlock,
  TaskItem,
} from '../types/cadence';
import {
  DEFAULT_BACKGROUND_ALERT_PREFS,
  type BackgroundAlertPrefs,
  type ReminderPlanDoc,
  type ReminderPlanEntry,
} from './backgroundAlertsTypes';
import {
  addDaysToLocalDate,
  dayOfWeekForLocalDate,
  getLocalDateParts,
  localWallClockToUtcIso,
} from './dates';
import { listRemindersDueOnDate } from './personalReminders';

export interface ReminderPlanInput {
  now: Date;
  horizonHours?: number;
  timeZone?: string;
  courses: Course[];
  /** Optional per-course walk minutes override; defaults to `defaultWalkMinutes` (10 min). */
  walkMinutesByCourseId?: Record<string, number>;
  defaultWalkMinutes?: number;
  tasks: TaskItem[];
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  messSchedule: MessSchedule | null;
  gymPlan: GymDay[];
  studyBlocks: StudyBlock[];
  personalReminders: PersonalReminder[];
  prefs?: Partial<BackgroundAlertPrefs>;
}

function parseHHmm(hhmm: string): { h: number; m: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((hhmm || '').trim());
  if (!match) return null;
  return { h: Number(match[1]), m: Number(match[2]) };
}

function subtractMinutesUtc(
  dateLocal: string,
  hhmm: string,
  minusMinutes: number,
  timeZone: string
): Date | null {
  if (!parseHHmm(hhmm)) return null;
  const baseIso = localWallClockToUtcIso(dateLocal, hhmm, timeZone);
  const baseMs = Date.parse(baseIso);
  if (Number.isNaN(baseMs)) return null;
  return new Date(baseMs - minusMinutes * 60_000);
}

function sanitizePlain(text: string, maxLen = 140): string {
  return String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isClassSuspendedOnDate(dateLocal: string, academicEvents: AcademicEvent[]): boolean {
  return academicEvents.some(
    (ev) =>
      (ev.type === 'holiday' || ev.type === 'exam_week') &&
      ev.startDate <= dateLocal &&
      (ev.endDate || ev.startDate) >= dateLocal
  );
}

function effectiveDayOfWeekForDate(dateLocal: string, overrides: DayOrderOverride[]): number {
  const ov = overrides.find((o) => o.dateLocal === dateLocal);
  if (ov && Number.isInteger(ov.followsDayOfWeek) && ov.followsDayOfWeek >= 0 && ov.followsDayOfWeek <= 6) {
    return ov.followsDayOfWeek;
  }
  return dayOfWeekForLocalDate(dateLocal);
}

function getMessMealsForDate(schedule: MessSchedule, dateLocal: string) {
  if ((schedule.offDates ?? []).includes(dateLocal)) return [];
  const dow = dayOfWeekForLocalDate(dateLocal);
  const cycleWeeks = Math.max(1, schedule.cycleWeeks || 1);
  const startMs = Date.parse(`${schedule.cycleStartDate}T00:00:00Z`);
  const curMs = Date.parse(`${dateLocal}T00:00:00Z`);
  const daysDiff = Number.isNaN(startMs) || Number.isNaN(curMs)
    ? 0
    : Math.floor((curMs - startMs) / 86_400_000);
  const weekIdx = (((Math.floor(daysDiff / 7)) % cycleWeeks) + cycleWeeks) % cycleWeeks;
  return schedule.days?.[`w${weekIdx}_d${dow}`] ?? schedule.days?.[`w0_d${dow}`] ?? [];
}

/**
 * Generates a compact, deterministic single-document 48-hour reminder plan
 * covering classes (with walk + lead time), mess meals, tasks/homework,
 * personal recurring reminders, study blocks, gym sessions, and exam countdowns (24h & 3h).
 */
export function generateReminderPlan(input: ReminderPlanInput): ReminderPlanDoc {
  const horizonHours = Math.max(1, Math.min(72, input.horizonHours ?? 48));
  const timeZone = input.timeZone ?? 'Asia/Kolkata';
  const nowMs = input.now.getTime();
  const endMs = nowMs + horizonHours * 3_600_000;
  const classLead = input.prefs?.classLeadMinutes ?? DEFAULT_BACKGROUND_ALERT_PREFS.classLeadMinutes;
  const mealLead = input.prefs?.mealLeadMinutes ?? DEFAULT_BACKGROUND_ALERT_PREFS.mealLeadMinutes;
  const defaultWalk = Math.max(0, input.defaultWalkMinutes ?? 10);

  const entries: ReminderPlanEntry[] = [];
  const seenIds = new Set<string>();

  const pushIfInWindow = (entry: ReminderPlanEntry) => {
    const t = Date.parse(entry.atUtc);
    if (Number.isNaN(t) || t < nowMs || t > endMs) return;
    if (seenIds.has(entry.id)) return;
    seenIds.add(entry.id);
    entries.push({
      ...entry,
      title: sanitizePlain(entry.title, 80),
      body: sanitizePlain(entry.body, 160),
    });
  };

  // Evaluate 5 local calendar dates (yesterday to +3 days) so midnight & month-end crossovers are always covered
  const baseDateLocal = getLocalDateParts(input.now, timeZone).dateLocal;
  const candidateDates = [
    addDaysToLocalDate(baseDateLocal, -1),
    baseDateLocal,
    addDaysToLocalDate(baseDateLocal, 1),
    addDaysToLocalDate(baseDateLocal, 2),
    addDaysToLocalDate(baseDateLocal, 3),
  ];

  // 1. Classes (start time minus walk time minus configurable lead; skips holidays & exam weeks)
  for (const dateLocal of candidateDates) {
    if (isClassSuspendedOnDate(dateLocal, input.academicEvents)) continue;
    const effDow = effectiveDayOfWeekForDate(dateLocal, input.dayOrderOverrides);
    for (const course of input.courses) {
      const walkMins = Math.max(0, input.walkMinutesByCourseId?.[course.id] ?? defaultWalk);
      const blocks = Object.values(course.scheduleBlocksById ?? {});
      for (const block of blocks) {
        if (block.dayOfWeek !== effDow) continue;
        const totalLead = walkMins + classLead;
        const alertDate = subtractMinutesUtc(dateLocal, block.startLocal, totalLead, timeZone);
        if (!alertDate) continue;
        pushIfInWindow({
          id: `class_${course.id}_${dateLocal}_${block.startLocal}`,
          atUtc: alertDate.toISOString(),
          kind: 'class',
          title: `${course.code} in ${totalLead} min`,
          body: `${course.name} at ${block.startLocal}${course.location ? ` · ${course.location}` : ''}${walkMins > 0 ? ` (${walkMins}m walk)` : ''}`,
          deepLink: '/?tab=today',
        });
      }
    }
  }

  // 2. Mess meal windows (lead minutes; respects offDates and skipped meals)
  if (input.messSchedule) {
    for (const dateLocal of candidateDates) {
      const meals = getMessMealsForDate(input.messSchedule, dateLocal);
      const skipped = new Set(input.messSchedule.skippedMealsByDate?.[dateLocal] ?? []);
      for (const meal of meals) {
        if (skipped.has(meal.type)) continue;
        const lead = meal.reminderMinutesBefore ?? mealLead;
        const alertDate = subtractMinutesUtc(dateLocal, meal.startLocal, lead, timeZone);
        if (!alertDate) continue;
        pushIfInWindow({
          id: `meal_${dateLocal}_${meal.type}`,
          atUtc: alertDate.toISOString(),
          kind: 'meal',
          title: `${meal.type} starts in ${lead} min`,
          body: `${meal.startLocal}–${meal.endLocal}: ${(meal.items || []).slice(0, 3).join(', ') || 'Mess menu'}`,
          deepLink: '/?tab=gym_mess&subtab=mess',
        });
      }
    }
  }

  // 3. Tasks: due-soon (2h before deadline) + 20:00 daily homework nudge if pending tasks exist
  const pendingTasks = input.tasks.filter((t) => !t.completed);
  for (const task of pendingTasks) {
    if (!task.dueAtUtc) continue;
    const dueMs = Date.parse(task.dueAtUtc);
    if (Number.isNaN(dueMs)) continue;
    const twoHoursBefore = new Date(dueMs - 120 * 60_000);
    pushIfInWindow({
      id: `task_due_${task.id}`,
      atUtc: twoHoursBefore.toISOString(),
      kind: 'task',
      title: `Due in 2h: ${task.title}`,
      body: task.weightPct ? `Worth ${task.weightPct}% · Tap to open Tasks` : 'Tap to review and submit',
      deepLink: '/?tab=tasks',
    });
  }
  if (pendingTasks.length > 0) {
    for (const dateLocal of candidateDates) {
      const hwTime = subtractMinutesUtc(dateLocal, '20:00', 0, timeZone);
      if (!hwTime) continue;
      pushIfInWindow({
        id: `task_hw_nudge_${dateLocal}`,
        atUtc: hwTime.toISOString(),
        kind: 'task',
        title: `${pendingTasks.length} pending homework task${pendingTasks.length === 1 ? '' : 's'}`,
        body: `Top priority: ${pendingTasks[0].title}`,
        deepLink: '/?tab=tasks',
      });
    }
  }

  // 4. Personal recurring reminders (month-end & leap-year safe via listRemindersDueOnDate)
  for (const dateLocal of candidateDates) {
    const dueReminders = listRemindersDueOnDate(input.personalReminders, dateLocal);
    for (const rem of dueReminders) {
      const remTime = subtractMinutesUtc(dateLocal, rem.timeLocal || '09:00', 0, timeZone);
      if (!remTime) continue;
      pushIfInWindow({
        id: `reminder_${rem.id}_${dateLocal}`,
        atUtc: remTime.toISOString(),
        kind: 'reminder',
        title: rem.title,
        body: rem.notes ? rem.notes : `Personal reminder (${rem.recurrence.replace(/_/g, ' ')})`,
        deepLink: '/?tab=life&subtab=habits',
      });
    }
  }

  // 5. Study blocks (10 min lead)
  for (const block of input.studyBlocks) {
    if (block.status === 'completed') continue;
    const alertDate = subtractMinutesUtc(block.dateLocal, block.startLocal, 10, timeZone);
    if (!alertDate) continue;
    pushIfInWindow({
      id: `study_${block.id}`,
      atUtc: alertDate.toISOString(),
      kind: 'study_block',
      title: 'Study block in 10 min',
      body: `${block.title} (${block.startLocal}–${block.endLocal})`,
      deepLink: '/?tab=today',
    });
  }

  // 6. Gym sessions (15 min before scheduled startLocal)
  for (const dateLocal of candidateDates) {
    const dow = dayOfWeekForLocalDate(dateLocal);
    const plan = input.gymPlan.find((g) => g.dayOfWeek === dow);
    if (!plan || !plan.startLocal || (plan.exercises ?? []).length === 0) continue;
    const alertDate = subtractMinutesUtc(dateLocal, plan.startLocal, 15, timeZone);
    if (!alertDate) continue;
    pushIfInWindow({
      id: `gym_${dateLocal}_${dow}`,
      atUtc: alertDate.toISOString(),
      kind: 'gym',
      title: `Gym in 15 min: ${plan.focusTitle}`,
      body: `${plan.exercises.length} exercises scheduled at ${plan.startLocal}`,
      deepLink: '/?tab=gym_mess&subtab=gym',
    });
  }

  // 7. Exam countdowns (1 day = 24h before, AND 3 hours before)
  for (const ev of input.academicEvents) {
    if (ev.type !== 'exam') continue;
    const examStartTime = ev.startTimeLocal || '09:00';
    const examIso = localWallClockToUtcIso(ev.startDate, examStartTime, timeZone);
    const examMs = Date.parse(examIso);
    if (Number.isNaN(examMs)) continue;

    const oneDayBefore = new Date(examMs - 24 * 3_600_000);
    pushIfInWindow({
      id: `exam_24h_${ev.id}`,
      atUtc: oneDayBefore.toISOString(),
      kind: 'exam',
      title: `Exam tomorrow: ${ev.title}`,
      body: `Starts ${ev.startDate} at ${examStartTime}${ev.room ? ` · ${ev.room}` : ''}`,
      deepLink: '/?tab=timetable',
    });

    const threeHoursBefore = new Date(examMs - 3 * 3_600_000);
    pushIfInWindow({
      id: `exam_3h_${ev.id}`,
      atUtc: threeHoursBefore.toISOString(),
      kind: 'exam',
      title: `Exam in 3 hours: ${ev.title}`,
      body: `Starts at ${examStartTime}${ev.room ? ` · ${ev.room}` : ''}`,
      deepLink: '/?tab=timetable',
    });
  }

  // 7b. Rolling exam countdown nudges — one every 2 hours featuring the
  // soonest exam that has not ended yet, with rotating motivational copy.
  // Keeps the motivation alive through exam week without per-exam spam.
  const EXAM_NUDGE_INTERVAL_MS = 2 * 3_600_000;
  const EXAM_NUDGE_BODIES = [
    (t: string) => `"${t}" is coming up. No thoughts, just notes and confidence.`,
    (t: string) => `Plot twist: the exam is actually excited to meet you. Revise ${t} lightly.`,
    (t: string) => `Revision era: still activated. Future you is taking notes through past-you's highlights.`,
    (t: string) => `Deep breaths. You prepared for this — now go remind your brain about ${t}.`,
    (t: string) => `The syllabus fears you now. One more pass on ${t} and clock out.`,
  ];
  const timedExams = input.academicEvents
    .filter((ev) => ev.type === 'exam' && !ev.isSample)
    .map((ev) => {
      const startIso = localWallClockToUtcIso(
        ev.startDate,
        ev.startTimeLocal || '09:00',
        timeZone
      );
      const endIso = localWallClockToUtcIso(
        ev.endDate || ev.startDate,
        ev.endTimeLocal || ev.startTimeLocal || '11:00',
        timeZone
      );
      return { ev, startMs: Date.parse(startIso), endMs: Date.parse(endIso) };
    })
    .filter((x) => !Number.isNaN(x.startMs) && !Number.isNaN(x.endMs) && x.endMs > nowMs)
    .sort((a, b) => a.startMs - b.startMs);

  if (timedExams.length > 0) {
    const firstSlot = Math.ceil(nowMs / EXAM_NUDGE_INTERVAL_MS) * EXAM_NUDGE_INTERVAL_MS;
    for (let slot = firstSlot; slot <= endMs; slot += EXAM_NUDGE_INTERVAL_MS) {
      const active = timedExams.find((x) => x.endMs >= slot);
      if (!active) break;
      const hoursLeft = Math.max(0, Math.round((active.startMs - slot) / 3_600_000));
      const title =
        hoursLeft <= 0
          ? `Exam in progress: ${active.ev.title}`
          : hoursLeft < 24
            ? `${active.ev.title} in ${hoursLeft}h`
            : `${active.ev.title} in ${Math.ceil(hoursLeft / 24)}d`;
      const bodyIdx = Math.floor(slot / EXAM_NUDGE_INTERVAL_MS) % EXAM_NUDGE_BODIES.length;
      pushIfInWindow({
        id: `exam_nudge_${new Date(slot).toISOString().slice(0, 13)}`,
        atUtc: new Date(slot).toISOString(),
        kind: 'exam',
        title,
        body: EXAM_NUDGE_BODIES[bodyIdx](active.ev.title),
        deepLink: '/?tab=timetable',
      });
    }
  }

  entries.sort((a, b) => Date.parse(a.atUtc) - Date.parse(b.atUtc));

  return {
    generatedAtUtc: input.now.toISOString(),
    horizonHours,
    timeZone,
    entries,
  };
}
