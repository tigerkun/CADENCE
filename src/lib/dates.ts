import type { Course, RelativeDateExpression } from '../types/cadence';

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export interface LocalDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
  weekday: number; // 0=Sun..6=Sat
  dateLocal: string; // YYYY-MM-DD
  timeLocal: string; // HH:mm
}

const LOCAL_PARTS_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const DISPLAY_DATE_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const DISPLAY_TIME_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const INR_INT_FORMATTER = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const INR_DEC_FORMATTER = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function getCachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  locale: string,
  optionsFactory: () => Intl.DateTimeFormatOptions,
  timeZone: string
): Intl.DateTimeFormat {
  let fmt = cache.get(timeZone);
  if (!fmt) {
    if (cache.size >= 32) {
      const firstKey = cache.keys().next().value;
      if (firstKey !== undefined) cache.delete(firstKey);
    }
    fmt = new Intl.DateTimeFormat(locale, optionsFactory());
    cache.set(timeZone, fmt);
  }
  return fmt;
}

const WEEKDAY_SHORT_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getLocalDateParts(date: Date, timeZone: string = DEFAULT_TIMEZONE): LocalDateParts {
  const fmt = getCachedFormatter(
    LOCAL_PARTS_FORMATTER_CACHE,
    'en-CA',
    () => ({
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      weekday: 'short',
    }),
    timeZone
  );
  const parts = fmt.formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let wdStr = '';
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    switch (p.type) {
      case 'year':
        year = Number(p.value);
        break;
      case 'month':
        month = Number(p.value);
        break;
      case 'day':
        day = Number(p.value);
        break;
      case 'hour':
        hour = Number(p.value);
        break;
      case 'minute':
        minute = Number(p.value);
        break;
      case 'weekday':
        wdStr = p.value;
        break;
    }
  }
  if (hour === 24) hour = 0;
  const weekday = WEEKDAY_SHORT_MAP[wdStr] ?? date.getDay();

  return {
    year,
    month,
    day,
    hour,
    minute,
    weekday,
    dateLocal: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    timeLocal: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

/**
 * Convert a local wall-clock date ("YYYY-MM-DD") + time ("HH:mm") in `timeZone`
 * into a canonical UTC ISO-8601 string using Intl offset inversion (zero external deps).
 */
export function localWallClockToUtcIso(
  dateLocal: string,
  timeLocal: string,
  timeZone: string = DEFAULT_TIMEZONE
): string {
  const [y, m, d] = dateLocal.split('-').map(Number);
  const [hh, mm] = timeLocal.split(':').map(Number);
  // Start with a UTC guess matching the desired wall-clock components
  const guessMs = Date.UTC(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0, 0);
  const rendered = getLocalDateParts(new Date(guessMs), timeZone);
  const renderedAsUtc = Date.UTC(
    rendered.year,
    rendered.month - 1,
    rendered.day,
    rendered.hour,
    rendered.minute,
    0,
    0
  );
  const offsetMs = renderedAsUtc - guessMs;
  const corrected = new Date(guessMs - offsetMs);
  // Second pass handles DST boundaries cleanly
  const rendered2 = getLocalDateParts(corrected, timeZone);
  const rendered2AsUtc = Date.UTC(
    rendered2.year,
    rendered2.month - 1,
    rendered2.day,
    rendered2.hour,
    rendered2.minute,
    0,
    0
  );
  const finalMs = corrected.getTime() - (rendered2AsUtc - guessMs);
  return new Date(finalMs).toISOString();
}

export function addDaysToLocalDate(dateLocal: string, days: number): string {
  const [y, m, d] = dateLocal.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function dayOfWeekForLocalDate(dateLocal: string): number {
  const [y, m, d] = dateLocal.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay();
}

const ISO_DATE_LOCAL_REGEX = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME_LOCAL_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * C4: Strict calendar-date validator.
 * Rejects impossible calendar dates like "2026-02-31", "2026-04-31", or "2026-02-29" (non-leap),
 * while accepting valid leap dates like "2028-02-29".
 */
export function isValidCalendarDate(dateLocal: string): boolean {
  const match = ISO_DATE_LOCAL_REGEX.exec(dateLocal);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

export function isValidTimeLocal(timeLocal: string): boolean {
  return TIME_LOCAL_REGEX.test(timeLocal);
}

/**
 * C3 & C4: Client-side validation for AcademicEvent forms and importers matching Firestore rules.
 */
export function validateAcademicEventFields(input: {
  title: string;
  startDate: string;
  endDate: string;
  allDay: boolean;
  startTimeLocal?: string | null;
  endTimeLocal?: string | null;
  room?: string | null;
  notes?: string | null;
}): string[] {
  const errors: string[] = [];
  const trimmedTitle = (input.title || '').trim();
  if (!trimmedTitle) errors.push('Title is required.');
  if (trimmedTitle.length > 200) errors.push('Title must be 200 characters or fewer.');
  if (input.room && input.room.length > 100) errors.push('Room must be 100 characters or fewer.');
  if (input.notes && input.notes.length > 2000) errors.push('Notes must be 2,000 characters or fewer.');

  const startValid = isValidCalendarDate(input.startDate);
  const endValid = isValidCalendarDate(input.endDate);
  if (!startValid) errors.push(`Start date "${input.startDate}" is not a valid calendar date.`);
  if (!endValid) errors.push(`End date "${input.endDate}" is not a valid calendar date.`);
  if (startValid && endValid && input.endDate < input.startDate) {
    errors.push('End date cannot be earlier than start date.');
  }

  if (input.allDay) {
    if (input.startTimeLocal || input.endTimeLocal) {
      errors.push('All-day events cannot have start or end times.');
    }
  } else {
    if (!input.startTimeLocal || !isValidTimeLocal(input.startTimeLocal)) {
      errors.push('Timed events require a valid start time (HH:mm).');
    }
    if (input.endTimeLocal) {
      if (!isValidTimeLocal(input.endTimeLocal)) {
        errors.push('End time must be in valid HH:mm format.');
      } else if (
        startValid &&
        endValid &&
        input.startDate === input.endDate &&
        input.startTimeLocal &&
        input.endTimeLocal <= input.startTimeLocal
      ) {
        errors.push('End time must be after start time for single-day events.');
      }
    }
  }

  return errors;
}

export function timeLocalToMinutes(timeLocal: string): number {
  const [h, m] = timeLocal.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function minutesToTimeLocal(minutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatTimeDisplay(timeLocal: string): string {
  const [hRaw, mRaw] = timeLocal.split(':').map(Number);
  const h = hRaw || 0;
  const m = mRaw || 0;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export function formatUtcForDisplay(
  utcIso: string,
  timeZone: string = DEFAULT_TIMEZONE,
  options?: { includeTime?: boolean; hasDueTime?: boolean }
): string {
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return '';
  const dateFmt = getCachedFormatter(
    DISPLAY_DATE_FORMATTER_CACHE,
    'en-IN',
    () => ({
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }),
    timeZone
  );
  const dateStr = dateFmt.format(d);
  if (options?.includeTime === false) return dateStr;
  if (options?.hasDueTime === false) return `${dateStr} · 23:59 (no time set)`;
  const timeFmt = getCachedFormatter(
    DISPLAY_TIME_FORMATTER_CACHE,
    'en-IN',
    () => ({
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }),
    timeZone
  );
  return `${dateStr} · ${timeFmt.format(d)}`;
}

/**
 * W6: Format INR with en-IN grouping (e.g., ₹1,24,500)
 */
export function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const hasDecimals = Math.abs(safe % 1) > 0.0001;
  return (hasDecimals ? INR_DEC_FORMATTER : INR_INT_FORMATTER).format(safe);
}

export interface ClassroomDueInput {
  dueDate?: { year?: number; month?: number; day?: number };
  dueTime?: { hours?: number; minutes?: number };
}

/**
 * Classroom UTC Due-Date Conversion (L6):
 * - When Classroom gives dueDate + dueTime (UTC), build exact UTC ISO (`hasDueTime: true`).
 * - When Classroom omits dueTime, treat as 23:59 in the student's display timezone (`hasDueTime: false`).
 */
export function convertClassroomDueDate(
  input: ClassroomDueInput,
  timeZone: string = DEFAULT_TIMEZONE
): { dueAtUtc: string | null; hasDueTime: boolean } {
  if (!input.dueDate || !input.dueDate.year || !input.dueDate.month || !input.dueDate.day) {
    return { dueAtUtc: null, hasDueTime: false };
  }
  const { year, month, day } = input.dueDate;
  const dateLocal = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

  if (input.dueTime && typeof input.dueTime.hours === 'number') {
    const hours = input.dueTime.hours;
    const minutes = input.dueTime.minutes ?? 0;
    const utcIso = new Date(Date.UTC(year, month - 1, day, hours, minutes, 0, 0)).toISOString();
    return { dueAtUtc: utcIso, hasDueTime: true };
  }

  // L6: No time provided -> 23:59 in display timezone, flagged `hasDueTime: false`
  const dueAtUtc = localWallClockToUtcIso(dateLocal, '23:59', timeZone);
  return { dueAtUtc, hasDueTime: false };
}

export interface ResolvedRelativeDate {
  dueAtUtc: string | null;
  hasDueTime: boolean;
  dateLocal: string | null;
  timeLocal: string | null;
  rejectedPast: boolean;
  errorReason?: string;
}

/**
 * L6 & L7: Deterministic Relative-Date Resolver in Application Code.
 * Gemini returns a structured RelativeDateExpression; app code resolves it
 * against local `now` and the student's timetable, rejecting past dates.
 */
export function resolveRelativeDateExpression(
  expr: RelativeDateExpression,
  now: Date,
  timeZone: string = DEFAULT_TIMEZONE,
  matchedCourse?: Course | null
): ResolvedRelativeDate {
  if (!expr || expr.kind === 'none') {
    return { dueAtUtc: null, hasDueTime: false, dateLocal: null, timeLocal: null, rejectedPast: false };
  }

  const nowLocal = getLocalDateParts(now, timeZone);
  let targetDateLocal: string | null = null;
  let targetTimeLocal: string | null =
    expr.timeLocal && isValidTimeLocal(expr.timeLocal) ? expr.timeLocal : null;
  let hasDueTime = Boolean(targetTimeLocal);

  if (expr.isMidnightPhrase) {
    // L6: "Midnight Friday" resolves to Friday 23:59
    targetTimeLocal = '23:59';
    hasDueTime = true;
  }

  if (expr.kind === 'absolute' && expr.isoDate) {
    if (!isValidCalendarDate(expr.isoDate)) {
      return {
        dueAtUtc: null,
        hasDueTime: false,
        dateLocal: null,
        timeLocal: null,
        rejectedPast: false,
        errorReason: `Invalid calendar date "${expr.isoDate}".`,
      };
    }
    targetDateLocal = expr.isoDate;
  } else if (expr.kind === 'offsetDays') {
    const offset = typeof expr.daysOffset === 'number' ? expr.daysOffset : 0;
    targetDateLocal = addDaysToLocalDate(nowLocal.dateLocal, offset);
  } else if (expr.kind === 'weekday' && typeof expr.weekday === 'number') {
    const targetDow = ((expr.weekday % 7) + 7) % 7;
    const weekOffset = expr.weekOffset ?? 0;
    let delta = (targetDow - nowLocal.weekday + 7) % 7;
    if (weekOffset >= 1) {
      // "next Tuesday": always strictly in the next occurrence / next week
      if (delta === 0) {
        delta = 7 * weekOffset;
      } else if (weekOffset === 1 && delta <= 7) {
        // If today is Sunday(0) and target is Tuesday(2), "next Tuesday" is +2 or +9?
        // Standard student intent: if targetDow <= nowLocal.weekday, delta already lands in next week;
        // if targetDow > nowLocal.weekday and weekOffset === 1, advance into the following calendar week if already same week,
        // OR if delta === 0, +7. Let's handle cleanly:
        // Start of current ISO week (Mon=1..Sun=7): move to weekOffset weeks ahead.
        const currentIsoDow = nowLocal.weekday === 0 ? 7 : nowLocal.weekday;
        const targetIsoDow = targetDow === 0 ? 7 : targetDow;
        const daysToNextWeekStart = 8 - currentIsoDow;
        delta = daysToNextWeekStart + (targetIsoDow - 1) + (weekOffset - 1) * 7;
      } else {
        delta += 7 * (weekOffset - 1);
      }
    } else if (delta === 0 && targetTimeLocal) {
      const targetMin = timeLocalToMinutes(targetTimeLocal);
      const nowMin = nowLocal.hour * 60 + nowLocal.minute;
      if (targetMin <= nowMin) {
        // Same weekday earlier today -> keep as today so past-date rejection catches or advances intentionally
        delta = 0;
      }
    }
    targetDateLocal = addDaysToLocalDate(nowLocal.dateLocal, delta);
  } else if (expr.kind === 'beforeNextClass') {
    // Look ahead 1..14 days for the next scheduled block of matchedCourse (or offsetDays if specified)
    const minDays = typeof expr.daysOffset === 'number' ? Math.max(0, expr.daysOffset) : 0;
    if (matchedCourse) {
      const blocks = Object.values(matchedCourse.scheduleBlocksById);
      for (let d = minDays; d <= 14; d++) {
        const candidateDate = addDaysToLocalDate(nowLocal.dateLocal, d);
        const dow = dayOfWeekForLocalDate(candidateDate);
        const dayBlocks = blocks
          .filter((b) => b.dayOfWeek === dow)
          .sort((a, b) => timeLocalToMinutes(a.startLocal) - timeLocalToMinutes(b.startLocal));
        for (const blk of dayBlocks) {
          const candidateUtc = localWallClockToUtcIso(candidateDate, blk.startLocal, timeZone);
          if (Date.parse(candidateUtc) > now.getTime()) {
            targetDateLocal = candidateDate;
            targetTimeLocal = blk.startLocal;
            hasDueTime = true;
            break;
          }
        }
        if (targetDateLocal) break;
      }
    }
    if (!targetDateLocal) {
      // Fallback to daysOffset (e.g., tomorrow) at 09:00 if no matching course block found
      targetDateLocal = addDaysToLocalDate(nowLocal.dateLocal, Math.max(1, minDays));
      if (!targetTimeLocal) {
        targetTimeLocal = '09:00';
        hasDueTime = true;
      }
    }
  }

  if (!targetDateLocal) {
    return { dueAtUtc: null, hasDueTime: false, dateLocal: null, timeLocal: null, rejectedPast: false };
  }

  // L6: If no explicit time set, default to 23:59 in display timezone and mark hasDueTime = false
  const effectiveTime = targetTimeLocal ?? '23:59';
  const dueAtUtc = localWallClockToUtcIso(targetDateLocal, effectiveTime, timeZone);

  if (Date.parse(dueAtUtc) < now.getTime()) {
    // L7: Reject resolved dates in the past so the review sheet asks the student to fix them
    return {
      dueAtUtc: null,
      hasDueTime,
      dateLocal: targetDateLocal,
      timeLocal: effectiveTime,
      rejectedPast: true,
      errorReason: `Resolved date (${targetDateLocal} ${effectiveTime}) is in the past. Please pick a future deadline.`,
    };
  }

  return {
    dueAtUtc,
    hasDueTime,
    dateLocal: targetDateLocal,
    timeLocal: effectiveTime,
    rejectedPast: false,
  };
}

/**
 * Fallback .ics generator for single reminders when Google Calendar is disconnected
 */
export function buildIcsReminderFile(params: {
  title: string;
  description?: string;
  location?: string;
  startUtc: string;
  durationMinutes?: number;
  alarmMinutesBefore?: number;
}): string {
  const start = new Date(params.startUtc);
  const end = new Date(start.getTime() + (params.durationMinutes ?? 30) * 60 * 1000);
  const fmt = (d: Date) =>
    d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const esc = (s: string) => s.replace(/[\r\n]+/g, '\\n').replace(/[,;]/g, '\\$&');
  const alarm = params.alarmMinutesBefore ?? 15;

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Cadence Student Hub//EN',
    'BEGIN:VEVENT',
    `UID:cadence-${Date.now()}@cadence.app`,
    `DTSTAMP:${fmt(new Date())}`,
    `DTSTART:${fmt(start)}`,
    `DTEND:${fmt(end)}`,
    `SUMMARY:${esc(params.title)}`,
    params.description ? `DESCRIPTION:${esc(params.description)}` : '',
    params.location ? `LOCATION:${esc(params.location)}` : '',
    'BEGIN:VALARM',
    `TRIGGER:-PT${alarm}M`,
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(params.title)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .filter(Boolean)
    .join('\r\n');
}

export interface BuildMapsUrlOptions {
  campusPrefix?: string;
  userAgent?: string;
  preferAppleScheme?: boolean;
}

export function isIosUserAgent(userAgent?: string): boolean {
  const ua =
    userAgent ??
    (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
      ? navigator.userAgent
      : '');
  return /iPhone|iPad|iPod/i.test(ua);
}

/**
 * S5b Maps Link Builder:
 * - Appends campusMapsPrefix when configured and not already in query.
 * - Uses Apple Maps on iOS (`https://maps.apple.com/?q=...` or `maps://?q=...`) and Google Maps fallback otherwise.
 */
export function buildMapsUrl(query: string, opts?: BuildMapsUrlOptions): string {
  const trimmedQuery = (query || '').trim();
  const prefix = (opts?.campusPrefix || '').trim();
  const fullQuery =
    prefix &&
    trimmedQuery &&
    !trimmedQuery.toLowerCase().includes(prefix.toLowerCase())
      ? `${trimmedQuery}, ${prefix}`
      : trimmedQuery || prefix;
  const encoded = encodeURIComponent(fullQuery);
  if (isIosUserAgent(opts?.userAgent)) {
    return opts?.preferAppleScheme ? `maps://?q=${encoded}` : `https://maps.apple.com/?q=${encoded}`;
  }
  return `https://maps.google.com/?q=${encoded}`;
}
