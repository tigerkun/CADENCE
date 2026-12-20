import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileUp,
  Printer,
  Repeat,
  WifiOff,
} from 'lucide-react';
import { isGoogleCalendarWritesEnabled } from '../lib/featureFlags';
import { buildSemesterSyncPreview } from '../services/cadenceCalendarSync';
import {
  buildMonthGridDays,
  getMonthLabel,
  indexAcademicEventsByDateLocal,
  indexGoogleEventsByDateLocal,
  indexTasksByDateLocal,
  listTermMonths,
  parseYearMonth,
  shiftYearMonth,
} from '../lib/calendarViewHelpers';
import { getLocalDateParts } from '../lib/dates';
import {
  buildDayWorkloadMap,
  deriveLoggedWorkoutDates,
  detectMergedCrunchRanges,
  expandClassesForVisibleRange,
} from '../lib/semesterCalendar';
import { getMessMealsForDate } from '../lib/timeline';
import { useCadence } from '../services/store';
import {
  DEFAULT_CALENDAR_LAYER_PREFS,
  type CalendarLayerPrefs,
} from '../types/cadence';
import { DayDetailSheet } from './DayDetailSheet';

interface SemesterCalendarViewProps {
  mode: 'month' | 'semester';
  onSwitchMode: (mode: 'month' | 'semester') => void;
  onOpenImportModal: () => void;
  onOpenVoiceCapture: (courseId?: string | null) => void;
  weekStartsOn?: 0 | 1;
}

const WEEKDAY_SUN_FIRST = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_MON_FIRST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const LAYER_CONTROLS: Array<{ key: keyof CalendarLayerPrefs; label: string }> = [
  { key: 'classes', label: 'Classes' },
  { key: 'deadlines', label: 'Deadlines' },
  { key: 'homework', label: 'Homework' },
  { key: 'exams', label: 'Exams' },
  { key: 'studyBlocks', label: 'Study Blocks' },
  { key: 'reminders', label: 'Reminders' },
  { key: 'gym', label: 'Gym' },
  { key: 'meals', label: 'Meals' },
  { key: 'holidays', label: 'Holidays' },
  { key: 'dues', label: 'College & Fees' },
  { key: 'googleEvents', label: 'Google Cal' },
];

function intensityCellTint(band: string): string {
  switch (band) {
    case 'light':
      return 'bg-[#DCFCE7]/45 dark:bg-[#052E16]/35';
    case 'moderate':
      return 'bg-[#DBEAFE]/55 dark:bg-[#1E3A8A]/30';
    case 'heavy':
      return 'bg-[#FEF3C7]/65 dark:bg-[#451A03]/45';
    case 'crunch':
      return 'bg-[#FEE2E2]/70 dark:bg-[#450A0A]/50';
    default:
      return '';
  }
}

function intensityBarColor(band: string): string {
  switch (band) {
    case 'light':
      return 'bg-[#15803D] dark:bg-[#34D399]';
    case 'moderate':
      return 'bg-[#2563EB] dark:bg-[#60A5FA]';
    case 'heavy':
      return 'bg-[#B45309] dark:bg-[#FBBF24]';
    case 'crunch':
      return 'bg-[#B91C1C] dark:bg-[#F87171]';
    default:
      return 'bg-transparent';
  }
}

