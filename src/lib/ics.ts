import ICAL from 'ical.js';
import {
  addDaysToLocalDate,
  DEFAULT_TIMEZONE,
  getLocalDateParts,
  isValidCalendarDate,
  localWallClockToUtcIso,
} from './dates';
import type {
  AcademicEvent,
  AcademicEventType,
  Course,
  DayOrderOverride,
  GymDay,
  TaskItem,
} from '../types/cadence';

/**
 * A3 & A8: Vetted, version-pinned ICS parsing and export powered by `ical.js` (v2.2.1).
 * - Handles RFC 5545 folded lines, VALUE=DATE, RRULE, EXDATE, and VTIMEZONE detection.
 * - Converts ICS exclusive all-day DTEND -> Cadence inclusive `endDate` on import (-1 day).
 * - Converts Cadence inclusive `endDate` -> ICS exclusive DTEND on export (+1 day).
 * - Emits explicit warnings when an ICS file uses non-local or complex VTIMEZONE rules
 *   that cannot be honored identically to Asia/Kolkata.
 */

export interface ParsedIcsAcademicEvent {
  uid: string;
  title: string;
  type: AcademicEventType;
  startDate: string; // YYYY-MM-DD (inclusive local date)
  endDate: string; // YYYY-MM-DD (inclusive local date)
  allDay: boolean;
  startTimeLocal?: string;
  endTimeLocal?: string;
  room?: string;
  notes?: string;
  confidence: 'high' | 'low';
  lowConfidenceFields: string[];
  hasRecurrence?: boolean;
  excludedDatesLocal?: string[];
}

export interface ParsedIcsScheduleRow {
  summary: string;
  location?: string;
  dayOfWeek: number; // 0..6
  startLocal: string;
  endLocal: string;
  excludedDatesLocal: string[];
}

export interface ParsedIcsCalendarResult {
  events: ParsedIcsAcademicEvent[];
  scheduleRows: ParsedIcsScheduleRow[];
  warnings: string[];
}

const BYDAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

const SUPPORTED_IST_TZIDS = new Set([
  'ASIA/KOLKATA',
  'ASIA/CALCUTTA',
  'INDIA STANDARD TIME',
  'IST',
  'UTC',
  'ETC/UTC',
  'GMT',
]);

/**
 * A3: Convert ICS exclusive all-day DTEND (`YYYY-MM-DD`) to Cadence inclusive `endDate`.
 * If `exclusiveEndDate <= startDate`, clamps cleanly to `startDate`.
 */
export function icsExclusiveEndDateToInclusive(startDate: string, exclusiveEndDate: string): string {
  const inclusive = addDaysToLocalDate(exclusiveEndDate, -1);
  return inclusive < startDate ? startDate : inclusive;
}

/**
 * A3: Convert Cadence inclusive `endDate` (`YYYY-MM-DD`) to ICS exclusive all-day DTEND (`YYYY-MM-DD`).
 */
export function inclusiveEndDateToIcsExclusive(inclusiveEndDate: string): string {
  return addDaysToLocalDate(inclusiveEndDate, 1);
}

