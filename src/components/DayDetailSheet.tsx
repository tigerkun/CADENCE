import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Circle,
  Dumbbell,
  ExternalLink,
  Eye,
  MapPin,
  Mic,
  Plus,
  Repeat,
  Trash2,
  Utensils,
  X,
} from 'lucide-react';
import { buildDeterministicAcademicEventId } from '../lib/academicImport';
import { buildDayBundle } from '../lib/calendarViewHelpers';
import { courseDisplayName } from '../lib/courseLabels';
import {
  buildMapsUrl,
  formatTimeDisplay,
  formatUtcForDisplay,
  validateAcademicEventFields,
} from '../lib/dates';
import { listRemindersDueOnDate } from '../lib/personalReminders';
import type { CrunchBannerRange } from '../lib/semesterCalendar';
import { useCadence } from '../services/store';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicEventType,
  type AttendanceStatus,
  type CalendarLayerPrefs,
} from '../types/cadence';

interface DayDetailSheetProps {
  dateLocal: string | null;
  layers: CalendarLayerPrefs;
  crunchRanges?: CrunchBannerRange[];
  onClose: () => void;
  onOpenVoiceCapture: (courseId?: string | null) => void;
}

const WEEKDAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const EVENT_TYPE_LABEL: Record<AcademicEventType, string> = {
  holiday: 'Holiday',
  break: 'Break',
  exam_week: 'Exam Week',
  exam: 'Exam',
  admin_deadline: 'Admin / Fee Deadline',
  event: 'College Event',
};

const INTENSITY_LABEL: Record<string, { label: string; textClass: string; barClass: string }> = {
  none: {
    label: 'Clear',
    textClass: 'text-[#6B7280] dark:text-[#94A3B8]',
    barClass: 'bg-[#E4E7EF] dark:bg-[#262B38]',
  },
  light: {
    label: 'Light load',
    textClass: 'text-[#15803D] dark:text-[#34D399]',
    barClass: 'bg-[#15803D] dark:bg-[#34D399]',
  },
  moderate: {
    label: 'Moderate load',
    textClass: 'text-[#2563EB] dark:text-[#60A5FA]',
    barClass: 'bg-[#2563EB] dark:bg-[#60A5FA]',
  },
  heavy: {
    label: 'Heavy load',
    textClass: 'text-[#B45309] dark:text-[#FBBF24]',
    barClass: 'bg-[#B45309] dark:bg-[#FBBF24]',
  },
  crunch: {
    label: 'Crunch load',
    textClass: 'text-[#B91C1C] dark:text-[#F87171]',
    barClass: 'bg-[#B91C1C] dark:bg-[#F87171]',
  },
};

function formatHumanDate(dateLocal: string): string {
  const [y, m, d] = dateLocal.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const dow = WEEKDAY_FULL[dt.getUTCDay()] ?? '';
  const mon = MONTH_SHORT[(m || 1) - 1] ?? '';
  return `${dow}, ${mon} ${d}, ${y}`;
}