export const SemesterCalendarView: React.FC<SemesterCalendarViewProps> = ({
  mode,
  onSwitchMode,
  onOpenImportModal,
  onOpenVoiceCapture,
  weekStartsOn = 0,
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
    updateProfile,
    showToast,
  } = useCadence();

  const todayLocal = useMemo(
    () => getLocalDateParts(new Date(), profile.timeZone).dateLocal,
    [profile.timeZone]
  );

  const initialYm = useMemo(() => {
    const todayYm = parseYearMonth(todayLocal);
    if (
      todayLocal >= academicTerm.semesterStartDate &&
      todayLocal <= academicTerm.semesterEndDate
    ) {
      return todayYm;
    }
    return parseYearMonth(academicTerm.semesterStartDate);
  }, [todayLocal, academicTerm.semesterStartDate, academicTerm.semesterEndDate]);

  const [viewYear, setViewYear] = useState<number>(initialYm.year);
  const [viewMonth, setViewMonth] = useState<number>(initialYm.month);
  const [selectedDateLocal, setSelectedDateLocal] = useState<string | null>(null);

  const layers: CalendarLayerPrefs = useMemo(
    () => ({
      ...DEFAULT_CALENDAR_LAYER_PREFS,
      ...(profile.calendarLayers ?? {}),
    }),
    [profile.calendarLayers]
  );

  const toggleLayer = (key: keyof CalendarLayerPrefs) => {
    const next: CalendarLayerPrefs = { ...layers, [key]: !layers[key] };
    void updateProfile({ calendarLayers: next });
  };

  const weekdayHeaders = weekStartsOn === 1 ? WEEKDAY_MON_FIRST : WEEKDAY_SUN_FIRST;

  const workoutsByDate = useMemo(
    () => deriveLoggedWorkoutDates(workoutLogs),
    [workoutLogs]
  );

  const overrideByDate = useMemo(() => {
    const m = new Map<string, (typeof dayOrderOverrides)[number]>();
    for (const ov of dayOrderOverrides) m.set(ov.dateLocal, ov);
    return m;
  }, [dayOrderOverrides]);

  const gymDaysWithExercises = useMemo(
    () => new Set(gymDays.filter((g) => g.exercises.length > 0).map((g) => g.dayOfWeek)),
    [gymDays]
  );

  // Month grid cells & lazy class expansion strictly for visible month range
  const monthCells = useMemo(
    () => buildMonthGridDays(viewYear, viewMonth, weekStartsOn),
    [viewYear, viewMonth, weekStartsOn]
  );

  const monthRangeStart = monthCells[0]?.dateLocal ?? academicTerm.semesterStartDate;
  const monthRangeEnd =
    monthCells[monthCells.length - 1]?.dateLocal ?? academicTerm.semesterEndDate;

  const monthExpandedClasses = useMemo(
    () =>
      expandClassesForVisibleRange({
        courses,
        term: academicTerm,
        academicEvents,
        dayOrderOverrides,
        attendanceLogs,
        rangeStart: monthRangeStart,
        rangeEnd: monthRangeEnd,
      }),
    [
      courses,
      academicTerm,
      academicEvents,
      dayOrderOverrides,
      attendanceLogs,
      monthRangeStart,
      monthRangeEnd,
    ]
  );

  const monthCrunchRanges = useMemo(
    () =>
      detectMergedCrunchRanges({
        rangeStart: monthRangeStart,
        rangeEnd: monthRangeEnd,
        tasks,
        academicEvents,
        timeZone: profile.timeZone,
      }),
    [monthRangeStart, monthRangeEnd, tasks, academicEvents, profile.timeZone]
  );

  const termMonths = useMemo(
    () => listTermMonths(academicTerm.semesterStartDate, academicTerm.semesterEndDate),
    [academicTerm.semesterStartDate, academicTerm.semesterEndDate]
  );

  const semesterCrunchRanges = useMemo(
    () =>
      mode === 'semester'
        ? detectMergedCrunchRanges({
            rangeStart: academicTerm.semesterStartDate,
            rangeEnd: academicTerm.semesterEndDate,
            tasks,
            academicEvents,
            timeZone: profile.timeZone,
          })
        : [],
    [academicTerm.semesterStartDate, academicTerm.semesterEndDate, academicEvents, mode, profile.timeZone, tasks]
  );

  const semesterSummary = useMemo(() => {
    const startMs = Date.parse(`${academicTerm.semesterStartDate}T00:00:00Z`);
    const endMs = Date.parse(`${academicTerm.semesterEndDate}T00:00:00Z`);
    const totalDays =
      !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs
        ? Math.round((endMs - startMs) / 86400000) + 1
        : 0;
    const totalWeeks = Math.max(1, Math.round(totalDays / 7));
    const holidays = academicEvents.filter(
      (e) => e.type === 'holiday' || e.type === 'break'
    ).length;
    const exams = academicEvents.filter((e) => e.type === 'exam').length;
    const activeDeadlines = tasks.filter((t) => !t.completed && !t.archived && Boolean(t.dueAtUtc)).length;
    return {
      totalWeeks,
      holidays,
      exams,
      activeDeadlines,
      crunchWindows: semesterCrunchRanges.length,
    };
  }, [academicTerm, academicEvents, tasks, semesterCrunchRanges.length]);

  const activeCrunchRanges = mode === 'semester' ? semesterCrunchRanges : monthCrunchRanges;

  // Pre-index tasks, academic events, and Google events once in O(N + D) so Month & Semester cells do O(1) lookups.
  const tasksByDateLocal = useMemo(
    () => indexTasksByDateLocal(tasks, profile.timeZone),
    [profile.timeZone, tasks]
  );

  const visibleBounds = useMemo(() => {
    const firstMonthCell = monthCells[0]?.dateLocal ?? todayLocal;
    const lastMonthCell = monthCells[monthCells.length - 1]?.dateLocal ?? todayLocal;
    const firstTerm = termMonths[0]?.firstDate ?? firstMonthCell;
    const lastTerm = termMonths[termMonths.length - 1]?.lastDate ?? lastMonthCell;
    return {
      minDate: firstMonthCell < firstTerm ? firstMonthCell : firstTerm,
      maxDate: lastMonthCell > lastTerm ? lastMonthCell : lastTerm,
    };
  }, [monthCells, termMonths, todayLocal]);

  const academicEventsByDateLocal = useMemo(
    () =>
      indexAcademicEventsByDateLocal(
        academicEvents,
        visibleBounds.minDate,
        visibleBounds.maxDate
      ),
    [academicEvents, visibleBounds.maxDate, visibleBounds.minDate]
  );

  const googleEventsByDateLocal = useMemo(
    () =>
      indexGoogleEventsByDateLocal(
        calendarEvents,
        visibleBounds.minDate,
        visibleBounds.maxDate,
        profile.timeZone
      ),
    [calendarEvents, profile.timeZone, visibleBounds.maxDate, visibleBounds.minDate]
  );

  // Memoize per-day workload in O(T + E + D) across visible cells so Month/Semester stay < 16ms per frame
  const monthWorkloadByDate = useMemo(
    () =>
      buildDayWorkloadMap({
        dates: monthCells.map((c) => c.dateLocal),
        tasks,
        academicEvents,
        timeZone: profile.timeZone,
        preIndexedTasksByDate: tasksByDateLocal,
        preIndexedEventsByDate: academicEventsByDateLocal,
      }),
    [academicEvents, academicEventsByDateLocal, monthCells, profile.timeZone, tasks, tasksByDateLocal]
  );

  const semesterMonthsWithCells = useMemo(() => {
    if (mode !== 'semester') return [];
    const monthEntries = termMonths.map((tm) => ({
      tm,
      cells: buildMonthGridDays(tm.year, tm.month, weekStartsOn),
    }));
    const allInMonthDates: string[] = [];
    for (const entry of monthEntries) {
      for (const cell of entry.cells) {
        if (cell.inCurrentMonth) allInMonthDates.push(cell.dateLocal);
      }
    }
    const workloadByDate = buildDayWorkloadMap({
      dates: allInMonthDates,
      tasks,
      academicEvents,
      timeZone: profile.timeZone,
      preIndexedTasksByDate: tasksByDateLocal,
      preIndexedEventsByDate: academicEventsByDateLocal,
    });
    return monthEntries.map((entry) => ({
      tm: entry.tm,
      cells: entry.cells,
      workloadByDate,
    }));
  }, [
    academicEvents,
    academicEventsByDateLocal,
    mode,
    profile.timeZone,
    tasks,
    tasksByDateLocal,
    termMonths,
    weekStartsOn,
  ]);

  const googleWritesOn = isGoogleCalendarWritesEnabled();

  const handleExportSemesterIcs = async () => {
    try {
      const [{ buildSemesterIcsExport }, syncPreview] = await Promise.all([
        import('../lib/ics'),
        Promise.resolve(
          buildSemesterSyncPreview({
            academicEvents,
            dayOrderOverrides,
            tasks,
            courses,
            term: academicTerm,
            gymDays,
            timeZone: profile.timeZone,
            includeClasses: false,
          })
        ),
      ]);
      const icsText = buildSemesterIcsExport({
        academicEvents,
        tasks,
        courses,
        dayOrderOverrides,
        gymDays,
        semesterStartDate: academicTerm.semesterStartDate,
        semesterEndDate: academicTerm.semesterEndDate,
        timeZone: profile.timeZone,
        includeClasses: false,
      });
      const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cadence-semester-${academicTerm.semesterStartDate}.ics`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported ${syncPreview.preview.totalItems} semester items to .ics.`);
    } catch {
      showToast('Could not generate .ics calendar file.');
    }
  };

  const handleShiftMonth = (delta: number) => {
    const next = shiftYearMonth(viewYear, viewMonth, delta);
    setViewYear(next.year);
    setViewMonth(next.month);
  };

  const handleJumpToday = () => {
    const ym = parseYearMonth(todayLocal);
    setViewYear(ym.year);
    setViewMonth(ym.month);
  };

  return (
    <div className="space-y-4">
      {/* Print-only title header */}
      <div className="hidden print-only pb-2 border-b border-[#111827] mb-3">
        <div className="text-lg font-display font-bold">
          Cadence {mode === 'semester' ? 'Semester Wall Calendar' : `Calendar — ${getMonthLabel(viewYear, viewMonth)}`}
        </div>
        <div className="text-xs font-mono">
          Term: {academicTerm.semesterStartDate} → {academicTerm.semesterEndDate} · Timezone: {profile.timeZone}
        </div>
      </div>

      {/* Top Toolbar: Layer Controls + Actions */}
      <section className="no-print rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {mode === 'month' ? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] p-0.5">
                <button
                  type="button"
                  onClick={() => handleShiftMonth(-1)}
                  className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[#4B5563] dark:text-[#94A3B8] hover:bg-white dark:hover:bg-[#161922]"
                  aria-label="Previous month"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleJumpToday}
                  className="min-h-[44px] px-3 rounded-lg text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-white dark:hover:bg-[#161922] whitespace-nowrap"
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => handleShiftMonth(1)}
                  className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[#4B5563] dark:text-[#94A3B8] hover:bg-white dark:hover:bg-[#161922]"
                  aria-label="Next month"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              <h2 className="text-base sm:text-lg font-display font-bold text-[#111827] dark:text-[#F1F5F9] px-1">
                {getMonthLabel(viewYear, viewMonth)}
              </h2>
            </div>
          ) : (
            <div className="space-y-0.5">
              <h2 className="text-base sm:text-lg font-display font-bold text-[#111827] dark:text-[#F1F5F9]">
                Semester Overview
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B7280] dark:text-[#94A3B8]">
                <span className="font-mono tabular-nums">
                  {academicTerm.semesterStartDate} → {academicTerm.semesterEndDate}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{semesterSummary.totalWeeks} weeks</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{semesterSummary.holidays} holidays/breaks</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{semesterSummary.exams} exams</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{semesterSummary.activeDeadlines} deadlines</span>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenImportModal}
              className="min-h-[44px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <FileUp className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
              <span>Import Calendar</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportSemesterIcs()}
              className="min-h-[44px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1.5 whitespace-nowrap"
              title={`Export semester items (.ics) · Google writes ${googleWritesOn ? 'ON' : 'OFF'}`}
            >
              <Download className="w-3.5 h-3.5 text-[#15803D] dark:text-[#34D399]" />
              <span>Export .ics</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[44px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print</span>
            </button>
          </div>
        </div>

        {/* Interactive Layer Filter Buttons (persisted to profile.calendarLayers) */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#E4E7EF] dark:border-[#262B38]">
          <span className="text-xs text-[#6B7280] dark:text-[#94A3B8] mr-1">Layers:</span>
          {LAYER_CONTROLS.map(({ key, label }) => {
            const active = layers[key];
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => toggleLayer(key)}
                className={`min-h-[44px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#111827] dark:bg-[#F1F5F9] text-white dark:text-[#111827]'
                    : 'bg-[#F6F7FA] dark:bg-[#0D0F14] text-[#6B7280] dark:text-[#94A3B8] border border-[#E4E7EF] dark:border-[#262B38] hover:text-[#111827] dark:hover:text-[#F1F5F9]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Quiet Intensity Legend + Offline Cache Note */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium text-[#4B5563] dark:text-[#CBD5E1]">Workload intensity:</span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-1.5 rounded-sm bg-[#15803D] dark:bg-[#34D399]" />
              Light
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-1.5 rounded-sm bg-[#2563EB] dark:bg-[#60A5FA]" />
              Moderate
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-1.5 rounded-sm bg-[#B45309] dark:bg-[#FBBF24]" />
              Heavy
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-1.5 rounded-sm bg-[#B91C1C] dark:bg-[#F87171]" />
              Crunch
            </span>
          </div>
          {!isOnline && (
            <span className="inline-flex items-center gap-1 text-[#B45309] dark:text-[#FBBF24]">
              <WifiOff className="w-3.5 h-3.5" />
              <span>Offline — showing cached semester &amp; calendar data</span>
            </span>
          )}
        </div>
      </section>

      {/* Crunch-Week Merged Banner Strip (A7) */}
      {activeCrunchRanges.length > 0 && (
        <section className="rounded-2xl bg-[#FEE2E2]/55 dark:bg-[#450A0A]/40 border border-[#B91C1C]/30 px-4 py-3 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#B91C1C] dark:text-[#F87171]">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {activeCrunchRanges.length} Crunch Window{activeCrunchRanges.length === 1 ? '' : 's'} Detected (3+ graded items/exams within 3 days)
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {activeCrunchRanges.map((rng) => (
              <button
                key={`${rng.startDate}_${rng.endDate}`}
                type="button"
                onClick={() => setSelectedDateLocal(rng.startDate)}
                className="min-h-[44px] px-3 rounded-lg bg-white/85 dark:bg-[#161922] border border-[#B91C1C]/30 text-xs text-[#111827] dark:text-[#F1F5F9] hover:border-[#B91C1C] transition-colors inline-flex items-center gap-2"
              >
                <span className="font-mono tabular-nums font-semibold">
                  {rng.startDate === rng.endDate ? rng.startDate : `${rng.startDate} → ${rng.endDate}`}
                </span>
                <span className="text-[#B91C1C] dark:text-[#F87171] font-mono tabular-nums">
                  {rng.totalGradedItems} graded
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* MONTH VIEW */}
      {mode === 'month' && (
        <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden">
          <div className="grid grid-cols-7 border-b border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14]">
            {weekdayHeaders.map((wd) => (
              <div
                key={wd}
                className="py-2.5 text-center text-xs font-semibold text-[#6B7280] dark:text-[#94A3B8]"
              >
                {wd}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 divide-x divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
            {monthCells.map((cell) => {
              const isToday = cell.dateLocal === todayLocal;
              const inTerm =
                cell.dateLocal >= academicTerm.semesterStartDate &&
                cell.dateLocal <= academicTerm.semesterEndDate;
              const dayAcademic = academicEventsByDateLocal.get(cell.dateLocal) ?? [];
              const holidays = layers.holidays
                ? dayAcademic.filter((e) => e.type === 'holiday' || e.type === 'break')
                : [];
              const exams = layers.exams
                ? dayAcademic.filter((e) => e.type === 'exam' || e.type === 'exam_week')
                : [];
              const college = layers.dues
                ? dayAcademic.filter((e) => e.type === 'admin_deadline' || e.type === 'event')
                : [];
              const override = overrideByDate.get(cell.dateLocal);
              const dayClasses = layers.classes ? monthExpandedClasses.get(cell.dateLocal) ?? [] : [];
              const dayTasks = (tasksByDateLocal.get(cell.dateLocal) ?? []).filter(
                (t) =>
                  !t.completed &&
                  (t.source === 'voice'
                    ? layers.homework || layers.deadlines
                    : layers.deadlines)
              );
              const loggedSessions = layers.gym ? workoutsByDate.get(cell.dateLocal) ?? [] : [];
              const hasScheduledGym =
                layers.gym && inTerm && gymDaysWithExercises.has(cell.dayOfWeek);
              const messMeals = layers.meals
                ? getMessMealsForDate(messSchedule, cell.dateLocal).meals
                : [];
              const googleEvs = layers.googleEvents
                ? googleEventsByDateLocal.get(cell.dateLocal) ?? []
                : [];
              const workload = monthWorkloadByDate.get(cell.dateLocal) ?? {
                dateLocal: cell.dateLocal,
                totalIntensity: 0,
                band: 'none',
                gradedItemCount: 0,
                examCount: 0,
                taskCount: 0,
              };

              // Collect compact preview lines for desktop/tablet cells
              const lines: Array<{ id: string; text: string; tone: string }> = [];
              for (const h of holidays) {
                lines.push({
                  id: h.id,
                  text: h.title,
                  tone: 'text-[#15803D] dark:text-[#34D399] font-medium',
                });
              }
              for (const ex of exams) {
                lines.push({
                  id: ex.id,
                  text: ex.title,
                  tone: 'text-[#B91C1C] dark:text-[#F87171] font-semibold',
                });
              }
              for (const t of dayTasks) {
                lines.push({
                  id: t.id,
                  text: `Due: ${t.title}`,
                  tone: 'text-[#B45309] dark:text-[#FBBF24]',
                });
              }
              for (const c of college) {
                lines.push({
                  id: c.id,
                  text: c.title,
                  tone: 'text-[#2563EB] dark:text-[#60A5FA]',
                });
              }
              for (const g of googleEvs) {
                lines.push({
                  id: g.id,
                  text: g.summary,
                  tone: 'text-[#4B5563] dark:text-[#94A3B8]',
                });
              }
              if (dayClasses.length > 0 && holidays.length === 0) {
                lines.push({
                  id: `cls_${cell.dateLocal}`,
                  text: `${dayClasses.length} class${dayClasses.length === 1 ? '' : 'es'}`,
                  tone: 'text-[#6B7280] dark:text-[#94A3B8]',
                });
              }
              if (messMeals.length > 0) {
                lines.push({
                  id: `mess_${cell.dateLocal}`,
                  text: `${messMeals.length} mess meals`,
                  tone: 'text-[#6B7280] dark:text-[#94A3B8]',
                });
              }

              const visibleLines = lines.slice(0, 3);
              const overflowCount = Math.max(0, lines.length - visibleLines.length);

              return (
                <button
                  key={cell.dateLocal}
                  type="button"
                  onClick={() => setSelectedDateLocal(cell.dateLocal)}
                  className={`min-h-[76px] sm:min-h-[112px] p-1.5 sm:p-2 text-left flex flex-col justify-between transition-colors hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E] focus-visible:outline-2 focus-visible:outline-[var(--cadence-accent-text)] ${
                    !cell.inCurrentMonth
                      ? 'bg-[#F6F7FA]/55 dark:bg-[#0D0F14]/55 text-[#9CA3AF] dark:text-[#475569]'
                      : holidays.length > 0
                      ? 'bg-[#DCFCE7]/30 dark:bg-[#052E16]/20'
                      : ''
                  }`}
                >
                  <span className="sr-only">
                    {`${cell.dateLocal}${workload.band !== 'none' ? `, ${workload.band} workload` : ''}${
                      exams.length > 0 ? `, ${exams.length} exam` : ''
                    }${dayTasks.length > 0 ? `, ${dayTasks.length} due` : ''}`}{' '}
                  </span>
                  <div className="w-full space-y-1">
                    {/* Top Date Row */}
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className={`font-mono tabular-nums text-xs sm:text-sm font-semibold leading-none ${
                          isToday
                            ? 'inline-flex items-center justify-center w-6 h-6 rounded-full cadence-accent-bg text-[var(--cadence-accent-fg)]'
                            : !inTerm
                            ? 'text-[#6B7280] dark:text-[#94A3B8]'
                            : 'text-[#111827] dark:text-[#F1F5F9]'
                        }`}
                      >
                        {cell.day}
                      </span>

                      <div className="flex items-center gap-1">
                        {override && (
                          <span
                            title={override.label}
                            className="text-[10px] font-mono font-semibold text-[var(--cadence-accent-text)] inline-flex items-center gap-0.5"
                          >
                            <Repeat className="w-2.5 h-2.5" />
                            <span className="hidden sm:inline">{DAY_ABBR[override.followsDayOfWeek]}</span>
                          </span>
                        )}
                        {loggedSessions.length > 0 ? (
                          <span
                            title={`Logged ${loggedSessions.length} workout session(s)`}
                            className="text-[#15803D] dark:text-[#34D399]"
                          >
                            <Check className="w-3 h-3" />
                          </span>
                        ) : hasScheduledGym ? (
                          <span
                            title="Scheduled gym day"
                            className="hidden sm:inline text-[10px] text-[#6B7280] dark:text-[#94A3B8]"
                          >
                            Gym
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* Desktop/tablet: workload dot + total count, detail on tap */}
                    <div className="hidden sm:block flex items-center justify-end gap-1 pt-0.5">
                      {workload.band !== 'none' && (
                        <span
                          className={`w-2 h-2 rounded-full ${intensityBarColor(workload.band)}`}
                          title={`${workload.totalIntensity} item${workload.totalIntensity === 1 ? '' : 's'} today`}
                        />
                      )}
                      {workload.totalIntensity > 0 && (
                        <span className="text-[10px] font-mono tabular-nums text-[var(--cadence-ink-soft)]">
                          {workload.totalIntensity}
                        </span>
                      )}
                    </div>

                    {/* Mobile compact text counts (zero-pill, high contrast) */}
                    <div className="sm:hidden flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[10px] font-mono tabular-nums">
                      {holidays.length > 0 && (
                        <span className="text-[#15803D] dark:text-[#34D399] font-semibold">Off</span>
                      )}
                      {exams.length > 0 && (
                        <span className="text-[#B91C1C] dark:text-[#F87171] font-semibold">
                          E{exams.length}
                        </span>
                      )}
                      {dayTasks.length > 0 && (
                        <span className="text-[#B45309] dark:text-[#FBBF24] font-semibold">
                          D{dayTasks.length}
                        </span>
                      )}
                      {dayClasses.length > 0 && holidays.length === 0 && (
                        <span className="text-[#6B7280] dark:text-[#94A3B8]">
                          {dayClasses.length}c
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Bottom Workload Intensity Bar */}
                  <div className="w-full h-1 rounded-full overflow-hidden mt-1.5 bg-transparent">
                    {workload.band !== 'none' && (
                      <div
                        className={`cadence-bar-fill h-full rounded-full ${intensityBarColor(workload.band)}`}
                        style={{ width: `${Math.max(20, workload.totalIntensity)}%` }}
                      />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* SEMESTER OVERVIEW (Wall Calendar across all term months) */}
      {mode === 'semester' && (
        <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 print-semester-grid">
          {semesterMonthsWithCells.map(({ tm, cells, workloadByDate }) => {
            const monthEvents = academicEvents.filter(
              (ev) => ev.startDate <= tm.lastDate && ev.endDate >= tm.firstDate
            );
            const monthExamCount = monthEvents.filter((e) => e.type === 'exam').length;
            const monthHolidayCount = monthEvents.filter(
              (e) => e.type === 'holiday' || e.type === 'break'
            ).length;

            return (
              <div
                key={`${tm.year}-${tm.month}`}
                style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 280px' }}
                className="print-break-avoid rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setViewYear(tm.year);
                      setViewMonth(tm.month);
                      onSwitchMode('month');
                    }}
                    className="text-sm font-display font-bold text-[#111827] dark:text-[#F1F5F9] hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors text-left"
                  >
                    {tm.label}
                  </button>
                  <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-[#6B7280] dark:text-[#94A3B8]">
                    {monthExamCount > 0 && (
                      <span className="text-[#B91C1C] dark:text-[#F87171]">
                        {monthExamCount} exam{monthExamCount === 1 ? '' : 's'}
                      </span>
                    )}
                    {monthExamCount > 0 && monthHolidayCount > 0 && <span aria-hidden="true">·</span>}
                    {monthHolidayCount > 0 && (
                      <span className="text-[#15803D] dark:text-[#34D399]">
                        {monthHolidayCount} off
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-[#6B7280] dark:text-[#94A3B8]">
                  {weekdayHeaders.map((w) => (
                    <div key={w}>{w.slice(0, 2)}</div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1">
                  {cells.map((cell) => {
                    if (!cell.inCurrentMonth) {
                      return <div key={cell.dateLocal} className="h-9" aria-hidden="true" />;
                    }
                    const isToday = cell.dateLocal === todayLocal;
                    const inTerm =
                      cell.dateLocal >= academicTerm.semesterStartDate &&
                      cell.dateLocal <= academicTerm.semesterEndDate;
                    const dayEvs = academicEventsByDateLocal.get(cell.dateLocal) ?? [];
                    const isHoliday =
                      layers.holidays &&
                      dayEvs.some((e) => e.type === 'holiday' || e.type === 'break');
                    const hasExam =
                      layers.exams &&
                      dayEvs.some((e) => e.type === 'exam' || e.type === 'exam_week');
                    const hasOverride = overrideByDate.has(cell.dateLocal);
                    const workload = workloadByDate.get(cell.dateLocal) ?? {
                      dateLocal: cell.dateLocal,
                      totalIntensity: 0,
                      band: 'none',
                      gradedItemCount: 0,
                      examCount: 0,
                      taskCount: 0,
                    };
                    const loggedGym =
                      layers.gym && (workoutsByDate.get(cell.dateLocal)?.length ?? 0) > 0;

                    return (
                      <button
                        key={cell.dateLocal}
                        type="button"
                        onClick={() => setSelectedDateLocal(cell.dateLocal)}
                        title={`${cell.dateLocal}${
                          workload.band !== 'none' ? ` · ${workload.band} (${workload.totalIntensity})` : ''
                        }${isHoliday ? ' · Holiday' : ''}${hasExam ? ' · Exam' : ''}`}
                        className={`h-9 rounded-lg flex flex-col items-center justify-center relative transition-colors hover:ring-1 hover:ring-[#2563EB] ${
                          isToday
                            ? 'ring-2 ring-[#2563EB] font-bold'
                            : ''
                        } ${
                          !inTerm
                            ? 'bg-[#F6F7FA]/40 dark:bg-[#0D0F14]/40'
                            : workload.band !== 'none'
                            ? intensityCellTint(workload.band)
                            : isHoliday
                            ? 'bg-[#DCFCE7]/50 dark:bg-[#052E16]/35'
                            : 'bg-[#F6F7FA]/60 dark:bg-[#0D0F14]/60'
                        }`}
                      >
                        <span className={`font-mono tabular-nums text-[11px] leading-none ${
                          !inTerm
                            ? 'text-[#6B7280] dark:text-[#94A3B8]'
                            : 'text-[#111827] dark:text-[#F1F5F9]'
                        }`}>
                          {cell.day}
                        </span>
                        <span className="text-[9px] leading-none mt-0.5 font-mono">
                          {hasExam ? (
                            <span className="text-[#B91C1C] dark:text-[#F87171] font-bold">E</span>
                          ) : isHoliday ? (
                            <span className="text-[#15803D] dark:text-[#34D399]">H</span>
                          ) : hasOverride ? (
                            <span className="text-[#2563EB] dark:text-[#60A5FA]">↻</span>
                          ) : loggedGym ? (
                            <span className="text-[#15803D] dark:text-[#34D399]">✓</span>
                          ) : (
                            <span className="opacity-0">·</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Tap-any-day Day Sheet */}
      <DayDetailSheet
        dateLocal={selectedDateLocal}
        layers={layers}
        crunchRanges={activeCrunchRanges}
        onClose={() => setSelectedDateLocal(null)}
        onOpenVoiceCapture={onOpenVoiceCapture}
      />
    </div>
  );
};
