import { buildAttendanceLogId } from './attendance';
import {
  DEFAULT_TIMEZONE,
  dayOfWeekForLocalDate,
  getLocalDateParts,
  minutesToTimeLocal,
  timeLocalToMinutes,
} from './dates';
import type {
  AcademicEvent,
  AcademicTerm,
  AttendanceLog,
  AttendanceStatus,
  Course,
  DayOrderOverride,
  GoogleCalendarEvent,
  GymDay,
  MessMeal,
  MessSchedule,
  TaskItem,
} from '../types/cadence';

export type TimelineItemKind = 'class' | 'calendar' | 'mess' | 'study_gap' | 'gym';

export interface TimelineItem {
  id: string;
  kind: TimelineItemKind;
  precedence: 'hard' | 'soft' | 'movable' | 'suggested';
  title: string;
  subtitle?: string;
  location?: string;
  mapsQuery?: string;
  startLocal: string; // HH:mm
  endLocal: string; // HH:mm
  startMin: number;
  endMin: number;
  color: string;
  courseId?: string;
  blockId?: string;
  attendanceStatus?: AttendanceStatus;
  meal?: MessMeal;
  gymDay?: GymDay;
  suggestedTask?: TaskItem;
  conflictHint?: string; // L3: Movable gym conflict hint
  calendarEvent?: GoogleCalendarEvent;
  matchedCalendarEvent?: GoogleCalendarEvent;
  isSample?: boolean;
}

export interface StudyGapSlot {
  startMin: number;
  endMin: number;
  startLocal: string;
  endLocal: string;
  durationMin: number;
  overlapsGym: boolean;
  conflictHint?: string;
}

export function getMessMealsForDate(
  messSchedule: MessSchedule,
  dateLocal: string
): { meals: MessMeal[]; weekNumber: number; isOffDate: boolean } {
  const isOffDate = messSchedule.offDates.includes(dateLocal);
  const dow = dayOfWeekForLocalDate(dateLocal);
  const cycleWeeks = Math.max(1, Math.min(4, Math.floor(messSchedule.cycleWeeks || 1)));

  let weekIndex = 0;
  if (cycleWeeks > 1 && messSchedule.cycleStartDate) {
    const startMs = Date.parse(`${messSchedule.cycleStartDate}T00:00:00Z`);
    const curMs = Date.parse(`${dateLocal}T00:00:00Z`);
    if (!Number.isNaN(startMs) && !Number.isNaN(curMs)) {
      const diffWeeks = Math.floor((curMs - startMs) / (7 * 86400 * 1000));
      weekIndex = ((diffWeeks % cycleWeeks) + cycleWeeks) % cycleWeeks;
    }
  }

  const key = `w${weekIndex}_d${dow}`;
  const fallbackKey = `w0_d${dow}`;
  const skipped = new Set(messSchedule.skippedMealsByDate?.[dateLocal] ?? []);
  const meals = isOffDate
    ? []
    : (messSchedule.days[key] ?? messSchedule.days[fallbackKey] ?? []).filter(
        (m) => !skipped.has(m.type)
      );
  return { meals, weekNumber: weekIndex + 1, isOffDate };
}

/**
 * L4: Match a primary Google Calendar event to a timetable class ONLY by
 * time overlap + course code match in the title (or explicit linkedCourseId).
 * Without a confident match, both items remain visible.
 */
export function matchCalendarEventToCourse(
  event: GoogleCalendarEvent,
  dayClassSlots: Array<{ course: Course; startMin: number; endMin: number }>,
  timeZone: string = DEFAULT_TIMEZONE
): Course | null {
  if (event.allDay) return null;
  if (event.linkedCourseId) {
    const direct = dayClassSlots.find((s) => s.course.id === event.linkedCourseId);
    if (direct) return direct.course;
  }

  const evStartParts = getLocalDateParts(new Date(event.startIso), timeZone);
  const evEndParts = getLocalDateParts(new Date(event.endIso), timeZone);
  const evStartMin = evStartParts.hour * 60 + evStartParts.minute;
  const evEndMin = evEndParts.hour * 60 + evEndParts.minute;
  const summaryUpper = event.summary.toUpperCase();

  for (const slot of dayClassSlots) {
    const overlaps = evStartMin < slot.endMin && evEndMin > slot.startMin;
    const code = slot.course.code.trim().toUpperCase();
    const codeMatch = code.length >= 2 && summaryUpper.includes(code);
    if (overlaps && codeMatch) {
      return slot.course;
    }
  }
  return null;
}