export const DayDetailSheet: React.FC<DayDetailSheetProps> = ({
  dateLocal,
  layers,
  crunchRanges,
  onClose,
  onOpenVoiceCapture,
}) => {
  const {
    isOnline,
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    gymDays,
    workoutLogs,
    messSchedule,
    calendarEvents,
    studyBlocks,
    personalReminders,
    setAttendanceStatus,
    saveTask,
    saveAcademicEvent,
    deleteAcademicEvent,
    completePersonalReminder,
    snoozePersonalReminder,
    showToast,
  } = useCadence();

  const [showHiddenLayers, setShowHiddenLayers] = useState(false);
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [newType, setNewType] = useState<AcademicEventType>('event');
  const [newTitle, setNewTitle] = useState('');
  const [newAllDay, setNewAllDay] = useState(true);
  const [newStartTime, setNewStartTime] = useState('10:00');
  const [newRoom, setNewRoom] = useState('');

  useEffect(() => {
    setShowQuickAdd(false);
    setNewTitle('');
    setNewRoom('');
    setShowHiddenLayers(false);
  }, [dateLocal]);

  useEffect(() => {
    if (!dateLocal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dateLocal, onClose]);

  const bundle = useMemo(() => {
    if (!dateLocal) return null;
    return buildDayBundle({
      dateLocal,
      courses,
      term: academicTerm,
      academicEvents,
      dayOrderOverrides,
      attendanceLogs,
      tasks,
      gymDays,
      workoutLogs,
      messSchedule,
      googleCalendarEvents: calendarEvents,
      layers,
      applyLayerFilter: !showHiddenLayers,
      crunchRanges,
      timeZone: profile.timeZone,
    });
  }, [
    dateLocal,
    courses,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    attendanceLogs,
    tasks,
    gymDays,
    workoutLogs,
    messSchedule,
    calendarEvents,
    layers,
    showHiddenLayers,
    crunchRanges,
    profile.timeZone,
  ]);

  if (!dateLocal || !bundle) return null;

  const hiddenLayerCount = Object.values(layers).filter((v) => !v).length;
  const intensityMeta = INTENSITY_LABEL[bundle.workload.band] ?? INTENSITY_LABEL.none;
  const allAcademicEventsForDay = [
    ...bundle.holidayEvents,
    ...bundle.examWeekEvents,
    ...bundle.examEvents,
    ...bundle.adminAndCollegeEvents,
  ];

  const handleQuickAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    const errors = validateAcademicEventFields({
      title: trimmed,
      startDate: dateLocal,
      endDate: dateLocal,
      allDay: newAllDay,
      startTimeLocal: newAllDay ? null : newStartTime,
      endTimeLocal: null,
      room: newRoom.trim() || null,
      notes: null,
    });
    if (errors.length > 0) {
      showToast(errors[0]);
      return;
    }

    const ev: AcademicEvent = {
      ownerId: profile.ownerId,
      id: buildDeterministicAcademicEventId({
        type: newType,
        startDate: dateLocal,
        endDate: dateLocal,
        title: trimmed,
      }),
      type: newType,
      title: trimmed.slice(0, 200),
      startDate: dateLocal,
      endDate: dateLocal,
      allDay: newAllDay,
      ...(newAllDay ? {} : { startTimeLocal: newStartTime }),
      ...(newRoom.trim()
        ? { room: newRoom.trim().slice(0, 100), mapsQuery: newRoom.trim().slice(0, 200) }
        : {}),
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    };
    await saveAcademicEvent(ev);
    setNewTitle('');
    setNewRoom('');
    setShowQuickAdd(false);
    showToast(`Added "${ev.title}" on ${dateLocal}.`);
  };

  const dayStudyBlocks =
    showHiddenLayers || layers.studyBlocks !== false
      ? studyBlocks
          .filter((b) => b.dateLocal === dateLocal)
          .sort((a, b) => a.startLocal.localeCompare(b.startLocal))
      : [];

  const dayReminders =
    showHiddenLayers || layers.reminders !== false
      ? listRemindersDueOnDate(personalReminders, dateLocal)
      : [];

  const hasAnyVisibleContent =
    allAcademicEventsForDay.length > 0 ||
    bundle.classes.length > 0 ||
    bundle.tasksDue.length > 0 ||
    dayStudyBlocks.length > 0 ||
    dayReminders.length > 0 ||
    bundle.gymDay !== null ||
    bundle.loggedWorkouts.length > 0 ||
    bundle.messMeals.length > 0 ||
    bundle.googleEvents.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-[2px] sm:p-4 no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="day-sheet-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-2xl max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden shadow-xl">
        {/* Drag handle on mobile */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-[#CBD5E1] dark:bg-[#334155]" />
        </div>

        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#E4E7EF] dark:border-[#262B38] flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2
              id="day-sheet-title"
              className="text-lg font-display font-bold text-[#111827] dark:text-[#F1F5F9] truncate"
            >
              {formatHumanDate(dateLocal)}
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B7280] dark:text-[#94A3B8]">
              <span className="font-mono tabular-nums">{dateLocal}</span>
              <span aria-hidden="true">·</span>
              <span className={`font-medium ${intensityMeta.textClass}`}>
                {intensityMeta.label} ({bundle.workload.totalIntensity}/100)
              </span>
              {!bundle.inTerm && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Outside term bounds</span>
                </>
              )}
              {!isOnline && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Offline cache</span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] shrink-0"
            aria-label="Close day details"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Workload bar + Crunch & Day-Order Notices */}
          <div className="space-y-2.5">
            <div className="h-1.5 w-full rounded-full bg-[#ECEFF5] dark:bg-[#262B38] overflow-hidden">
              <div
                className={`cadence-bar-fill h-full rounded-full transition-all ${intensityMeta.barClass}`}
                style={{ width: `${Math.max(bundle.workload.totalIntensity > 0 ? 8 : 0, bundle.workload.totalIntensity)}%` }}
              />
            </div>

            {bundle.crunchRange && (
              <div className="rounded-xl bg-[#FEE2E2]/70 dark:bg-[#450A0A]/50 border border-[#B91C1C]/30 px-3.5 py-2.5 text-xs text-[#B91C1C] dark:text-[#F87171] flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">Crunch window:</span>{' '}
                  <span className="font-mono tabular-nums">
                    {bundle.crunchRange.startDate} → {bundle.crunchRange.endDate}
                  </span>{' '}
                  · {bundle.crunchRange.totalGradedItems} graded items/exams clustered together.
                </div>
              </div>
            )}

            {bundle.dayOrderOverride && (
              <div className="rounded-xl bg-[#EFF6FF] dark:bg-[#1E293B] border border-[#2563EB]/30 px-3.5 py-2.5 text-xs text-[#1D4ED8] dark:text-[#93C5FD] flex items-start gap-2">
                <Repeat className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">Day-order swap active:</span>{' '}
                  {bundle.dayOrderOverride.label} (follows {WEEKDAY_FULL[bundle.dayOrderOverride.followsDayOfWeek]}&rsquo;s timetable).
                </div>
              </div>
            )}

            {hiddenLayerCount > 0 && (
              <div className="flex items-center justify-between text-xs text-[#6B7280] dark:text-[#94A3B8]">
                <span>
                  {showHiddenLayers
                    ? 'Showing all layers for this day.'
                    : `${hiddenLayerCount} calendar layer${hiddenLayerCount === 1 ? ' is' : 's are'} currently filtered off.`}
                </span>
                <button
                  type="button"
                  onClick={() => setShowHiddenLayers((v) => !v)}
                  className="min-h-[36px] px-2.5 rounded-lg text-[#2563EB] dark:text-[#60A5FA] hover:bg-[#EFF6FF] dark:hover:bg-[#1E293B] inline-flex items-center gap-1.5 font-medium"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>{showHiddenLayers ? 'Respect layer filters' : 'Show all layers'}</span>
                </button>
              </div>
            )}
          </div>

          {/* 1. Academic & College Events (Holidays, Exam Weeks, Exams, Deadlines, Fests) */}
          {allAcademicEventsForDay.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-[#6B7280] dark:text-[#94A3B8]">
                Academic Calendar ({allAcademicEventsForDay.length})
              </h3>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA]/60 dark:bg-[#0D0F14]/60">
                {allAcademicEventsForDay.map((ev) => (
                  <div key={ev.id} className="p-3.5 flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                        {ev.title}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#6B7280] dark:text-[#94A3B8]">
                        <span
                          className={
                            ev.type === 'exam' || ev.type === 'exam_week'
                              ? 'font-medium text-[#B91C1C] dark:text-[#F87171]'
                              : ev.type === 'holiday' || ev.type === 'break'
                              ? 'font-medium text-[#15803D] dark:text-[#34D399]'
                              : ev.type === 'admin_deadline'
                              ? 'font-medium text-[#B45309] dark:text-[#FBBF24]'
                              : 'font-medium text-[#2563EB] dark:text-[#60A5FA]'
                          }
                        >
                          {EVENT_TYPE_LABEL[ev.type]}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {ev.allDay
                            ? ev.startDate === ev.endDate
                              ? 'All day'
                              : `${ev.startDate} → ${ev.endDate}`
                            : `${formatTimeDisplay(ev.startTimeLocal ?? '09:00')}${
                                ev.endTimeLocal ? ` – ${formatTimeDisplay(ev.endTimeLocal)}` : ''
                              }`}
                        </span>
                        {(ev.mapsQuery || ev.room) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <a
                              data-testid="open-in-maps-link"
                              href={buildMapsUrl(ev.mapsQuery || ev.room || '', {
                                campusPrefix: profile.campusMapsPrefix,
                              })}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                            >
                              <MapPin className="w-3 h-3" />
                              <span>{ev.room || 'Open in Maps'}</span>
                            </a>
                          </>
                        )}
                        {ev.confidence === 'low' && !ev.confirmed && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#B45309] dark:text-[#FBBF24] font-medium">
                              Needs confirmation
                            </span>
                          </>
                        )}
                      </div>
                      {ev.notes && (
                        <p className="text-xs text-[#4B5563] dark:text-[#94A3B8]">{ev.notes}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {ev.confidence === 'low' && !ev.confirmed && (
                        <button
                          type="button"
                          onClick={() =>
                            void saveAcademicEvent({ ...ev, confidence: 'high', confirmed: true })
                          }
                          className="min-h-[36px] px-2.5 rounded-lg bg-[#15803D] text-white text-xs font-medium"
                        >
                          Confirm
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void deleteAcademicEvent(ev.id)}
                        className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#6B7280] hover:text-[#B91C1C] hover:bg-[#FEE2E2]/50 dark:hover:bg-[#450A0A]/40"
                        aria-label={`Delete ${ev.title}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 2. Classes (with inline Attendance controls) */}
          {bundle.classes.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#6B7280] dark:text-[#94A3B8]">
                  Classes ({bundle.classes.length})
                  {bundle.isHoliday ? ' · Paused for holiday' : ''}
                </h3>
              </div>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] rounded-xl border border-[#E4E7EF] dark:border-[#262B38]">
                {bundle.classes.map((occ) => (
                  <div
                    key={occ.attendanceLogId}
                    className={`p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      occ.isHoliday ? 'opacity-60' : ''
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: occ.course.color }}
                        />
                        <span className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] truncate">
                          {courseDisplayName(occ.course)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#6B7280] dark:text-[#94A3B8]">
                        <span className="font-mono tabular-nums">
                          {formatTimeDisplay(occ.block.startLocal)} – {formatTimeDisplay(occ.block.endLocal)}
                        </span>
                        {(occ.course.mapsQuery || occ.course.location) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <a
                              data-testid="open-in-maps-link"
                              href={buildMapsUrl(occ.course.mapsQuery || occ.course.location || '', {
                                campusPrefix: profile.campusMapsPrefix,
                              })}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                            >
                              <MapPin className="w-3 h-3" />
                              <span>{occ.course.location || 'Open in Maps'}</span>
                            </a>
                          </>
                        )}
                        {occ.isHoliday && occ.holidayLabel && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Off ({occ.holidayLabel})</span>
                          </>
                        )}
                      </div>
                    </div>

                    {!occ.isHoliday && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {(['attended', 'missed', 'cancelled'] as AttendanceStatus[]).map((st) => {
                          const active = occ.attendanceStatus === st;
                          const label = st === 'attended' ? 'Present' : st === 'missed' ? 'Missed' : 'Cancelled';
                          return (
                            <button
                              key={st}
                              type="button"
                              onClick={() =>
                                void setAttendanceStatus(
                                  occ.course.id,
                                  occ.block.blockId,
                                  dateLocal,
                                  active ? null : st
                                )
                              }
                              className={`min-h-[36px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                                active
                                  ? st === 'attended'
                                    ? 'bg-[#15803D] border-[#15803D] text-white'
                                    : st === 'missed'
                                    ? 'bg-[#B91C1C] border-[#B91C1C] text-white'
                                    : 'bg-[#4B5563] border-[#4B5563] text-white'
                                  : 'border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E]'
                              }`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 3. Deadlines & Homework (Tasks due on this day) */}
          {bundle.tasksDue.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-[#6B7280] dark:text-[#94A3B8]">
                Deadlines &amp; Homework ({bundle.tasksDue.length})
              </h3>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] rounded-xl border border-[#E4E7EF] dark:border-[#262B38]">
                {bundle.tasksDue.map((task) => {
                  const course = courses.find((c) => c.id === task.courseId);
                  return (
                    <div key={task.id} className="p-3.5 flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          const nextCompleted = !task.completed;
                          void saveTask({
                            ...task,
                            completed: nextCompleted,
                            updatedAtUtc: new Date().toISOString(),
                          });
                        }}
                        className="min-h-[36px] min-w-[36px] -m-1.5 inline-flex items-center justify-center text-[#2563EB] dark:text-[#60A5FA] shrink-0"
                        aria-label={task.completed ? `Mark ${task.title} incomplete` : `Complete ${task.title}`}
                      >
                        {task.completed ? (
                          <CheckCircle2 className="w-5 h-5 text-[#15803D] dark:text-[#34D399]" />
                        ) : (
                          <Circle className="w-5 h-5" />
                        )}
                      </button>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div
                          className={`text-sm font-medium ${
                            task.completed
                              ? 'line-through text-[#6B7280]'
                              : 'text-[#111827] dark:text-[#F1F5F9]'
                          }`}
                        >
                          {task.title}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#6B7280] dark:text-[#94A3B8]">
                          <span>{course ? courseDisplayName(course) : task.subjectLabel || 'General'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="capitalize">{task.source}</span>
                          {task.dueAtUtc && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {formatUtcForDisplay(task.dueAtUtc, profile.timeZone)}
                              </span>
                            </>
                          )}
                          {typeof task.weightPct === 'number' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{task.weightPct}% weight</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 4. Gym & Logged Workouts (check marks derived from workoutLogs, A1) */}
          {(bundle.gymDay || bundle.loggedWorkouts.length > 0) && (
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-[#6B7280] dark:text-[#94A3B8]">
                Gym &amp; Workouts
              </h3>
              <div className="rounded-xl border border-[#E4E7EF] dark:border-[#262B38] p-3.5 space-y-2.5">
                {bundle.gymDay && (
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
                      <Dumbbell className="w-4 h-4 text-[#059669] dark:text-[#34D399]" />
                      <span>{bundle.gymDay.focusTitle}</span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-[#6B7280] dark:text-[#94A3B8]">
                      {formatTimeDisplay(bundle.gymDay.startLocal)} – {formatTimeDisplay(bundle.gymDay.endLocal)}
                    </span>
                  </div>
                )}
                {bundle.loggedWorkouts.length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-[#E4E7EF] dark:border-[#262B38]">
                    {bundle.loggedWorkouts.map((log) => (
                      <div
                        key={log.id}
                        className="flex items-center justify-between text-xs text-[#15803D] dark:text-[#34D399]"
                      >
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <Check className="w-3.5 h-3.5" />
                          <span>
                            Logged session #{log.sessionIndex}: {log.focusTitle} ({log.exercises.length} exercises)
                          </span>
                        </span>
                        {log.durationMinutes && (
                          <span className="font-mono tabular-nums">{log.durationMinutes} min</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 5. Hostel Mess Meals (optional layer) */}
          {bundle.messMeals.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-[#6B7280] dark:text-[#94A3B8]">
                Hostel Mess Meals
              </h3>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] rounded-xl border border-[#E4E7EF] dark:border-[#262B38]">
                {bundle.messMeals.map((meal) => (
                  <div key={`${meal.type}_${meal.startLocal}`} className="p-3 space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#111827] dark:text-[#F1F5F9] inline-flex items-center gap-1.5">
                        <Utensils className="w-3.5 h-3.5 text-[#D97706]" />
                        <span>{meal.type}</span>
                      </span>
                      <span className="font-mono tabular-nums text-[#6B7280] dark:text-[#94A3B8]">
                        {formatTimeDisplay(meal.startLocal)} – {formatTimeDisplay(meal.endLocal)}
                        {meal.proteinGrams ? ` · ~${meal.proteinGrams}g protein` : ''}
                      </span>
                    </div>
                    <p className="text-xs text-[#4B5563] dark:text-[#94A3B8]">
                      {meal.items.join(', ')}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 6. Google Calendar Events (renders offline cache cleanly too) */}
          {bundle.googleEvents.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-[#6B7280] dark:text-[#94A3B8]">
                Google Calendar ({bundle.googleEvents.length})
              </h3>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] rounded-xl border border-[#E4E7EF] dark:border-[#262B38]">
                {bundle.googleEvents.map((ev) => (
                  <div key={ev.id} className="p-3.5 flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9] flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
                        <span className="truncate">{ev.summary}</span>
                      </div>
                      <div className="text-xs text-[#6B7280] dark:text-[#94A3B8] font-mono tabular-nums">
                        {ev.allDay
                          ? 'All day'
                          : `${formatUtcForDisplay(ev.startIso, profile.timeZone)}`}
                        {ev.location ? ` · ${ev.location}` : ''}
                      </div>
                    </div>
                    {ev.htmlLink && (
                      <a
                        href={ev.htmlLink}
                        target="_blank"
                        rel="noreferrer"
                        className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#2563EB] dark:text-[#60A5FA] hover:bg-[#EFF6FF] dark:hover:bg-[#1E293B]"
                        aria-label={`Open ${ev.summary} in Google Calendar`}
                      >
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 7. Planned Study Blocks (X1) */}
          {dayStudyBlocks.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-[#6B7280] dark:text-[#94A3B8]">
                Planned Study Blocks ({dayStudyBlocks.length})
              </h3>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] rounded-xl border border-[#E4E7EF] dark:border-[#262B38]">
                {dayStudyBlocks.map((blk) => (
                  <div key={blk.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#111827] dark:text-[#F1F5F9] truncate">
                        {blk.title}
                      </div>
                      <div className="font-mono text-[#6B7280] dark:text-[#94A3B8]">
                        {formatTimeDisplay(blk.startLocal)} – {formatTimeDisplay(blk.endLocal)} ({blk.durationMinutes}m)
                      </div>
                    </div>
                    <span className="font-mono text-[11px] uppercase text-[#2563EB] dark:text-[#60A5FA]">
                      {blk.status}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 8. Personal Reminders (X5) */}
          {dayReminders.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-[#6B7280] dark:text-[#94A3B8]">
                Personal Reminders ({dayReminders.length})
              </h3>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] rounded-xl border border-[#E4E7EF] dark:border-[#262B38]">
                {dayReminders.map((rem) => (
                  <div key={rem.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#111827] dark:text-[#F1F5F9] truncate">
                        {rem.title}
                      </div>
                      <div className="text-[#6B7280] dark:text-[#94A3B8]">
                        {rem.timeLocal ? formatTimeDisplay(rem.timeLocal) : 'Any time'} · In-app reminder
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void completePersonalReminder(rem.id, dateLocal)}
                        className="min-h-[34px] px-2.5 rounded-lg bg-[#15803D] text-white font-medium"
                      >
                        Done
                      </button>
                      <button
                        type="button"
                        onClick={() => void snoozePersonalReminder(rem.id, 1, dateLocal)}
                        className="min-h-[34px] px-2 rounded-lg border border-[#E4E7EF] dark:border-[#262B38]"
                      >
                        +1d
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {!hasAnyVisibleContent && (
            <div className="rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#334155] p-6 text-center text-xs text-[#6B7280] dark:text-[#94A3B8]">
              Nothing scheduled on this day for your active layers.
            </div>
          )}

          {/* Inline Quick-Add Academic Event Form */}
          {showQuickAdd && (
            <form
              onSubmit={(e) => void handleQuickAddSubmit(e)}
              className="rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#111827] dark:text-[#F1F5F9]">
                  Add Academic Event on {dateLocal}
                </span>
                <button
                  type="button"
                  onClick={() => setShowQuickAdd(false)}
                  className="text-xs text-[#6B7280] hover:underline"
                >
                  Cancel
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value as AcademicEventType)}
                  className="min-h-[44px] rounded-xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-sm"
                >
                  <option value="event">College Event</option>
                  <option value="exam">Exam / Assessment</option>
                  <option value="holiday">Holiday</option>
                  <option value="break">Break / Recess</option>
                  <option value="exam_week">Exam Week</option>
                  <option value="admin_deadline">Fee / Admin Deadline</option>
                </select>
                <input
                  type="text"
                  required
                  maxLength={200}
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Title (e.g. CS301 Viva)"
                  className="min-h-[44px] rounded-xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-sm"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-[#4B5563] dark:text-[#94A3B8]">
                  <input
                    type="checkbox"
                    checked={newAllDay}
                    onChange={(e) => setNewAllDay(e.target.checked)}
                    className="h-4 w-4 rounded accent-[#2563EB]"
                  />
                  <span>All-day event</span>
                </label>
                {!newAllDay && (
                  <input
                    type="time"
                    value={newStartTime}
                    onChange={(e) => setNewStartTime(e.target.value)}
                    className="min-h-[40px] rounded-xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-sm font-mono"
                  />
                )}
                <input
                  type="text"
                  maxLength={100}
                  value={newRoom}
                  onChange={(e) => setNewRoom(e.target.value)}
                  placeholder="Room (optional)"
                  className="flex-1 min-w-[140px] min-h-[40px] rounded-xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-sm"
                />
              </div>
              <button
                type="submit"
                className="min-h-[44px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium"
              >
                Save to Semester Calendar
              </button>
            </form>
          )}
        </div>

        {/* Sticky Bottom Action Bar */}
        <div className="px-5 py-3 border-t border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] pb-safe flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowQuickAdd((v) => !v)}
              className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#161922] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] inline-flex items-center gap-1.5 hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
            >
              <Plus className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
              <span>Add Event</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenVoiceCapture(null);
              }}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Mic className="w-4 h-4" />
              <span>Voice Task</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl text-xs font-medium text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
