import { addDaysToLocalDate, dayOfWeekForLocalDate } from './dates';
import type { PersonalReminder } from '../types/cadence';

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month1Based: number): number {
  switch (month1Based) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function parseYmd(dateLocal: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateLocal.split('-').map(Number);
  return {
    year: Number.isFinite(y) ? y : 2026,
    month: Number.isFinite(m) ? m : 1,
    day: Number.isFinite(d) ? d : 1,
  };
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Deterministic next recurrence date strictly after `afterDateLocal`.
 * Properly handles month-end clamping and leap years for `monthly_day`
 * (e.g. dayOfMonth=31 -> Jan 31 -> Feb 28 (or Feb 29 on leap year) -> Mar 31).
 */
export function computeNextReminderDateLocal(
  reminder: Pick<PersonalReminder, 'recurrence' | 'weekdays' | 'intervalDays' | 'dayOfMonth'>,
  afterDateLocal: string
): string {
  switch (reminder.recurrence) {
    case 'daily':
      return addDaysToLocalDate(afterDateLocal, 1);

    case 'weekdays': {
      let candidate = addDaysToLocalDate(afterDateLocal, 1);
      for (let i = 0; i < 7; i++) {
        const dow = dayOfWeekForLocalDate(candidate);
        if (dow >= 1 && dow <= 5) return candidate;
        candidate = addDaysToLocalDate(candidate, 1);
      }
      return candidate;
    }

    case 'specific_weekdays': {
      const allowed = new Set(
        Array.isArray(reminder.weekdays) && reminder.weekdays.length > 0
          ? reminder.weekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
          : [1]
      );
      if (allowed.size === 0) allowed.add(1);
      let candidate = addDaysToLocalDate(afterDateLocal, 1);
      for (let i = 0; i < 8; i++) {
        if (allowed.has(dayOfWeekForLocalDate(candidate))) return candidate;
        candidate = addDaysToLocalDate(candidate, 1);
      }
      return candidate;
    }

    case 'every_n_days': {
      const step = Math.max(1, Math.min(365, Math.floor(reminder.intervalDays ?? 2)));
      return addDaysToLocalDate(afterDateLocal, step);
    }

    case 'monthly_day': {
      const { year, month } = parseYmd(afterDateLocal);
      const targetDay = Math.max(1, Math.min(31, Math.floor(reminder.dayOfMonth ?? 1)));
      const nextMonth = month === 12 ? 1 : month + 1;
      const nextYear = month === 12 ? year + 1 : year;
      const clampedDay = Math.min(targetDay, daysInMonth(nextYear, nextMonth));
      return formatYmd(nextYear, nextMonth, clampedDay);
    }
  }
}

/**
 * Returns the active due date for a reminder (respecting any active snooze).
 */
export function getEffectiveReminderDueDate(reminder: PersonalReminder): string {
  if (reminder.snoozedUntilLocal && reminder.snoozedUntilLocal > reminder.nextDueDateLocal) {
    return reminder.snoozedUntilLocal;
  }
  return reminder.nextDueDateLocal;
}

/**
 * True if the reminder is active and due on or before `dateLocal` (for today/overdue),
 * or matches a future occurrence on `dateLocal` (for calendar view projection).
 */
export function isReminderDueOnDate(
  reminder: PersonalReminder,
  dateLocal: string,
  opts?: { includeOverdueOnToday?: string }
): boolean {
  if (!reminder.active) return false;
  if (reminder.completedDates.includes(dateLocal)) return false;

  const effectiveDue = getEffectiveReminderDueDate(reminder);
  if (dateLocal === effectiveDue) return true;
  if (opts?.includeOverdueOnToday && dateLocal === opts.includeOverdueOnToday && effectiveDue < dateLocal) {
    return true;
  }
  if (dateLocal < effectiveDue) return false;

  // For calendar dates strictly after effectiveDue, project deterministically
  switch (reminder.recurrence) {
    case 'daily':
      return true;
    case 'weekdays': {
      const dow = dayOfWeekForLocalDate(dateLocal);
      return dow >= 1 && dow <= 5;
    }
    case 'specific_weekdays': {
      const allowed = new Set(reminder.weekdays ?? [1]);
      return allowed.has(dayOfWeekForLocalDate(dateLocal));
    }
    case 'every_n_days': {
      const step = Math.max(1, Math.floor(reminder.intervalDays ?? 2));
      const a = Date.parse(`${effectiveDue}T00:00:00Z`);
      const b = Date.parse(`${dateLocal}T00:00:00Z`);
      const diffDays = Math.round((b - a) / 86_400_000);
      return diffDays >= 0 && diffDays % step === 0;
    }
    case 'monthly_day': {
      const { year, month, day } = parseYmd(dateLocal);
      const targetDay = Math.max(1, Math.min(31, Math.floor(reminder.dayOfMonth ?? 1)));
      return day === Math.min(targetDay, daysInMonth(year, month));
    }
  }
}

export function listRemindersDueOnDate(
  reminders: PersonalReminder[],
  dateLocal: string,
  todayLocal?: string
): PersonalReminder[] {
  return reminders
    .filter((r) => isReminderDueOnDate(r, dateLocal, { includeOverdueOnToday: todayLocal }))
    .sort((a, b) => a.timeLocal.localeCompare(b.timeLocal) || a.title.localeCompare(b.title));
}

export function describeReminderRecurrence(reminder: PersonalReminder): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  switch (reminder.recurrence) {
    case 'daily':
      return 'Every day';
    case 'weekdays':
      return 'Weekdays (Mon–Fri)';
    case 'specific_weekdays':
      return `Every ${(reminder.weekdays ?? [1]).map((d) => days[d] ?? 'Mon').join(', ')}`;
    case 'every_n_days':
      return `Every ${Math.max(1, reminder.intervalDays ?? 2)} days`;
    case 'monthly_day':
      return `Monthly on day ${Math.max(1, Math.min(31, reminder.dayOfMonth ?? 1))}`;
  }
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

const ICS_WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/**
 * Generates an RFC 5545 .ics calendar file for a personal recurring reminder
 * (used when Google Calendar writes flag is OFF).
 */
export function buildPersonalReminderIcs(
  reminder: PersonalReminder,
  timeZone = 'Asia/Kolkata'
): string {
  const dateCompact = reminder.nextDueDateLocal.replace(/-/g, '');
  const [hhRaw, mmRaw] = (reminder.timeLocal || '09:00').split(':');
  const hh = String(Math.max(0, Math.min(23, Number(hhRaw) || 9))).padStart(2, '0');
  const mm = String(Math.max(0, Math.min(59, Number(mmRaw) || 0))).padStart(2, '0');
  const endTotalMin = Math.min(23 * 60 + 55, Number(hh) * 60 + Number(mm) + 15);
  const endHh = String(Math.floor(endTotalMin / 60)).padStart(2, '0');
  const endMm = String(endTotalMin % 60).padStart(2, '0');

  let rrule = 'FREQ=DAILY';
  if (reminder.recurrence === 'weekdays') {
    rrule = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
  } else if (reminder.recurrence === 'specific_weekdays') {
    const byDay = (reminder.weekdays ?? [1])
      .filter((d) => d >= 0 && d <= 6)
      .map((d) => ICS_WEEKDAYS[d])
      .join(',');
    rrule = `FREQ=WEEKLY;BYDAY=${byDay || 'MO'}`;
  } else if (reminder.recurrence === 'every_n_days') {
    rrule = `FREQ=DAILY;INTERVAL=${Math.max(1, Math.floor(reminder.intervalDays ?? 2))}`;
  } else if (reminder.recurrence === 'monthly_day') {
    const dom = Math.max(1, Math.min(31, Math.floor(reminder.dayOfMonth ?? 1)));
    rrule = `FREQ=MONTHLY;BYMONTHDAY=${dom}`;
  }

  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Cadence//Personal Reminders//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:cadence-rem-${reminder.id}@cadence.local`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;TZID=${timeZone}:${dateCompact}T${hh}${mm}00`,
    `DTEND;TZID=${timeZone}:${dateCompact}T${endHh}${endMm}00`,
    `RRULE:${rrule}`,
    `SUMMARY:${escapeIcsText(reminder.title)}`,
    ...(reminder.notes ? [`DESCRIPTION:${escapeIcsText(reminder.notes)}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.join('\r\n');
}