/**
 * L3: Study-gap detection.
 * Needs >= 45 min free outside hard class blocks AND soft meal windows,
 * after subtracting `walkTimeMinutes` on BOTH sides of every class.
 * Gym slot is movable: if a gap overlaps gym, emit a conflictHint instead of hiding either.
 */
export function detectStudyGaps(params: {
  hardClassRanges: Array<{ startMin: number; endMin: number }>;
  softMealRanges: Array<{ startMin: number; endMin: number }>;
  walkTimeMinutes: number;
  gymRange?: { startMin: number; endMin: number; focusTitle: string } | null;
  dayStartMin?: number; // default 08:00 (480)
  dayEndMin?: number; // default 22:00 (1320)
  minGapMinutes?: number; // default 45
}): StudyGapSlot[] {
  const {
    hardClassRanges,
    softMealRanges,
    walkTimeMinutes,
    gymRange,
    dayStartMin = 8 * 60,
    dayEndMin = 22 * 60,
    minGapMinutes = 45,
  } = params;

  const blocked: Array<{ start: number; end: number }> = [];
  for (const c of hardClassRanges) {
    blocked.push({
      start: Math.max(dayStartMin, c.startMin - walkTimeMinutes),
      end: Math.min(dayEndMin, c.endMin + walkTimeMinutes),
    });
  }
  for (const m of softMealRanges) {
    blocked.push({
      start: Math.max(dayStartMin, m.startMin),
      end: Math.min(dayEndMin, m.endMin),
    });
  }

  blocked.sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const b of blocked) {
    if (b.end <= b.start) continue;
    const prev = merged[merged.length - 1];
    if (!prev || b.start > prev.end) {
      merged.push({ ...b });
    } else {
      prev.end = Math.max(prev.end, b.end);
    }
  }

  const gaps: StudyGapSlot[] = [];
  let cursor = dayStartMin;

  const pushIfGap = (start: number, end: number) => {
    const duration = end - start;
    if (duration >= minGapMinutes) {
      const overlapsGym = Boolean(
        gymRange && start < gymRange.endMin && end > gymRange.startMin
      );
      gaps.push({
        startMin: start,
        endMin: end,
        startLocal: minutesToTimeLocal(start),
        endLocal: minutesToTimeLocal(end),
        durationMin: duration,
        overlapsGym,
        conflictHint: overlapsGym
          ? `Overlaps movable gym slot (${gymRange?.focusTitle})`
          : undefined,
      });
    }
  };

  for (const b of merged) {
    if (b.start > cursor) {
      pushIfGap(cursor, b.start);
    }
    cursor = Math.max(cursor, b.end);
  }
  if (dayEndMin > cursor) {
    pushIfGap(cursor, dayEndMin);
  }

  return gaps;
}

