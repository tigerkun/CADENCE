import React, { useMemo, useState } from 'react';
import { Bell, CalendarPlus, Check, Clock, Download, Plus, Trash2 } from 'lucide-react';
import { useCadence } from '../services/store';
import { getLocalDateParts, localWallClockToUtcIso } from '../lib/dates';
import { isGoogleCalendarWritesEnabled } from '../lib/featureFlags';
import {
  buildPersonalReminderIcs,
  describeReminderRecurrence,
  getEffectiveReminderDueDate,
} from '../lib/personalReminders';
import {
  SCHEMA_VERSION,
  type PersonalReminder,
  type PersonalReminderRecurrence,
} from '../types/cadence';

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const PersonalRemindersPanel: React.FC = () => {
  const {
    profile,
    personalReminders,
    savePersonalReminder,
    completePersonalReminder,
    snoozePersonalReminder,
    deletePersonalReminder,
    scheduleCadenceAlert,
    user,
  } = useCadence();

  const tz = profile.timeZone || 'Asia/Kolkata';
  const todayLocal = useMemo(() => getLocalDateParts(new Date(), tz).dateLocal, [tz]);
  const ownerId = user?.uid || profile.ownerId || 'local_student';
  const writesOn = isGoogleCalendarWritesEnabled();

  const [title, setTitle] = useState('');
  const [timeLocal, setTimeLocal] = useState('09:00');
  const [recurrence, setRecurrence] = useState<PersonalReminderRecurrence>('daily');
  const [nextDueDateLocal, setNextDueDateLocal] = useState(todayLocal);
  const [weekdays, setWeekdays] = useState<number[]>([1, 3, 5]);
  const [intervalDays, setIntervalDays] = useState(3);
  const [dayOfMonth, setDayOfMonth] = useState(1);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    const reminder: PersonalReminder = {
      ownerId,
      id: `prem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: cleanTitle,
      timeLocal,
      recurrence,
      ...(recurrence === 'specific_weekdays' ? { weekdays: weekdays.length > 0 ? weekdays : [1] } : {}),
      ...(recurrence === 'every_n_days' ? { intervalDays: Math.max(1, intervalDays) } : {}),
      ...(recurrence === 'monthly_day' ? { dayOfMonth: Math.max(1, Math.min(31, dayOfMonth)) } : {}),
      nextDueDateLocal: nextDueDateLocal || todayLocal,
      completedDates: [],
      active: true,
      updatedAtUtc: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION,
    };
    await savePersonalReminder(reminder);
    setTitle('');
  };

  const handleDownloadIcs = (reminder: PersonalReminder) => {
    const ics = buildPersonalReminderIcs(reminder, tz);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reminder.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'reminder'}.ics`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sorted = useMemo(
    () =>
      [...personalReminders].sort((a, b) =>
        getEffectiveReminderDueDate(a).localeCompare(getEffectiveReminderDueDate(b)) ||
        a.timeLocal.localeCompare(b.timeLocal)
      ),
    [personalReminders]
  );

  return (
    <div data-testid="personal-reminders-panel" className="space-y-4">
      {/* Explicit iOS / closed-app banner disclaimer */}
      <div
        data-testid="reminders-inapp-note"
        className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-3 text-xs text-zinc-700 dark:text-zinc-300 flex items-start gap-2"
      >
        <Bell className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600 dark:text-indigo-400" />
        <span>
          Reminders show as <strong>in-app banners only</strong> (no closed-app push alerts on iOS). Export an <code>.ics</code> file below to get native Apple Calendar notifications while Calendar writes are OFF.
        </span>
      </div>

      {/* Add reminder form */}
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-3"
      >
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          New Recurring Reminder
        </h3>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Call home, Laundry, Pay hostel mess fee"
          data-testid="reminder-title-input"
          className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
        />
        <div className="grid grid-cols-2 gap-2">
          <input
            type="time"
            value={timeLocal}
            onChange={(e) => setTimeLocal(e.target.value || '09:00')}
            aria-label="Reminder time"
            className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
          />
          <input
            type="date"
            value={nextDueDateLocal}
            onChange={(e) => setNextDueDateLocal(e.target.value || todayLocal)}
            aria-label="First due date"
            className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
          />
        </div>
        <select
          value={recurrence}
          onChange={(e) => setRecurrence(e.target.value as PersonalReminderRecurrence)}
          aria-label="Recurrence rule"
          data-testid="reminder-recurrence-select"
          className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
        >
          <option value="daily">Daily</option>
          <option value="weekdays">Weekdays (Mon–Fri)</option>
          <option value="specific_weekdays">Specific weekdays</option>
          <option value="every_n_days">Every N days</option>
          <option value="monthly_day">Monthly on day</option>
        </select>

        {recurrence === 'specific_weekdays' && (
          <div className="flex flex-wrap gap-1.5">
            {DAY_LABELS.map((label, dow) => {
              const active = weekdays.includes(dow);
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() =>
                    setWeekdays((prev) =>
                      prev.includes(dow) ? prev.filter((d) => d !== dow) : [...prev, dow].sort()
                    )
                  }
                  className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold border ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}

        {recurrence === 'every_n_days' && (
          <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            Repeat every
            <input
              type="number"
              min={1}
              max={365}
              value={intervalDays}
              onChange={(e) => setIntervalDays(Math.max(1, Number(e.target.value) || 2))}
              className="w-20 min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px]"
            />
            days
          </label>
        )}

        {recurrence === 'monthly_day' && (
          <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            Day of month (1–31)
            <input
              type="number"
              min={1}
              max={31}
              value={dayOfMonth}
              onChange={(e) => setDayOfMonth(Math.max(1, Math.min(31, Number(e.target.value) || 1)))}
              className="w-20 min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px]"
            />
          </label>
        )}

        <button
          type="submit"
          data-testid="reminder-add-btn"
          className="w-full min-h-[44px] rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          Add Personal Reminder
        </button>
      </form>

      {/* Reminders list */}
      {sorted.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center text-sm text-zinc-600 dark:text-zinc-400">
          No recurring reminders yet. Add daily, weekday, or monthly personal routines above.
        </div>
      ) : (
        <div className="space-y-2">
          {sorted.map((r) => {
            const effectiveDue = getEffectiveReminderDueDate(r);
            return (
              <div
                key={r.id}
                data-testid="personal-reminder-row"
                className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 break-words">
                      {r.title}
                    </div>
                    <div className="text-xs text-zinc-600 dark:text-zinc-400">
                      Next: {effectiveDue} · {r.timeLocal} · {describeReminderRecurrence(r)}
                      {r.snoozedUntilLocal ? ` (Snoozed)` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void deletePersonalReminder(r.id)}
                    aria-label={`Delete ${r.title}`}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center text-zinc-500 hover:text-rose-600 shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void completePersonalReminder(r.id, todayLocal)}
                    data-testid="reminder-complete-btn"
                    className="min-h-[44px] px-3 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Check className="w-4 h-4" />
                    Done
                  </button>
                  <button
                    type="button"
                    onClick={() => void snoozePersonalReminder(r.id, 1)}
                    data-testid="reminder-snooze-btn"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Clock className="w-4 h-4" />
                    Snooze +1d
                  </button>
                  {writesOn ? (
                    <button
                      type="button"
                      onClick={() =>
                        scheduleCadenceAlert({
                          targetKind: 'due',
                          summary: r.title,
                          startUtc: localWallClockToUtcIso(effectiveDue, r.timeLocal, tz),
                          durationMinutes: 15,
                          popupMinutesBefore: 10,
                        })
                      }
                      className="min-h-[44px] px-3 rounded-xl border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <CalendarPlus className="w-4 h-4" />
                      Add to Calendar
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleDownloadIcs(r)}
                      data-testid="reminder-ics-btn"
                      className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <Download className="w-4 h-4" />
                      Download .ics
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default PersonalRemindersPanel;