function formatIcalTimeAsLocalDate(t: ICAL.Time): string {
  const y = String(t.year).padStart(4, '0');
  const m = String(t.month).padStart(2, '0');
  const d = String(t.day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatIcalTimeAsLocalClock(t: ICAL.Time): string {
  const hh = String(t.hour).padStart(2, '0');
  const mm = String(t.minute).padStart(2, '0');
  return `${hh}:${mm}`;
}

function classifyAcademicEventType(summary: string, description: string): AcademicEventType {
  const hay = `${summary} ${description}`.toLowerCase();
  if (/\b(vacation|recess|semester break|mid-?term break|winter break|summer break|diwali break|break)\b/.test(hay)) {
    return 'break';
  }
  if (/\b(holiday|jayanti|diwali|holi|eid|christmas|republic day|independence day|gandhi|dussehra|pongal|good friday|closed)\b/.test(hay)) {
    return 'holiday';
  }
  if (/\b(exam week|end-?sem(ester)? exams?|mid-?sem(ester)? exams?|examination week|final exam week)\b/.test(hay)) {
    return 'exam_week';
  }
  if (/\b(exam|midsem|endsem|viva|quiz|practical|test)\b/.test(hay)) {
    return 'exam';
  }
  if (/\b(fee|registration|add\/drop|last date|deadline|submission|enrollment|withdraw)\b/.test(hay)) {
    return 'admin_deadline';
  }
  return 'event';
}

function extractExdatesLocal(veventComp: ICAL.Component, timeZone: string): string[] {
  const exdates: string[] = [];
  const props = veventComp.getAllProperties('exdate');
  for (const prop of props) {
    const vals = prop.getValues();
    for (const v of vals) {
      if (v && typeof v === 'object' && 'year' in v) {
        const icalTime = v as ICAL.Time;
        if (icalTime.isDate) {
          exdates.push(formatIcalTimeAsLocalDate(icalTime));
        } else if (icalTime.zone === ICAL.Timezone.utcTimezone) {
          exdates.push(getLocalDateParts(icalTime.toJSDate(), timeZone).dateLocal);
        } else {
          exdates.push(formatIcalTimeAsLocalDate(icalTime));
        }
      }
    }
  }
  return Array.from(new Set(exdates)).sort();
}

/**
 * Parse an ICS file using `ical.js` into academic calendar events, weekly timetable rows,
 * and explicit timezone / recurrence warnings (A3, A8).
 */
export function parseIcsCalendarFile(
  icsText: string,
  timeZone: string = DEFAULT_TIMEZONE
): ParsedIcsCalendarResult {
  const warnings: string[] = [];
  const events: ParsedIcsAcademicEvent[] = [];
  const scheduleRows: ParsedIcsScheduleRow[] = [];

  let jcal: unknown;
  try {
    jcal = ICAL.parse(icsText);
  } catch (err) {
    return {
      events: [],
      scheduleRows: [],
      warnings: [`Could not parse ICS file: ${err instanceof Error ? err.message : 'invalid RFC 5545 format'}`],
    };
  }

  const vcalendar = new ICAL.Component(jcal as unknown[]);

  // Inspect VTIMEZONE components for DST / non-IST timezone rules we cannot honor natively (A8)
  const vtimezones = vcalendar.getAllSubcomponents('vtimezone');
  const unsupportedTzIds = new Set<string>();
  for (const vtz of vtimezones) {
    const tzid = String(vtz.getFirstPropertyValue('tzid') ?? '').trim();
    const hasDaylight = vtz.getAllSubcomponents('daylight').length > 0;
    const upper = tzid.toUpperCase();
    if (tzid && (!SUPPORTED_IST_TZIDS.has(upper) || hasDaylight)) {
      unsupportedTzIds.add(tzid);
    }
  }

  const vevents = vcalendar.getAllSubcomponents('vevent');
  let eventIndex = 0;

  for (const veventComp of vevents) {
    eventIndex += 1;
    const ev = new ICAL.Event(veventComp);
    const title = (ev.summary || '').trim();
    if (!title || !ev.startDate) continue;

    // Check TZID parameter on DTSTART for unsupported timezone rules
    const dtStartProp = veventComp.getFirstProperty('dtstart');
    const rawTzid = String(dtStartProp?.getParameter('tzid') ?? '').trim();
    const isUnsupportedTz = Boolean(rawTzid && !SUPPORTED_IST_TZIDS.has(rawTzid.toUpperCase()));
    if (isUnsupportedTz) {
      unsupportedTzIds.add(rawTzid);
    }

    const notes = (ev.description || '').trim() || undefined;
    const room = (ev.location || '').trim() || undefined;
    const uid = (ev.uid || `ics_${eventIndex}`).trim();
    const exdates = extractExdatesLocal(veventComp, timeZone);

    const rruleProp = veventComp.getFirstProperty('rrule');
    const rrule = rruleProp ? (rruleProp.getFirstValue() as ICAL.Recur | null) : null;

    if (ev.startDate.isDate) {
      // A3: Pure date-only VALUE=DATE event — NEVER convert through UTC instants!
      const startDate = formatIcalTimeAsLocalDate(ev.startDate);
      const rawEndDate = ev.endDate ? formatIcalTimeAsLocalDate(ev.endDate) : null;
      const endDate = rawEndDate
        ? icsExclusiveEndDateToInclusive(startDate, rawEndDate)
        : startDate;

      if (!isValidCalendarDate(startDate) || !isValidCalendarDate(endDate)) {
        warnings.push(`Skipped "${title}" because its date (${startDate}..${endDate}) is not a valid calendar date.`);
        continue;
      }

      const lowFields: string[] = [];
      if (isUnsupportedTz) lowFields.push('startDate');

      events.push({
        uid,
        title,
        type: classifyAcademicEventType(title, notes ?? ''),
        startDate,
        endDate,
        allDay: true,
        room,
        notes,
        confidence: lowFields.length > 0 ? 'low' : 'high',
        lowConfidenceFields: lowFields,
        hasRecurrence: Boolean(rrule),
        excludedDatesLocal: exdates,
      });
      continue;
    }

    // Timed event
    const isUtc = ev.startDate.zone === ICAL.Timezone.utcTimezone;
    const startDate = isUtc
      ? getLocalDateParts(ev.startDate.toJSDate(), timeZone).dateLocal
      : formatIcalTimeAsLocalDate(ev.startDate);
    const startTimeLocal = isUtc
      ? getLocalDateParts(ev.startDate.toJSDate(), timeZone).timeLocal
      : formatIcalTimeAsLocalClock(ev.startDate);

    let endDate = startDate;
    let endTimeLocal = startTimeLocal;
    if (ev.endDate) {
      const endIsUtc = ev.endDate.zone === ICAL.Timezone.utcTimezone;
      endDate = endIsUtc
        ? getLocalDateParts(ev.endDate.toJSDate(), timeZone).dateLocal
        : formatIcalTimeAsLocalDate(ev.endDate);
      endTimeLocal = endIsUtc
        ? getLocalDateParts(ev.endDate.toJSDate(), timeZone).timeLocal
        : formatIcalTimeAsLocalClock(ev.endDate);
    }

    if (rrule && rrule.freq === 'WEEKLY') {
      const byDayParts = rrule.parts?.BYDAY ?? [];
      const days: number[] = [];
      for (const token of byDayParts) {
        const key = String(token).slice(-2).toUpperCase();
        if (key in BYDAY_MAP) days.push(BYDAY_MAP[key]);
      }
      if (days.length === 0) {
        // Derive weekday from startDate purely in calendar math
        const [y, m, d] = startDate.split('-').map(Number);
        days.push(new Date(Date.UTC(y, m - 1, d)).getUTCDay());
      }
      for (const dow of days) {
        scheduleRows.push({
          summary: title,
          location: room,
          dayOfWeek: dow,
          startLocal: startTimeLocal,
          endLocal: endTimeLocal,
          excludedDatesLocal: exdates,
        });
      }
    } else {
      const lowFields: string[] = [];
      if (isUnsupportedTz) {
        lowFields.push('startTimeLocal');
      }
      events.push({
        uid,
        title,
        type: classifyAcademicEventType(title, notes ?? ''),
        startDate,
        endDate: endDate < startDate ? startDate : endDate,
        allDay: false,
        startTimeLocal,
        endTimeLocal,
        room,
        notes,
        confidence: lowFields.length > 0 ? 'low' : 'high',
        lowConfidenceFields: lowFields,
        hasRecurrence: Boolean(rrule),
        excludedDatesLocal: exdates,
      });
    }
  }

  if (unsupportedTzIds.size > 0) {
    warnings.push(
      `Unsupported or DST timezone rules detected (${Array.from(unsupportedTzIds).join(', ')}). Times were kept as wall-clock local times in ${timeZone}; please review flagged rows before saving.`
    );
  }

  return { events, scheduleRows, warnings };
}

/**
 * Convenience wrapper for timetable-only ICS import using vetted ical.js (A8).
 */
export function parseIcsTimetable(
  icsText: string,
  timeZone: string = DEFAULT_TIMEZONE
): ParsedIcsScheduleRow[] {
  return parseIcsCalendarFile(icsText, timeZone).scheduleRows;
}

function escapeIcsText(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function toIcsDateValue(dateLocal: string): string {
  return dateLocal.replace(/-/g, '');
}

function toIcsUtcStamp(isoUtc: string): string {
  return new Date(isoUtc).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

const ICAL_BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

/**
 * A3 & M2 Fallback: Export full semester calendar to an RFC 5545 `.ics` file.
 * - Converts inclusive `AcademicEvent.endDate` to exclusive ICS `DTEND;VALUE=DATE` (+1 day).
 * - Excludes `isSample` items and unconfirmed low-confidence items.
 * - Emits weekly recurring series with `EXDATE` for gym days (and optionally classes).
 */
export function buildSemesterIcsExport(params: {
  academicEvents: AcademicEvent[];
  tasks: TaskItem[];
  gymDays: GymDay[];
  courses?: Course[];
  includeClasses?: boolean;
  dayOrderOverrides?: DayOrderOverride[];
  semesterStartDate: string;
  semesterEndDate: string;
  timeZone?: string;
}): string {
  const tz = params.timeZone ?? DEFAULT_TIMEZONE;
  const nowStamp = toIcsUtcStamp(new Date().toISOString());
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Cadence Student Hub//Semester Calendar//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-TIMEZONE:${tz}`,
  ];

  // Collect holiday/break dates for EXDATEs
  const holidayDates = new Set<string>();
  for (const ev of params.academicEvents) {
    if (ev.isSample || (ev.confidence === 'low' && !ev.confirmed)) continue;
    if (ev.type === 'holiday' || ev.type === 'break') {
      let cur = ev.startDate;
      while (cur <= ev.endDate) {
        holidayDates.add(cur);
        cur = addDaysToLocalDate(cur, 1);
      }
    }
  }

  // 1. Academic events (holidays, breaks, exam_weeks, exams, admin_deadlines, events)
  for (const ev of params.academicEvents) {
    if (ev.isSample || (ev.confidence === 'low' && !ev.confirmed)) continue;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:cadence-ae-${ev.id}@cadence.app`);
    lines.push(`DTSTAMP:${nowStamp}`);
    if (ev.allDay || !ev.startTimeLocal) {
      // A3: Inclusive endDate -> exclusive ICS DTEND (+1 day)
      const exclusiveEnd = inclusiveEndDateToIcsExclusive(ev.endDate);
      lines.push(`DTSTART;VALUE=DATE:${toIcsDateValue(ev.startDate)}`);
      lines.push(`DTEND;VALUE=DATE:${toIcsDateValue(exclusiveEnd)}`);
    } else {
      const startUtc = localWallClockToUtcIso(ev.startDate, ev.startTimeLocal, tz);
      const endUtc = ev.endTimeLocal
        ? localWallClockToUtcIso(ev.endDate, ev.endTimeLocal, tz)
        : new Date(Date.parse(startUtc) + 120 * 60 * 1000).toISOString();
      lines.push(`DTSTART:${toIcsUtcStamp(startUtc)}`);
      lines.push(`DTEND:${toIcsUtcStamp(endUtc)}`);
    }
    lines.push(`SUMMARY:${escapeIcsText(ev.title)}`);
    if (ev.room) lines.push(`LOCATION:${escapeIcsText(ev.room)}`);
    if (ev.notes) lines.push(`DESCRIPTION:${escapeIcsText(ev.notes)}`);
    lines.push('END:VEVENT');
  }

  // 2. Active non-sample Tasks with due dates
  for (const task of params.tasks) {
    if (task.isSample || task.completed || task.archived || !task.dueAtUtc) continue;
    const dueMs = Date.parse(task.dueAtUtc);
    if (Number.isNaN(dueMs)) continue;
    const startUtc = new Date(dueMs - 30 * 60 * 1000).toISOString();
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:cadence-task-${task.id}@cadence.app`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART:${toIcsUtcStamp(startUtc)}`);
    lines.push(`DTEND:${toIcsUtcStamp(task.dueAtUtc)}`);
    lines.push(`SUMMARY:${escapeIcsText(`Due: ${task.title}`)}`);
    if (task.notes) lines.push(`DESCRIPTION:${escapeIcsText(task.notes)}`);
    lines.push('END:VEVENT');
  }

  // 3. Weekly recurring Gym series (A5)
  const untilUtc = toIcsUtcStamp(localWallClockToUtcIso(params.semesterEndDate, '23:59', tz));
  for (const gym of params.gymDays) {
    if (!gym.exercises || gym.exercises.length === 0) continue;
    // Find first date in semester matching gym.dayOfWeek
    let firstDate = params.semesterStartDate;
    for (let i = 0; i < 7; i++) {
      const candidate = addDaysToLocalDate(params.semesterStartDate, i);
      const [y, m, d] = candidate.split('-').map(Number);
      if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === gym.dayOfWeek) {
        firstDate = candidate;
        break;
      }
    }
    const startUtc = localWallClockToUtcIso(firstDate, gym.startLocal || '17:30', tz);
    const endUtc = localWallClockToUtcIso(firstDate, gym.endLocal || '18:45', tz);
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:cadence-gym-d${gym.dayOfWeek}@cadence.app`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART:${toIcsUtcStamp(startUtc)}`);
    lines.push(`DTEND:${toIcsUtcStamp(endUtc)}`);
    lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${ICAL_BYDAY[gym.dayOfWeek]};UNTIL=${untilUtc}`);
    lines.push(`SUMMARY:${escapeIcsText(`Gym: ${gym.focusTitle}`)}`);
    lines.push('END:VEVENT');
  }

  // 4. Optional weekly recurring Course series with EXDATE for holidays (A5)
  if (params.includeClasses && params.courses) {
    for (const course of params.courses) {
      if (course.isSample) continue;
      for (const blk of Object.values(course.scheduleBlocksById)) {
        let firstDate = params.semesterStartDate;
        for (let i = 0; i < 7; i++) {
          const candidate = addDaysToLocalDate(params.semesterStartDate, i);
          const [y, m, d] = candidate.split('-').map(Number);
          if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === blk.dayOfWeek) {
            firstDate = candidate;
            break;
          }
        }
        const startUtc = localWallClockToUtcIso(firstDate, blk.startLocal, tz);
        const endUtc = localWallClockToUtcIso(firstDate, blk.endLocal, tz);
        const matchingExdates = Array.from(holidayDates)
          .filter((dStr) => {
            const [y, m, d] = dStr.split('-').map(Number);
            return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === blk.dayOfWeek;
          })
          .map((dStr) => toIcsUtcStamp(localWallClockToUtcIso(dStr, blk.startLocal, tz)));

        lines.push('BEGIN:VEVENT');
        lines.push(`UID:cadence-cls-${course.id}-${blk.blockId}@cadence.app`);
        lines.push(`DTSTAMP:${nowStamp}`);
        lines.push(`DTSTART:${toIcsUtcStamp(startUtc)}`);
        lines.push(`DTEND:${toIcsUtcStamp(endUtc)}`);
        lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${ICAL_BYDAY[blk.dayOfWeek]};UNTIL=${untilUtc}`);
        if (matchingExdates.length > 0) {
          lines.push(`EXDATE:${matchingExdates.join(',')}`);
        }
        lines.push(`SUMMARY:${escapeIcsText(`${course.code} ${course.name}`)}`);
        if (course.location) lines.push(`LOCATION:${escapeIcsText(course.location)}`);
        lines.push('END:VEVENT');
      }
    }
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