export function buildDailyTimeline(params: {
  dateLocal: string;
  timeZone: string;
  courses: Course[];
  term: AcademicTerm;
  attendanceLogs: AttendanceLog[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  calendarEvents: GoogleCalendarEvent[];
  academicEvents?: AcademicEvent[];
  dayOrderOverrides?: DayOrderOverride[];
  topTask?: TaskItem;
  walkTimeMinutes: number;
}): {
  items: TimelineItem[];
  isHoliday: boolean;
  holidayLabel?: string;
  dayOrderOverride?: DayOrderOverride;
  messWeekNumber: number;
  isMessOffDate: boolean;
} {
  const {
    dateLocal,
    timeZone,
    courses,
    term,
    attendanceLogs,
    messSchedule,
    gymDays,
    calendarEvents,
    academicEvents = [],
    dayOrderOverrides = [],
    topTask,
    walkTimeMinutes,
  } = params;

  const academicHoliday = academicEvents.find(
    (ev) =>
      (ev.type === 'holiday' || ev.type === 'break') &&
      ev.startDate <= dateLocal &&
      dateLocal <= ev.endDate
  );
  const isHoliday = Boolean(academicHoliday);
  const holidayLabel = academicHoliday?.title;

  const dow = dayOfWeekForLocalDate(dateLocal);
  const dayOrderOverride = dayOrderOverrides.find((o) => o.dateLocal === dateLocal);
  const effectiveClassDow = dayOrderOverride ? dayOrderOverride.followsDayOfWeek : dow;
  const logById = new Map(attendanceLogs.map((l) => [l.id, l]));

  const items: TimelineItem[] = [];
  const dayClassSlots: Array<{ course: Course; startMin: number; endMin: number; item: TimelineItem }> = [];
  const hardClassRanges: Array<{ startMin: number; endMin: number }> = [];

  // 1. Hard Class Blocks (excluded if holiday/break or outside term dates; honors day-order overrides)
  const inTerm =
    dateLocal >= term.semesterStartDate && dateLocal <= term.semesterEndDate;

  if (!isHoliday && inTerm) {
    for (const course of courses) {
      const blocks = Object.values(course.scheduleBlocksById).filter(
        (b) => b.dayOfWeek === effectiveClassDow
      );
      for (const blk of blocks) {
        const startMin = timeLocalToMinutes(blk.startLocal);
        const endMin = timeLocalToMinutes(blk.endLocal);
        const logId = buildAttendanceLogId(course.id, blk.blockId, dateLocal);
        const log = logById.get(logId);

        const item: TimelineItem = {
          id: `cls_${course.id}_${blk.blockId}`,
          kind: 'class',
          precedence: 'hard',
          title: `${course.code} · ${course.name}`,
          subtitle: course.professor,
          location: course.location,
          mapsQuery: course.mapsQuery || course.location,
          startLocal: blk.startLocal,
          endLocal: blk.endLocal,
          startMin,
          endMin,
          color: course.color,
          courseId: course.id,
          blockId: blk.blockId,
          attendanceStatus: log?.status,
          isSample: course.isSample,
        };
        items.push(item);
        dayClassSlots.push({ course, startMin, endMin, item });
        if (log?.status !== 'cancelled') {
          hardClassRanges.push({ startMin, endMin });
        }
      }
    }
  }

  // 2. Primary Google Calendar Events (deduplicated via L4)
  for (const ev of calendarEvents) {
    if (ev.allDay) continue;
    const evStart = getLocalDateParts(new Date(ev.startIso), timeZone);
    if (evStart.dateLocal !== dateLocal) continue;
    const evEnd = getLocalDateParts(new Date(ev.endIso), timeZone);
    const startMin = evStart.hour * 60 + evStart.minute;
    const endMin = evEnd.hour * 60 + evEnd.minute;

    const matched = matchCalendarEventToCourse(ev, dayClassSlots, timeZone);
    if (matched) {
      const target = dayClassSlots.find((s) => s.course.id === matched.id);
      if (target) {
        target.item.matchedCalendarEvent = ev;
      }
      continue;
    }

    items.push({
      id: `gcal_${ev.id}`,
      kind: 'calendar',
      precedence: 'hard',
      title: ev.summary,
      subtitle: 'Google Calendar',
      location: ev.location,
      mapsQuery: ev.location,
      startLocal: evStart.timeLocal,
      endLocal: evEnd.timeLocal,
      startMin,
      endMin,
      color: '#475569',
      calendarEvent: ev,
    });
    hardClassRanges.push({ startMin, endMin });
  }

  // 3. Soft Mess Meal Windows (W4: cycleWeeks + offDates)
  const { meals, weekNumber, isOffDate } = getMessMealsForDate(messSchedule, dateLocal);
  const softMealRanges: Array<{ startMin: number; endMin: number }> = [];
  for (const meal of meals) {
    const startMin = timeLocalToMinutes(meal.startLocal);
    const endMin = timeLocalToMinutes(meal.endLocal);
    softMealRanges.push({ startMin, endMin });
    items.push({
      id: `mess_${meal.type}`,
      kind: 'mess',
      precedence: 'soft',
      title: `${meal.type} · Mess`,
      subtitle: meal.items.join(', '),
      startLocal: meal.startLocal,
      endLocal: meal.endLocal,
      startMin,
      endMin,
      color: '#15803D',
      meal,
      isSample: messSchedule.isSample,
    });
  }

  // 4. Movable Gym Slot
  const gymDay = gymDays.find((g) => g.dayOfWeek === dow);
  let gymRange: { startMin: number; endMin: number; focusTitle: string } | null = null;
  if (gymDay && gymDay.exercises.length > 0) {
    const startMin = timeLocalToMinutes(gymDay.startLocal);
    const endMin = timeLocalToMinutes(gymDay.endLocal);
    gymRange = { startMin, endMin, focusTitle: gymDay.focusTitle };
    items.push({
      id: `gym_${dow}`,
      kind: 'gym',
      precedence: 'movable',
      title: `Gym · ${gymDay.focusTitle}`,
      subtitle: `${gymDay.exercises.length} curated exercises · Movable slot`,
      startLocal: gymDay.startLocal,
      endLocal: gymDay.endLocal,
      startMin,
      endMin,
      color: '#7C3AED',
      gymDay,
    });
  }

  // 5. Auto-Suggested Free-Gap Study Block (L3: capped to top 1–2 highest-value daytime gaps)
  if (topTask && hardClassRanges.length > 0) {
    const gaps = detectStudyGaps({
      hardClassRanges,
      softMealRanges,
      walkTimeMinutes,
      gymRange,
      dayStartMin: 9 * 60,
      dayEndMin: 19 * 60,
      minGapMinutes: 45,
    });
    const bestGap = gaps.find((g) => !g.overlapsGym) ?? gaps[0];
    if (bestGap) {
      const capEnd = Math.min(bestGap.endMin, bestGap.startMin + 60);
      items.push({
        id: `gap_${bestGap.startMin}`,
        kind: 'study_gap',
        precedence: 'suggested',
        title: `Study Gap · ${topTask.title}`,
        subtitle: `Walk-buffered (${walkTimeMinutes}m) · Suggested for top priority task`,
        startLocal: bestGap.startLocal,
        endLocal: minutesToTimeLocal(capEnd),
        startMin: bestGap.startMin,
        endMin: capEnd,
        color: '#2563EB',
        suggestedTask: topTask,
        conflictHint: bestGap.conflictHint,
      });
    }
  }

  items.sort((a, b) => {
    if (a.startMin !== b.startMin) return a.startMin - b.startMin;
    // Hard blocks render ahead of soft windows on exact tie
    if (a.precedence === 'hard' && b.precedence !== 'hard') return -1;
    if (b.precedence === 'hard' && a.precedence !== 'hard') return 1;
    return a.endMin - b.endMin;
  });

  return {
    items,
    isHoliday,
    holidayLabel,
    dayOrderOverride,
    messWeekNumber: weekNumber,
    isMessOffDate: isOffDate,
  };
}

export interface LiveBannerInfo {
  mode: 'in_class' | 'leave_now' | 'up_next' | 'evening_preview' | 'clear';
  headline: string;
  detail: string;
  mapsQuery?: string;
  courseId?: string;
}

export function computeLiveBanner(
  todayItems: TimelineItem[],
  now: Date,
  timeZone: string = DEFAULT_TIMEZONE,
  walkTimeMinutes: number = 10
): LiveBannerInfo {
  const parts = getLocalDateParts(now, timeZone);
  const nowMin = parts.hour * 60 + parts.minute;

  const activeClasses = todayItems.filter(
    (i) => (i.kind === 'class' || i.kind === 'calendar') && i.attendanceStatus !== 'cancelled'
  );

  // Check if currently inside a class
  const ongoing = activeClasses.find((c) => nowMin >= c.startMin && nowMin < c.endMin);
  if (ongoing) {
    const minsLeft = ongoing.endMin - nowMin;
    return {
      mode: 'in_class',
      headline: `In progress · ${ongoing.title}`,
      detail: `${minsLeft}m left${ongoing.location ? ` · ${ongoing.location}` : ''}`,
      mapsQuery: ongoing.mapsQuery,
      courseId: ongoing.courseId,
    };
  }

  // Next upcoming class today
  const nextClass = activeClasses.find((c) => c.startMin > nowMin);
  if (nextClass) {
    const minsUntil = nextClass.startMin - nowMin;
    const leaveIn = minsUntil - walkTimeMinutes;
    if (leaveIn <= 15) {
      return {
        mode: 'leave_now',
        headline: leaveIn <= 0 ? `Leave now · ${nextClass.title}` : `Leave in ${leaveIn}m · ${nextClass.title}`,
        detail: `Starts in ${minsUntil}m (${walkTimeMinutes}m walk)${nextClass.location ? ` · ${nextClass.location}` : ''}`,
        mapsQuery: nextClass.mapsQuery,
        courseId: nextClass.courseId,
      };
    }
    return {
      mode: 'up_next',
      headline: `Up next · ${nextClass.title}`,
      detail: `In ${Math.floor(minsUntil / 60) > 0 ? `${Math.floor(minsUntil / 60)}h ${minsUntil % 60}m` : `${minsUntil}m`}${nextClass.location ? ` · ${nextClass.location}` : ''}`,
      mapsQuery: nextClass.mapsQuery,
      courseId: nextClass.courseId,
    };
  }

  // Evening preview after 20:00
  if (parts.hour >= 20) {
    return {
      mode: 'evening_preview',
      headline: 'Evening Check-In · All classes done for today',
      detail: 'Capture any unlogged homework via Voice-to-Task and preview tomorrow’s schedule.',
    };
  }

  return {
    mode: 'clear',
    headline: 'Clear schedule ahead',
    detail: 'No more classes scheduled today. Good window to knock out high-priority assignments or hit the gym.',
  };
}

export type TimelineTemporalStatus = 'past' | 'now' | 'next' | 'upcoming';

export interface AnnotatedTimelineItem {
  item: TimelineItem;
  temporalStatus: TimelineTemporalStatus;
  showNowNextMarker: boolean;
  markerLabel?: 'Now' | 'Next';
}

/**
 * F4 Today Timeline Polish:
 * Classifies each item strictly in-place (never changes order):
 * - 'past': item endMin <= nowMin on Today
 * - 'now': startMin <= nowMin < endMin (not cancelled)
 * - 'next': first upcoming item with startMin > nowMin (not cancelled)
 * - 'upcoming': remaining future items (or all items on Tomorrow)
 */
export function annotateTimelineTemporalStatus(
  items: TimelineItem[],
  nowMin: number,
  isToday: boolean
): {
  entries: AnnotatedTimelineItem[];
  allFinishedToday: boolean;
  nowTimeLocal: string;
} {
  const clampedNowMin = Math.max(0, Math.min(24 * 60 - 1, Math.floor(nowMin)));
  const nowTimeLocal = minutesToTimeLocal(clampedNowMin);

  if (!isToday) {
    return {
      entries: items.map((item) => ({
        item,
        temporalStatus: 'upcoming',
        showNowNextMarker: false,
      })),
      allFinishedToday: false,
      nowTimeLocal,
    };
  }

  let markedNow = false;
  let markedNext = false;
  const entries: AnnotatedTimelineItem[] = items.map((item) => {
    const isCancelled = item.attendanceStatus === 'cancelled';
    if (item.endMin <= clampedNowMin) {
      return { item, temporalStatus: 'past', showNowNextMarker: false };
    }
    if (!isCancelled && item.startMin <= clampedNowMin && clampedNowMin < item.endMin) {
      const showMarker = !markedNow;
      markedNow = true;
      return {
        item,
        temporalStatus: 'now',
        showNowNextMarker: showMarker,
        markerLabel: showMarker ? 'Now' : undefined,
      };
    }
    if (!isCancelled && !markedNext && item.startMin > clampedNowMin) {
      markedNext = true;
      const showMarker = !markedNow;
      return {
        item,
        temporalStatus: 'next',
        showNowNextMarker: showMarker,
        markerLabel: 'Next',
      };
    }
    return { item, temporalStatus: 'upcoming', showNowNextMarker: false };
  });

  const allFinishedToday = items.length > 0 && entries.every((e) => e.temporalStatus === 'past');
  return { entries, allFinishedToday, nowTimeLocal };
}
