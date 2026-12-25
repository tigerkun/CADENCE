import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Check,
  FileUp,
  Loader2,
  Mail,
  MapPin,
  Mic,
  Plus,
  Repeat,
  Trash2,
  X,
} from 'lucide-react';
import { buildDeterministicAcademicEventId } from '../lib/academicImport';
import { computeCourseAttendance, computeOverallAttendance } from '../lib/attendance';
import { courseDisplayName, courseDisplayNameWithCode } from '../lib/courseLabels';
import {
  buildMapsUrl,
  formatTimeDisplay,
  formatUtcForDisplay,
  getLocalDateParts,
  isValidCalendarDate,
  localWallClockToUtcIso,
  timeLocalToMinutes,
  validateAcademicEventFields,
} from '../lib/dates';
import { getFeatureFlags, subscribeFeatureFlags } from '../lib/featureFlags';
import { formatTimeWithPref } from '../lib/uiPrefs';
import { prepareFileForAiUpload } from '../lib/imageCompress';
import { useCadence } from '../services/store';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicEventType,
  type Course,
  type DayOrderOverride,
  type ScheduleBlock,
} from '../types/cadence';

const AcademicCalendarImportModal = lazy(() =>
  import('./AcademicCalendarImportModal').then((m) => ({ default: m.AcademicCalendarImportModal }))
);
const SemesterCalendarView = lazy(() =>
  import('./SemesterCalendarView').then((m) => ({ default: m.SemesterCalendarView }))
);
const ExamPrepPanel = lazy(() => import('./ExamPrepPanel'));
const GradesTrackerPanel = lazy(() => import('./GradesTrackerPanel'));
const CourseContactsPanel = lazy(() => import('./CourseContactsPanel'));

export type TimetableSubtab =
  | 'grid'
  | 'month'
  | 'semester'
  | 'attendance'
  | 'exams'
  | 'exam_prep'
  | 'grades'
  | 'contacts'
  | 'term';

interface TimetableViewProps {
  onOpenVoiceCapture: (courseId?: string | null) => void;
  initialSubtab?: string;
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WORK_DAYS = [1, 2, 3, 4, 5, 6]; // Mon..Sat typical Indian college week
const COURSE_COLORS = ['#2563EB', '#059669', '#D97706', '#7C3AED', '#DC2626', '#0891B2'];
const EVENT_TYPE_LABELS: Record<AcademicEventType, string> = {
  holiday: 'Holiday',
  break: 'Break',
  exam_week: 'Exam Week',
  exam: 'Exam',
  admin_deadline: 'Admin / Fee Deadline',
  event: 'College Event',
};

const SCHEDULE_SUBTABS: TimetableSubtab[] = ['grid', 'month', 'semester'];
const ACADEMICS_SUBTABS: TimetableSubtab[] = [
  'attendance',
  'exams',
  'exam_prep',
  'grades',
  'contacts',
  'term',
];
type TimetableSection = 'schedule' | 'academics';

function sectionFor(subtab: TimetableSubtab): TimetableSection {
  return SCHEDULE_SUBTABS.includes(subtab) ? 'schedule' : 'academics';
}

function firstEnabledSubtab(
  subs: TimetableSubtab[],
  enabled: Record<TimetableSubtab, boolean>
): TimetableSubtab {
  for (const s of subs) {
    if (enabled[s]) return s;
  }
  return subs[0];
}

interface OcrRowDraft {
  code: string;
  name: string;
  professor: string;
  location: string;
  dayOfWeek: number;
  startLocal: string;
  endLocal: string;
  confidence: 'high' | 'low';
  lowConfidenceFields: string[];
}

export const TimetableView: React.FC<TimetableViewProps> = ({
  onOpenVoiceCapture,
  initialSubtab,
}) => {
  const {
    profile,
    academicTerm,
    courses,
    attendanceLogs,
    tasks,
    uiPrefs,
    academicEvents,
    dayOrderOverrides,
    classroomCourses,
    hasGoogleToken,
    updateProfile,
    updateAcademicTerm,
    saveCourse,
    deleteCourse,
    setAttendanceStatus,
    saveAcademicEvent,
    deleteAcademicEvent,
    saveDayOrderOverride,
    deleteDayOrderOverride,
    scheduleCadenceAlert,
    getServerAuthHeaders,
    showToast,
  } = useCadence();

  const exams = useMemo(
    () => academicEvents.filter((ev) => ev.type === 'exam'),
    [academicEvents]
  );

  const [subtab, setSubtab] = useState<TimetableSubtab>(() => {
    if (uiPrefs.defaultTimetableView === 'month') return 'month';
    if (uiPrefs.defaultTimetableView === 'semester') return 'semester';
    return 'grid';
  });
  const [section, setSection] = useState<TimetableSection>('schedule');
  const [flags, setFlags] = useState(() => getFeatureFlags());

  useEffect(() => subscribeFeatureFlags(() => setFlags(getFeatureFlags())), []);

  // Deep link: initialSubtab (and defaultTimetableView) land on the right view/section.
  useEffect(() => {
    const next = sectionFor(subtab);
    setSection(next);
  }, [subtab]);

  useEffect(() => {
    if (
      initialSubtab === 'grid' ||
      initialSubtab === 'month' ||
      initialSubtab === 'semester' ||
      initialSubtab === 'attendance' ||
      initialSubtab === 'exams' ||
      initialSubtab === 'exam_prep' ||
      initialSubtab === 'grades' ||
      initialSubtab === 'contacts' ||
      initialSubtab === 'term'
    ) {
      setSubtab(initialSubtab as TimetableSubtab);
    }
  }, [initialSubtab]);

  const enabledSubtabs: Record<TimetableSubtab, boolean> = {
    grid: true,
    month: true,
    semester: true,
    attendance: true,
    exams: true,
    exam_prep: Boolean(flags.examPrepEnabled),
    grades: Boolean(flags.gradesTrackerEnabled),
    contacts: Boolean(flags.courseContactsEnabled),
    term: true,
  };

  const sectionEnabled = {
    schedule: SCHEDULE_SUBTABS.some((s) => enabledSubtabs[s]),
    academics: ACADEMICS_SUBTABS.some((s) => enabledSubtabs[s]),
  };

  const firstSchedule = firstEnabledSubtab(SCHEDULE_SUBTABS, enabledSubtabs);
  const firstAcademics = firstEnabledSubtab(ACADEMICS_SUBTABS, enabledSubtabs);

  const [selectedDay, setSelectedDay] = useState<number>(() => {
    const d = getLocalDateParts(new Date(), profile.timeZone).weekday;
    return d === 0 ? 1 : d;
  });
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [showCourseForm, setShowCourseForm] = useState(false);

  // Course editor draft
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [professor, setProfessor] = useState('');
  const [professorEmail, setProfessorEmail] = useState('');
  const [location, setLocation] = useState('');
  const [color, setColor] = useState(COURSE_COLORS[0]);
  const [classroomCourseId, setClassroomCourseId] = useState('');
  const [targetPct, setTargetPct] = useState(String(profile.defaultTargetAttendancePct));
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([
    { blockId: `blk_${Date.now()}`, dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' },
  ]);

  // OCR / ICS importer state
  const [importing, setImporting] = useState(false);
  const [ocrDraftRows, setOcrDraftRows] = useState<OcrRowDraft[] | null>(null);

  // Exam form
  const [examLabel, setExamLabel] = useState('');
  const [examCourseId, setExamCourseId] = useState('');
  const [examDate, setExamDate] = useState('');
  const [examTime, setExamTime] = useState('09:30');
  const [examRoom, setExamRoom] = useState('');

  // Holiday & Academic Calendar form state
  const [holidayDate, setHolidayDate] = useState('');
  const [holidayLabel, setHolidayLabel] = useState('');
  const [showAcademicCalendarImport, setShowAcademicCalendarImport] = useState(false);

  // Day-order override form state
  const [overrideDate, setOverrideDate] = useState('');
  const [overrideFollowsDow, setOverrideFollowsDow] = useState<number>(3);
  const [overrideLabel, setOverrideLabel] = useState('');

  const todayLocal = useMemo(() => getLocalDateParts(new Date(), profile.timeZone).dateLocal, [profile.timeZone]);

  const selectedCourse = useMemo(
    () => courses.find((c) => c.id === selectedCourseId) ?? null,
    [courses, selectedCourseId]
  );

  const overallAttendance = useMemo(
    () =>
      computeOverallAttendance(
        courses,
        academicTerm,
        attendanceLogs,
        profile.attendanceMode,
        profile.defaultTargetAttendancePct,
        academicEvents,
        dayOrderOverrides
      ),
    [
      academicEvents,
      academicTerm,
      attendanceLogs,
      courses,
      dayOrderOverrides,
      profile.attendanceMode,
      profile.defaultTargetAttendancePct,
    ]
  );

  const openNewCourseForm = () => {
    setEditingCourseId(null);
    setCode('');
    setName('');
    setProfessor('');
    setProfessorEmail('');
    setLocation('');
    setColor(COURSE_COLORS[courses.length % COURSE_COLORS.length]);
    setClassroomCourseId('');
    setTargetPct(String(profile.defaultTargetAttendancePct));
    setBlocks([{ blockId: `blk_${Date.now()}`, dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' }]);
    setShowCourseForm(true);
  };

  const openEditCourseForm = (c: Course) => {
    setEditingCourseId(c.id);
    setCode(c.code);
    setName(c.name);
    setProfessor(c.professor ?? '');
    setProfessorEmail(c.professorEmail ?? '');
    setLocation(c.location ?? '');
    setColor(c.color);
    setClassroomCourseId(c.classroomCourseId ?? '');
    setTargetPct(String(c.targetAttendancePct ?? profile.defaultTargetAttendancePct));
    const list = Object.values(c.scheduleBlocksById);
    setBlocks(
      list.length > 0
        ? list
        : [{ blockId: `blk_${Date.now()}`, dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' }]
    );
    setShowCourseForm(true);
  };

  const handleSaveCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || !name.trim()) return;
    const scheduleBlocksById: Record<string, ScheduleBlock> = {};
    blocks.forEach((b) => {
      scheduleBlocksById[b.blockId] = b;
    });
    const course: Course = {
      ownerId: profile.ownerId,
      id: editingCourseId ?? `crs_${Date.now()}`,
      code: code.trim().toUpperCase(),
      name: name.trim(),
      professor: professor.trim() || undefined,
      professorEmail: professorEmail.trim() || undefined,
      location: location.trim() || undefined,
      mapsQuery: location.trim() || undefined,
      color,
      classroomCourseId: classroomCourseId || undefined,
      targetAttendancePct: Math.max(50, Math.min(99, Number(targetPct) || profile.defaultTargetAttendancePct)),
      scheduleBlocksById,
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    };
    await saveCourse(course);
    setShowCourseForm(false);
    showToast(`Saved ${courseDisplayNameWithCode(course)}.`);
  };

  const handleAddProfessorToWhitelist = async (email: string) => {
    const clean = email.trim().toLowerCase();
    if (!clean) return;
    if (profile.collegeSenderWhitelist.includes(clean)) {
      showToast('Professor email is already in your Gmail whitelist.');
      return;
    }
    await updateProfile({ collegeSenderWhitelist: [...profile.collegeSenderWhitelist, clean] });
    showToast(`Added ${clean} to Gmail whitelist.`);
  };

  const handleIcsUpload = async (file: File) => {
    setImporting(true);
    try {
      const { parseIcsTimetable } = await import('../lib/ics');
      const parsed = parseIcsTimetable(await file.text(), profile.timeZone);
      if (parsed.length === 0) {
        showToast('No weekly classes found in .ics file.');
        return;
      }
      setOcrDraftRows(
        parsed.map((ev, i) => ({
          code: ev.summary.split(/[\s:-]+/)[0]?.slice(0, 8).toUpperCase() || `CLS${i + 1}`,
          name: ev.summary,
          professor: '',
          location: ev.location ?? '',
          dayOfWeek: ev.dayOfWeek,
          startLocal: ev.startLocal,
          endLocal: ev.endLocal,
          confidence: 'high',
          lowConfidenceFields: [],
        }))
      );
    } catch {
      showToast('Failed to parse .ics file.');
    } finally {
      setImporting(false);
    }
  };

  const handlePhotoUpload = async (file: File) => {
    setImporting(true);
    try {
      const prepared = await prepareFileForAiUpload(file);
      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/ai/import-schedule', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          kind: 'timetable',
          fileBase64: prepared.base64,
          mimeType: prepared.mimeType,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Timetable OCR failed.');
      }
      const data = (await res.json()) as { rows: OcrRowDraft[] };
      setOcrDraftRows(data.rows ?? []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Timetable import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleConfirmOcrDraft = async () => {
    if (!ocrDraftRows || ocrDraftRows.length === 0) return;
    const byCode = new Map<string, Course>();
    ocrDraftRows.forEach((r, idx) => {
      const key = r.code.trim().toUpperCase();
      if (!key) return;
      const cur =
        byCode.get(key) ??
        ({
          ownerId: profile.ownerId,
          id: `crs_imp_${Date.now()}_${byCode.size}`,
          code: key,
          name: r.name.trim() || key,
          professor: r.professor.trim() || undefined,
          location: r.location.trim() || undefined,
          mapsQuery: r.location.trim() || undefined,
          color: COURSE_COLORS[(courses.length + byCode.size) % COURSE_COLORS.length],
          scheduleBlocksById: {},
          isSample: false,
          schemaVersion: SCHEMA_VERSION,
        } as Course);
      const blkId = `blk_${Date.now()}_${idx}`;
      cur.scheduleBlocksById[blkId] = {
        blockId: blkId,
        dayOfWeek: r.dayOfWeek,
        startLocal: r.startLocal,
        endLocal: r.endLocal,
      };
      byCode.set(key, cur);
    });
    for (const c of byCode.values()) {
      await saveCourse(c);
    }
    setOcrDraftRows(null);
    showToast(`Imported ${byCode.size} courses into Timetable.`);
  };

  const handleAddExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!examLabel.trim() || !examDate) return;
    const isAllDay = !examTime.trim();
    const errors = validateAcademicEventFields({
      title: examLabel.trim(),
      startDate: examDate,
      endDate: examDate,
      allDay: isAllDay,
      startTimeLocal: isAllDay ? undefined : examTime.trim(),
      room: examRoom.trim() || undefined,
    });
    if (errors.length > 0) {
      showToast(errors[0]);
      return;
    }
    const exam: AcademicEvent = {
      ownerId: profile.ownerId,
      id: `ae_exam_${Date.now()}`,
      type: 'exam',
      title: examLabel.trim(),
      startDate: examDate,
      endDate: examDate,
      allDay: isAllDay,
      courseId: examCourseId || undefined,
      startTimeLocal: isAllDay ? undefined : examTime.trim(),
      room: examRoom.trim() || undefined,
      mapsQuery: examRoom.trim() || undefined,
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    };
    await saveAcademicEvent(exam);
    setExamLabel('');
    setExamDate('');
    setExamRoom('');
    showToast(`Added exam "${exam.title}".`);
  };

  const handleAddHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!holidayDate || !holidayLabel.trim()) return;
    if (!isValidCalendarDate(holidayDate)) {
      showToast('Please enter a valid calendar date (YYYY-MM-DD).');
      return;
    }
    const cleanTitle = holidayLabel.trim().slice(0, 200);
    const ev: AcademicEvent = {
      ownerId: profile.ownerId,
      id: buildDeterministicAcademicEventId({
        type: 'holiday',
        startDate: holidayDate,
        endDate: holidayDate,
        title: cleanTitle,
      }),
      type: 'holiday',
      title: cleanTitle,
      startDate: holidayDate,
      endDate: holidayDate,
      allDay: true,
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    };
    await saveAcademicEvent(ev);
    setHolidayDate('');
    setHolidayLabel('');
    showToast(`Added holiday "${ev.title}".`);
  };

  const handleAddDayOrderOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideDate || !overrideLabel.trim()) return;
    if (!isValidCalendarDate(overrideDate)) {
      showToast('Please enter a valid calendar date (YYYY-MM-DD).');
      return;
    }
    if (overrideLabel.trim().length > 100) {
      showToast('Label must be 100 characters or fewer.');
      return;
    }
    const override: DayOrderOverride = {
      ownerId: profile.ownerId,
      dateLocal: overrideDate,
      followsDayOfWeek: overrideFollowsDow,
      label: overrideLabel.trim(),
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    };
    await saveDayOrderOverride(override);
    setOverrideDate('');
    setOverrideLabel('');
    showToast(`Saved day-order swap for ${override.dateLocal}.`);
  };

  // Pre-build weekly slots per day
  const slotsByDay = useMemo(() => {
    const map: Record<number, Array<{ course: Course; block: ScheduleBlock }>> = {
      0: [],
      1: [],
      2: [],
      3: [],
      4: [],
      5: [],
      6: [],
    };
    for (const course of courses) {
      for (const blk of Object.values(course.scheduleBlocksById)) {
        map[blk.dayOfWeek]?.push({ course, block: blk });
      }
    }
    for (const d of Object.keys(map)) {
      map[Number(d)].sort(
        (a, b) => timeLocalToMinutes(a.block.startLocal) - timeLocalToMinutes(b.block.startLocal)
      );
    }
    return map;
  }, [courses]);

  return (
    <div className="cadence-stagger space-y-5">
      {/* Header */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-eyebrow">TIMETABLE</div>
          <h1 className="text-display sm:text-display-lg">
            Timetable &amp; Semester Calendar
          </h1>
          <p className="text-xs text-[var(--cadence-ink-soft)]">
            Weekly grid, Month &amp; Semester views, skip calculator ({profile.attendanceMode === 'semester_total' ? 'Semester-total' : 'To-date'} · {profile.attendanceScope === 'overall' ? 'Overall' : 'Per-subject'}), exams &amp; term dates
          </p>
        </div>
      </div>

      {/* Top-level Schedule / Academics segmented control */}
      <div className="no-print flex items-center gap-1 border border-[var(--cadence-border)] rounded-xl bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)]">
        <button
          type="button"
          role="tab"
          aria-selected={section === 'schedule'}
          onClick={() => {
            setSection('schedule');
            setSubtab(firstSchedule);
          }}
          className={`min-h-[44px] px-4 rounded-lg text-xs font-medium transition-colors ${
            section === 'schedule'
              ? 'cadence-accent-bg text-white shadow-sm'
              : 'text-[var(--cadence-ink-soft)] hover:bg-[var(--cadence-bg-soft)]/50'
          }`}
        >
          Schedule
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'academics'}
          onClick={() => {
            setSection('academics');
            setSubtab(firstAcademics);
          }}
          className={`min-h-[44px] px-4 rounded-lg text-xs font-medium transition-colors ${
            section === 'academics'
              ? 'cadence-accent-bg text-white shadow-sm'
              : 'text-[var(--cadence-ink-soft)] hover:bg-[var(--cadence-bg-soft)]/50'
          }`}
        >
          Academics
        </button>
      </div>

      {/* Schedule data actions (Photo/PDF, .ics, Add Course) — Schedule section only */}
      {section === 'schedule' && (
        <div className="no-print flex flex-wrap items-center gap-2">
          <label className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)] text-xs font-medium text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1.5 cursor-pointer">
            <FileUp className="w-4 h-4 text-[var(--cadence-accent-text)]" />
            <span>Photo / PDF</span>
            <input
              type="file"
              accept="image/*,application/pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handlePhotoUpload(f);
              }}
            />
          </label>
          <label className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)] text-xs font-medium text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1.5 cursor-pointer">
            <Calendar className="w-4 h-4 text-[#15803D] dark:text-[#34D399]" />
            <span>.ics</span>
            <input
              type="file"
              accept=".ics,text/calendar"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleIcsUpload(f);
              }}
            />
          </label>
          <button
            type="button"
            onClick={openNewCourseForm}
            className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium hover:cadence-accent-bg inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Add Course</span>
          </button>
        </div>
      )}

      {/* Subtab Bar — only this section's subtabs */}
      <div className="no-print flex flex-wrap gap-1 -mb-px border-b border-[var(--cadence-border)] pb-1">
        {(
          section === 'schedule' ? SCHEDULE_SUBTABS : ACADEMICS_SUBTABS
        )
          .filter((key) => enabledSubtabs[key])
          .map((key) => {
            const label =
              key === 'exams' ? `Exams (${exams.length})` :
              key === 'grid' ? 'Weekly Grid' :
              key === 'month' ? 'Month' :
              key === 'semester' ? 'Semester' :
              key === 'attendance' ? 'Attendance & Skips' :
              key === 'exam_prep' ? 'Exam Prep' :
              key === 'grades' ? 'Grades' :
              key === 'contacts' ? 'Contacts' :
              'Term & Holidays';
            return (
              <button
                key={key}
                type="button"
                data-testid={`timetable-subtab-${key}`}
                onClick={() => setSubtab(key)}
                className={`min-h-[44px] px-3.5 text-xs font-medium border-b-2 pb-1 whitespace-nowrap transition-colors ${
                  subtab === key
                    ? 'border-b-[var(--cadence-accent)] text-[var(--cadence-ink)]'
                    : 'border-b-transparent text-[var(--cadence-ink-soft)]'
                }`}
              >
                {label}
              </button>
            );
          })}
      </div>

      {/* SUBTAB: MONTH & SEMESTER CALENDAR VIEWS (M1c) */}
      {(subtab === 'month' || subtab === 'semester') && (
        <Suspense
          fallback={
            <div className="rounded-2xl cadence-panel overflow-hidden p-8 text-center text-xs text-[var(--cadence-ink-soft)]">
              Loading semester calendar…
            </div>
          }
        >
          <SemesterCalendarView
            mode={subtab}
            onSwitchMode={(nextMode) => setSubtab(nextMode)}
            onOpenImportModal={() => setShowAcademicCalendarImport(true)}
            onOpenVoiceCapture={onOpenVoiceCapture}
          />
        </Suspense>
      )}

      {/* SUBTAB: X3 EXAM PREP MODE */}
      {subtab === 'exam_prep' && flags.examPrepEnabled && (
        <Suspense
          fallback={
            <div className="rounded-2xl cadence-panel overflow-hidden p-8 text-center text-xs text-[var(--cadence-ink-soft)]">
              Loading Exam Prep…
            </div>
          }
        >
          <ExamPrepPanel />
        </Suspense>
      )}

      {/* SUBTAB: X4 GRADES TRACKER */}
      {subtab === 'grades' && flags.gradesTrackerEnabled && (
        <Suspense
          fallback={
            <div className="rounded-2xl cadence-panel overflow-hidden p-8 text-center text-xs text-[var(--cadence-ink-soft)]">
              Loading Grades Tracker…
            </div>
          }
        >
          <GradesTrackerPanel />
        </Suspense>
      )}

      {/* SUBTAB: X6 COURSE CONTACTS */}
      {subtab === 'contacts' && flags.courseContactsEnabled && (
        <Suspense
          fallback={
            <div className="rounded-2xl cadence-panel overflow-hidden p-8 text-center text-xs text-[var(--cadence-ink-soft)]">
              Loading Course Contacts…
            </div>
          }
        >
          <CourseContactsPanel />
        </Suspense>
      )}

      {importing && (
        <div className="rounded-xl cadence-panel overflow-hidden p-4 flex items-center gap-2.5 text-sm text-[var(--cadence-accent-text)]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Extracting timetable rows…</span>
        </div>
      )}

      {/* OCR / ICS Import Review Table (M1b: highlights low-confidence cells in amber) */}
      {ocrDraftRows && (
        <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-eyebrow">IMPORT REVIEW</div>
              <h2 className="text-display-sm">Review Imported Timetable ({ocrDraftRows.length} rows)</h2>
              <p className="text-xs text-[#B45309] dark:text-[#FBBF24]">
                Rows highlighted in amber had low OCR confidence — verify times &amp; rooms before saving.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOcrDraftRows(null)}
              className="min-h-[44px] px-3 rounded-lg text-xs text-[var(--cadence-ink-soft)] hover:text-[var(--cadence-ink)]"
            >
              Cancel
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] text-[var(--cadence-ink-soft)]">
                  <th className="py-2 pr-2">Code</th>
                  <th className="py-2 pr-2">Name</th>
                  <th className="py-2 pr-2">Day</th>
                  <th className="py-2 pr-2">Start</th>
                  <th className="py-2 pr-2">End</th>
                  <th className="py-2 pr-2">Room</th>
                  <th className="py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                {ocrDraftRows.map((row, i) => (
                  <tr
                    key={i}
                    className={row.confidence === 'low' ? 'bg-[#FEF3C7]/60 dark:bg-[#451A03]/40' : ''}
                  >
                    <td className="py-2 pr-2">
                      <input
                        value={row.code}
                        onChange={(e) =>
                          setOcrDraftRows((prev) =>
                            prev ? prev.map((r, idx) => (idx === i ? { ...r, code: e.target.value } : r)) : null
                          )
                        }
                        className="w-20 rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 py-1 md-compact"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        value={row.name}
                        onChange={(e) =>
                          setOcrDraftRows((prev) =>
                            prev ? prev.map((r, idx) => (idx === i ? { ...r, name: e.target.value } : r)) : null
                          )
                        }
                        className="w-40 rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 py-1 md-compact"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <select
                        value={row.dayOfWeek}
                        onChange={(e) =>
                          setOcrDraftRows((prev) =>
                            prev ? prev.map((r, idx) => (idx === i ? { ...r, dayOfWeek: Number(e.target.value) } : r)) : null
                          )
                        }
                        className="rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 py-1 md-compact"
                      >
                        {DAY_LABELS.map((dl, dIdx) => (
                          <option key={dl} value={dIdx}>
                            {dl}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        type="time"
                        value={row.startLocal}
                        onChange={(e) =>
                          setOcrDraftRows((prev) =>
                            prev ? prev.map((r, idx) => (idx === i ? { ...r, startLocal: e.target.value } : r)) : null
                          )
                        }
                        className="rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 py-1 md-compact"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        type="time"
                        value={row.endLocal}
                        onChange={(e) =>
                          setOcrDraftRows((prev) =>
                            prev ? prev.map((r, idx) => (idx === i ? { ...r, endLocal: e.target.value } : r)) : null
                          )
                        }
                        className="rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 py-1 md-compact"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        value={row.location}
                        onChange={(e) =>
                          setOcrDraftRows((prev) =>
                            prev ? prev.map((r, idx) => (idx === i ? { ...r, location: e.target.value } : r)) : null
                          )
                        }
                        className="w-28 rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 py-1 md-compact"
                      />
                    </td>
                    <td className="py-2">
                      <button
                        type="button"
                        onClick={() =>
                          setOcrDraftRows((prev) => (prev ? prev.filter((_, idx) => idx !== i) : null))
                        }
                        className="text-[#B91C1C] p-1"
                        aria-label="Remove row"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleConfirmOcrDraft()}
              className="min-h-[44px] px-5 rounded-xl cadence-accent-bg text-white text-sm font-medium hover:cadence-accent-bg"
            >
              Confirm &amp; Import Courses
            </button>
          </div>
        </section>
      )}

      {/* SUBTAB 1: COURSICLE WEEKLY GRID (Desktop) + DAY AGENDA (Mobile) */}
      {subtab === 'grid' && (
        <div className="space-y-4">
          {/* Mobile Day Picker */}
          <div className="flex md:hidden gap-1 overflow-x-auto pb-1">
            {WORK_DAYS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setSelectedDay(d)}
                className={`min-h-[44px] flex-1 min-w-[54px] rounded-xl text-xs font-semibold transition-colors ${
                  selectedDay === d
                    ? 'cadence-accent-bg text-white'
                    : 'cadence-panel overflow-hidden text-[var(--cadence-ink-soft)]'
                }`}
              >
                {DAY_LABELS[d]}
              </button>
            ))}
          </div>

          {/* Mobile Single-Day Agenda */}
          <div className="md:hidden rounded-2xl cadence-panel overflow-hidden divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
            {slotsByDay[selectedDay].length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--cadence-ink-soft)]">
                No classes on {DAY_LABELS[selectedDay]}.
              </div>
            ) : (
              slotsByDay[selectedDay].map(({ course, block }) => (
                <button
                  key={`${course.id}_${block.blockId}`}
                  type="button"
                  onClick={() => setSelectedCourseId(course.id)}
                  className="w-full text-left p-4 flex items-center gap-3 hover:bg-[var(--cadence-bg-soft)] dark:hover:bg-[var(--cadence-bg-soft)]"
                >
                  <div
                    className="w-3 h-10 rounded-full shrink-0"
                    style={{ backgroundColor: uiPrefs.courseStylesById[course.id]?.color || course.color }}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-semibold text-[var(--cadence-ink)] truncate">
                      {courseDisplayName(course)}
                    </div>
                    <div className="text-xs text-[var(--cadence-ink-soft)] font-mono tabular-nums">
                      {formatTimeWithPref(block.startLocal, uiPrefs.timeFormat)} – {formatTimeWithPref(block.endLocal, uiPrefs.timeFormat)}
                      {course.location ? ` · ${course.location}` : ''}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Weekly Grid — scrolls horizontally on mobile, min column width */}
          <div className="overflow-x-auto border border-[var(--cadence-border)] rounded-xl">
            <div className="grid grid-cols-6 gap-3 min-w-[max-content]">
              {WORK_DAYS.map((d) => (
                <div
                  key={d}
                  className="min-w-[72px] rounded-2xl cadence-panel overflow-hidden flex flex-col"
                >
                <div className="px-3.5 py-2.5 border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] text-xs font-semibold text-[var(--cadence-ink)] flex items-center justify-between">
                  <span>{DAY_LABELS[d]}</span>
                  <span className="font-mono text-[var(--cadence-ink-soft)]">
                    {slotsByDay[d].length}
                  </span>
                </div>
                <div className="p-2.5 space-y-2 flex-1">
                  {slotsByDay[d].length === 0 ? (
                    <div className="py-8 text-center text-[11px] text-[var(--cadence-ink-soft)]">
                      Free
                    </div>
                  ) : (
                    slotsByDay[d].map(({ course, block }) => (
                      <button
                        key={`${course.id}_${block.blockId}`}
                        type="button"
                        onClick={() => setSelectedCourseId(course.id)}
                        className="w-full text-left rounded-xl p-2.5 border-[var(--cadence-border)] hover:border-[var(--cadence-accent)]/50 transition-colors bg-[var(--cadence-bg-soft)] space-y-1"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: uiPrefs.courseStylesById[course.id]?.color || course.color }}
                          />
                          <span className="text-xs font-bold text-[var(--cadence-ink)] truncate">
                            {courseDisplayName(course)}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--cadence-ink-soft)] line-clamp-2 leading-tight">
                          {formatTimeWithPref(block.startLocal, uiPrefs.timeFormat)}–{formatTimeWithPref(block.endLocal, uiPrefs.timeFormat)}
                        </div>
                        {course.location && (
                          <div className="text-[10px] text-[var(--cadence-ink-soft)] truncate">
                            {course.location}
                          </div>
                        )}
                      </button>
                    ))
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      )}

      {/* SUBTAB 2: ATTENDANCE & SKIP CALCULATOR (B6) */}
      {subtab === 'attendance' && (
        <div className="space-y-4">
          {/* Overall Summary Strip */}
          <div className="rounded-2xl cadence-panel overflow-hidden p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs text-[var(--cadence-ink-soft)]">
                Overall Attendance ({profile.attendanceMode === 'semester_total' ? 'Semester-total' : 'To-date'} mode · Target {profile.defaultTargetAttendancePct}%)
              </div>
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-2xl font-bold tabular-nums text-[var(--cadence-ink)]">
                  {overallAttendance.currentPct.toFixed(1)}%
                </span>
                <span className="text-xs text-[var(--cadence-ink-soft)]">
                  {overallAttendance.attended} attended · {overallAttendance.missed} missed · {overallAttendance.cancelled} cancelled
                </span>
              </div>
            </div>
            <div className="text-right">
              {overallAttendance.mustAttendNext > 0 ? (
                <div className="text-sm font-semibold text-[#B91C1C] dark:text-[#F87171]">
                  Attend next {overallAttendance.mustAttendNext} classes to reach {profile.defaultTargetAttendancePct}%
                </div>
              ) : (
                <div className="text-sm font-semibold text-[#15803D] dark:text-[#34D399]">
                  Can skip up to {overallAttendance.canSkip} class{overallAttendance.canSkip === 1 ? '' : 'es'} safely
                </div>
              )}
            </div>
          </div>

          {/* Per-Course Breakdown */}
          <div className="rounded-2xl cadence-panel overflow-hidden divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
            {courses.map((course) => {
              const summary = computeCourseAttendance(
                course,
                academicTerm,
                attendanceLogs,
                profile.attendanceMode,
                profile.defaultTargetAttendancePct,
                academicEvents,
                dayOrderOverrides
              );
              const statusColor =
                summary.status === 'below'
                  ? 'text-[#B91C1C] dark:text-[#F87171]'
                  : summary.status === 'borderline'
                    ? 'text-[#B45309] dark:text-[#FBBF24]'
                    : 'text-[#15803D] dark:text-[#34D399]';

              return (
                <div key={course.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: course.color }}
                      />
                      <button
                        type="button"
                        onClick={() => setSelectedCourseId(course.id)}
                        className="text-sm font-semibold text-[var(--cadence-ink)] hover:underline truncate"
                      >
                        {courseDisplayName(course)}
                      </button>
                    </div>
                    <div className="text-xs text-[var(--cadence-ink-soft)]">
                      Attended {summary.attended} · Missed {summary.missed} · Term total {summary.totalTermOccurrences} · Target {summary.targetPct}%
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={`font-mono text-base font-bold tabular-nums ${statusColor}`}>
                      {summary.currentPct.toFixed(1)}%
                    </div>
                    <div className={`text-xs font-medium ${statusColor}`}>
                      {summary.mustAttendNext > 0
                        ? `Attend next ${summary.mustAttendNext} to recover`
                        : `Can skip ${summary.canSkip}`}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SUBTAB 3: EXAMS (W2 / W3) */}
      {subtab === 'exams' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form
            onSubmit={(e) => void handleAddExam(e)}
            className="lg:col-span-5 rounded-2xl cadence-panel overflow-hidden p-5 space-y-3"
          >
            <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">Add Exam / Quiz</h2>
            <input
              type="text"
              required
              value={examLabel}
              onChange={(e) => setExamLabel(e.target.value)}
              placeholder="e.g. CS301 Mid-Semester Exam"
              className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
            />
            <select
              value={examCourseId}
              onChange={(e) => setExamCourseId(e.target.value)}
              className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
            >
              <option value="">Link course (optional)</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {courseDisplayNameWithCode(c)}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                type="date"
                required
                value={examDate}
                onChange={(e) => setExamDate(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
              />
              <input
                type="time"
                value={examTime}
                onChange={(e) => setExamTime(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
              />
            </div>
            <input
              type="text"
              value={examRoom}
              onChange={(e) => setExamRoom(e.target.value)}
              placeholder="Exam Hall / Room (e.g. Main Hall A)"
              className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
            />
            <button
              type="submit"
              className="w-full min-h-[44px] rounded-xl cadence-accent-bg text-white text-sm font-medium hover:cadence-accent-bg"
            >
              Save Exam
            </button>
          </form>

          <div className="lg:col-span-7 rounded-2xl cadence-panel overflow-hidden divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
            {exams.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--cadence-ink-soft)]">
                No exams added yet. Add midsems, quizzes, or endsems to track countdowns and set Cadence Calendar alerts.
              </div>
            ) : (
              exams
                .slice()
                .sort((a, b) =>
                  `${a.startDate}T${a.startTimeLocal || '00:00'}`.localeCompare(
                    `${b.startDate}T${b.startTimeLocal || '00:00'}`
                  )
                )
                .map((ex) => {
                  const startUtc = localWallClockToUtcIso(
                    ex.startDate,
                    ex.startTimeLocal || '09:30',
                    profile.timeZone
                  );
                  return (
                  <div key={ex.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="text-sm font-semibold text-[var(--cadence-ink)]">
                        {ex.title}
                      </div>
                      <div className="text-xs text-[var(--cadence-ink-soft)]">
                        {formatUtcForDisplay(startUtc, profile.timeZone)}
                        {ex.room ? ` · ${ex.room}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {(ex.mapsQuery || ex.room) && (
                        <a
                          data-testid="open-in-maps-link"
                          href={buildMapsUrl(ex.mapsQuery || ex.room || '', {
                            campusPrefix: profile.campusMapsPrefix,
                          })}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-accent-text)] inline-flex items-center gap-1"
                        >
                          <MapPin className="w-3.5 h-3.5" />
                          <span>Open in Maps</span>
                        </a>
                      )}
                      {hasGoogleToken && (
                        <button
                          type="button"
                          onClick={() =>
                            scheduleCadenceAlert({
                              targetKind: 'exam',
                              targetId: ex.id,
                              summary: `Exam: ${ex.title}`,
                              location: ex.room,
                              startUtc,
                              durationMinutes: 120,
                              popupMinutesBefore: 60,
                            })
                          }
                          className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)]"
                        >
                          {ex.calendarEventId ? 'Update Alert' : 'Add Cal Alert'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void deleteAcademicEvent(ex.id)}
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[var(--cadence-ink-soft)] hover:text-[#B91C1C]"
                        aria-label="Delete exam"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  );
                })
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 4: ACADEMIC TERM, CALENDAR EVENTS & DAY-ORDER OVERRIDES */}
      {subtab === 'term' && (
        <div className="space-y-5">
          {/* Import Academic Calendar CTA Card */}
          <div className="rounded-2xl cadence-panel overflow-hidden p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1 max-w-xl">
              <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                Import College Academic Calendar
              </h2>
              <p className="text-xs text-[var(--cadence-ink-soft)]">
                Upload a photo, screenshot, PDF, or .ics file of your semester calendar. Review low-confidence rows and resolve ambiguous years before saving holidays, breaks, exam weeks, fee deadlines, and working-Saturday day-order swaps.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAcademicCalendarImport(true)}
              className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-semibold hover:cadence-accent-bg inline-flex items-center gap-2 shrink-0"
            >
              <FileUp className="w-4 h-4" />
              <span>Import Academic Calendar (Photo / PDF / .ics)</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Semester Bounds + Day-Order Overrides */}
            <div className="lg:col-span-5 space-y-5">
              <div className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4">
                <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">Semester Bounds</h2>
                <p className="text-xs text-[var(--cadence-ink-soft)]">
                  Controls the total class occurrences denominator (T) in semester-total attendance calculations.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs text-[var(--cadence-ink-soft)]">Start Date</label>
                    <input
                      type="date"
                      value={academicTerm.semesterStartDate}
                      onChange={(e) => {
                        if (isValidCalendarDate(e.target.value)) {
                          void updateAcademicTerm({ semesterStartDate: e.target.value });
                        }
                      }}
                      className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-[var(--cadence-ink-soft)]">End Date</label>
                    <input
                      type="date"
                      value={academicTerm.semesterEndDate}
                      onChange={(e) => {
                        if (isValidCalendarDate(e.target.value)) {
                          void updateAcademicTerm({ semesterEndDate: e.target.value });
                        }
                      }}
                      className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                    />
                  </div>
                </div>
              </div>

              {/* Day-Order Overrides */}
              <div className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4">
                <div className="flex items-center gap-2">
                  <Repeat className="w-4 h-4 text-[var(--cadence-accent-text)]" />
                  <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                    Day-Order Swaps
                  </h2>
                </div>
                <p className="text-xs text-[var(--cadence-ink-soft)]">
                  When a working Saturday (or weekday) follows another weekday&rsquo;s timetable. Honored automatically by Today&rsquo;s timeline and attendance totals.
                </p>
                <form onSubmit={(e) => void handleAddDayOrderOverride(e)} className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="date"
                      required
                      value={overrideDate}
                      onChange={(e) => setOverrideDate(e.target.value)}
                      className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                      aria-label="Day-order swap date"
                    />
                    <select
                      value={overrideFollowsDow}
                      onChange={(e) => setOverrideFollowsDow(Number(e.target.value))}
                      className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                      aria-label="Follows weekday"
                    >
                      {DAY_LABELS.map((dl, idx) => (
                        <option key={dl} value={idx}>
                          Follows {dl}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      maxLength={100}
                      value={overrideLabel}
                      onChange={(e) => setOverrideLabel(e.target.value)}
                      placeholder="e.g. Working Saturday (Wednesday Timetable)"
                      className="flex-1 min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                    />
                    <button
                      type="submit"
                      className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium hover:cadence-accent-bg shrink-0"
                    >
                      Add Swap
                    </button>
                  </div>
                </form>

                {dayOrderOverrides.length === 0 ? (
                  <p className="text-xs text-[var(--cadence-ink-soft)]">
                    No day-order swaps configured yet.
                  </p>
                ) : (
                  <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                    {dayOrderOverrides
                      .slice()
                      .sort((a, b) => a.dateLocal.localeCompare(b.dateLocal))
                      .map((ov) => (
                        <div key={ov.dateLocal} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-mono font-semibold text-[var(--cadence-ink)]">
                              {ov.dateLocal} · Follows {DAY_LABELS[ov.followsDayOfWeek]}
                            </div>
                            <div className="text-[var(--cadence-ink-soft)] truncate">{ov.label}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void deleteDayOrderOverride(ov.dateLocal)}
                            className="min-h-[44px] px-2 text-[#B91C1C] dark:text-[#F87171] hover:underline shrink-0"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Academic Events + Legacy Quick Holidays */}
            <div className="lg:col-span-7 space-y-5">
              {/* Academic Calendar Events */}
              <div className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                      Academic Calendar Events ({academicEvents.length})
                    </h2>
                    <p className="text-xs text-[var(--cadence-ink-soft)]">
                      Holidays &amp; breaks automatically pause classes and adjust your attendance denominator.
                    </p>
                  </div>
                </div>

                {academicEvents.length === 0 ? (
                  <p className="text-xs text-[var(--cadence-ink-soft)]">
                    No academic events yet. Use &ldquo;Import Academic Calendar&rdquo; above to load your semester schedule.
                  </p>
                ) : (
                  <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                    {academicEvents
                      .slice()
                      .sort((a, b) => a.startDate.localeCompare(b.startDate))
                      .map((ev) => {
                        const needsReview = ev.confidence === 'low' && ev.confirmed !== true;
                        const dateRange =
                          ev.startDate === ev.endDate ? ev.startDate : `${ev.startDate} → ${ev.endDate}`;
                        return (
                          <div
                            key={ev.id}
                            className={`py-3 flex flex-wrap items-start justify-between gap-3 text-xs ${
                              needsReview
                                ? 'px-3 -mx-3 rounded-xl bg-[#FEF3C7]/60 dark:bg-[#451A03]/40'
                                : ''
                            }`}
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-[var(--cadence-ink)]">
                                  {ev.title}
                                </span>
                                <span className="text-[11px] font-medium text-[var(--cadence-ink-soft)]">
                                  · {EVENT_TYPE_LABELS[ev.type]}
                                </span>
                                {needsReview && (
                                  <span className="inline-flex items-center gap-1 font-semibold text-[#B45309] dark:text-[#FBBF24]">
                                    <AlertTriangle className="w-3 h-3" />
                                    <span>Needs review</span>
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[var(--cadence-ink-soft)]">
                                {dateRange}
                                {!ev.allDay && ev.startTimeLocal ? ` · ${formatTimeDisplay(ev.startTimeLocal)}` : ''}
                                {ev.room ? ` · ${ev.room}` : ''}
                              </div>
                              {ev.notes && (
                                <div className="text-[var(--cadence-ink-soft)]">{ev.notes}</div>
                              )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {needsReview && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void saveAcademicEvent({
                                      ...ev,
                                      confirmed: true,
                                      confidence: 'high',
                                    })
                                  }
                                  className="min-h-[44px] px-2.5 rounded-lg border border-[#B45309]/40 text-[#B45309] dark:text-[#FBBF24] font-semibold inline-flex items-center gap-1"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Confirm</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void deleteAcademicEvent(ev.id)}
                                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[var(--cadence-ink-soft)] hover:text-[#B91C1C]"
                                aria-label={`Delete ${ev.title}`}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>

              {/* Manual Single-Day Holidays */}
              <div className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4">
                <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                  Quick Single-Day Holidays (excluded from attendance &amp; timeline)
                </h2>
                <form onSubmit={(e) => void handleAddHoliday(e)} className="flex flex-wrap gap-2">
                  <input
                    type="date"
                    required
                    value={holidayDate}
                    onChange={(e) => setHolidayDate(e.target.value)}
                    className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  />
                  <input
                    type="text"
                    required
                    value={holidayLabel}
                    onChange={(e) => setHolidayLabel(e.target.value)}
                    placeholder="Holiday name (e.g. Diwali Break)"
                    className="flex-1 min-w-[160px] min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  />
                  <button
                    type="submit"
                    className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium hover:cadence-accent-bg"
                  >
                    Add Holiday
                  </button>
                </form>

                <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                  {academicEvents
                    .filter((ev) => ev.type === 'holiday' || ev.type === 'break')
                    .sort((a, b) => a.startDate.localeCompare(b.startDate))
                    .map((ev) => (
                      <div key={ev.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                        <div className="min-w-0">
                          <span className="font-mono font-semibold text-[var(--cadence-ink)]">
                            {ev.startDate === ev.endDate ? ev.startDate : `${ev.startDate} → ${ev.endDate}`}
                          </span>
                          <span className="mx-2 text-[var(--cadence-ink-soft)]">·</span>
                          <span className="text-[var(--cadence-ink-soft)]">{ev.title}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void deleteAcademicEvent(ev.id)}
                          className="min-h-[44px] px-2 inline-flex items-center text-[#B91C1C] hover:underline shrink-0"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* COURSE DETAIL SHEET */}
      {selectedCourse && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full sm:max-w-lg max-h-[90dvh] flex flex-col rounded-t-2xl sm:rounded-2xl cadence-panel overflow-hidden overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="w-3 h-3 rounded-full shrink-0"
                  style={{ backgroundColor: selectedCourse.color }}
                />
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-[var(--cadence-ink)] truncate">
                    {courseDisplayNameWithCode(selectedCourse)}
                  </h2>
                  <p className="text-xs text-[var(--cadence-ink-soft)] truncate">
                    {selectedCourse.professor || 'Professor not set'}
                    {selectedCourse.location ? ` · ${selectedCourse.location}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCourseId(null)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[var(--cadence-ink-soft)]"
                aria-label="Close class details"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {/* Attendance Calculator for this course */}
              {(() => {
                const s = computeCourseAttendance(
                  selectedCourse,
                  academicTerm,
                  attendanceLogs,
                  profile.attendanceMode,
                  profile.defaultTargetAttendancePct,
                  academicEvents,
                  dayOrderOverrides
                );
                return (
                  <div className="rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3.5 flex items-center justify-between">
                    <div>
                      <div className="text-xs text-[var(--cadence-ink-soft)]">Attendance</div>
                      <div className="font-mono text-xl font-bold tabular-nums text-[var(--cadence-ink)]">
                        {s.currentPct.toFixed(1)}%
                      </div>
                      <div className="text-xs text-[var(--cadence-ink-soft)]">
                        {s.attended} attended · {s.missed} missed · {s.cancelled} cancelled
                      </div>
                    </div>
                    <div className="text-right text-xs font-semibold">
                      {s.mustAttendNext > 0 ? (
                        <span className="text-[#B91C1C] dark:text-[#F87171]">
                          Must attend next {s.mustAttendNext}
                        </span>
                      ) : (
                        <span className="text-[#15803D] dark:text-[#34D399]">
                          Can skip {s.canSkip} more
                        </span>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Quick actions */}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const cid = selectedCourse.id;
                    setSelectedCourseId(null);
                    onOpenVoiceCapture(cid);
                  }}
                  className="min-h-[44px] px-3.5 rounded-xl cadence-accent-bg text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Mic className="w-3.5 h-3.5" />
                  <span>Dictate HW for {courseDisplayName(selectedCourse)}</span>
                </button>
                {(selectedCourse.mapsQuery || selectedCourse.location) && (
                  <a
                    data-testid="open-in-maps-link"
                    href={buildMapsUrl(selectedCourse.mapsQuery || selectedCourse.location || '', {
                      campusPrefix: profile.campusMapsPrefix,
                    })}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1.5"
                  >
                    <MapPin className="w-3.5 h-3.5 text-[var(--cadence-accent-text)]" />
                    <span>Open in Maps</span>
                  </a>
                )}
                {selectedCourse.professorEmail && (
                  <button
                    type="button"
                    onClick={() => void handleAddProfessorToWhitelist(selectedCourse.professorEmail!)}
                    className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1.5"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>Whitelist Prof Email</span>
                  </button>
                )}
              </div>

              {/* Weekly Blocks + Quick Attendance Today */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[var(--cadence-ink-soft)]">
                  Weekly Schedule Blocks
                </div>
                {Object.values(selectedCourse.scheduleBlocksById).map((blk) => (
                  <div
                    key={blk.blockId}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] text-xs"
                  >
                    <span className="font-mono text-[var(--cadence-ink)]">
                      {DAY_LABELS[blk.dayOfWeek]} · {formatTimeDisplay(blk.startLocal)} – {formatTimeDisplay(blk.endLocal)}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void setAttendanceStatus(selectedCourse.id, blk.blockId, todayLocal, 'attended')}
                        className="px-2 py-1 rounded-md border-[var(--cadence-border)] hover:bg-[#DCFCE7] dark:hover:bg-[#052E16]"
                      >
                        +Attended
                      </button>
                      <button
                        type="button"
                        onClick={() => void setAttendanceStatus(selectedCourse.id, blk.blockId, todayLocal, 'missed')}
                        className="px-2 py-1 rounded-md border-[var(--cadence-border)] hover:bg-[#FEE2E2] dark:hover:bg-[#450A0A]"
                      >
                        +Missed
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Linked Assignments */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[var(--cadence-ink-soft)]">
                  Linked Assignments
                </div>
                {tasks.filter((t) => t.courseId === selectedCourse.id && !t.completed).length === 0 ? (
                  <p className="text-xs text-[var(--cadence-ink-soft)]">No open assignments linked to this course.</p>
                ) : (
                  tasks
                    .filter((t) => t.courseId === selectedCourse.id && !t.completed)
                    .map((t) => (
                      <div key={t.id} className="text-xs text-[var(--cadence-ink)] flex justify-between">
                        <span className="truncate">{t.title}</span>
                        <span className="text-[var(--cadence-ink-soft)] shrink-0 ml-2">
                          {t.dueAtUtc ? formatUtcForDisplay(t.dueAtUtc, profile.timeZone, { includeTime: false }) : 'No due'}
                        </span>
                      </div>
                    ))
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex items-center justify-between pb-safe">
              <button
                type="button"
                onClick={() => {
                  void deleteCourse(selectedCourse.id);
                  setSelectedCourseId(null);
                  showToast(`Deleted ${courseDisplayName(selectedCourse)}.`);
                }}
                className="min-h-[44px] px-3 rounded-xl text-xs font-medium text-[#B91C1C] dark:text-[#F87171]"
              >
                Delete Course
              </button>
              <button
                type="button"
                onClick={() => {
                  const c = selectedCourse;
                  setSelectedCourseId(null);
                  openEditCourseForm(c);
                }}
                className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium"
              >
                Edit Course
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD / EDIT COURSE MODAL */}
      {showCourseForm && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={(e) => void handleSaveCourse(e)}
            className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col rounded-t-2xl sm:rounded-2xl cadence-panel overflow-hidden overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex items-center justify-between">
              <div className="text-eyebrow">COURSE</div>
              <h2 className="text-display-sm">
                {editingCourseId ? 'Edit Course' : 'Add Course'}
              </h2>
              <button
                type="button"
                onClick={() => setShowCourseForm(false)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[var(--cadence-ink-soft)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
              <div className="grid grid-cols-3 gap-2.5">
                <input
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="CS301"
                  className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                />
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Course name"
                  className="col-span-2 min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  value={professor}
                  onChange={(e) => setProfessor(e.target.value)}
                  placeholder="Professor name"
                  className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                />
                <input
                  type="email"
                  value={professorEmail}
                  onChange={(e) => setProfessorEmail(e.target.value)}
                  placeholder="Professor email (optional)"
                  className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Room / Building (Maps query)"
                  className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                />
                <input
                  type="number"
                  min={50}
                  max={99}
                  value={targetPct}
                  onChange={(e) => setTargetPct(e.target.value)}
                  placeholder="Target attendance %"
                  className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                />
              </div>

              {classroomCourses.length > 0 && (
                <select
                  value={classroomCourseId}
                  onChange={(e) => setClassroomCourseId(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                >
                  <option value="">Link Google Classroom course (optional)</option>
                  {classroomCourses.map((cc) => (
                    <option key={cc.id} value={cc.id}>
                      {cc.name}
                    </option>
                  ))}
                </select>
              )}

              {/* Color Swatches */}
              <div className="flex items-center gap-2 pt-1">
                <span className="text-xs text-[var(--cadence-ink-soft)]">Color:</span>
                {COURSE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-7 h-7 rounded-full border-2 ${
                      color === c ? 'border-[var(--cadence-border)] dark:border-white scale-110' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: c }}
                    aria-label={`Select color ${c}`}
                  />
                ))}
              </div>

              {/* Weekly Schedule Blocks */}
              <div className="space-y-2 pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--cadence-ink-soft)]">
                    Weekly Sessions
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setBlocks((prev) => [
                        ...prev,
                        { blockId: `blk_${Date.now()}_${prev.length}`, dayOfWeek: 3, startLocal: '10:00', endLocal: '11:00' },
                      ])
                    }
                    className="text-xs font-medium text-[var(--cadence-accent-text)]"
                  >
                    + Add Slot
                  </button>
                </div>

                {blocks.map((blk, i) => (
                  <div key={blk.blockId} className="flex items-center gap-2">
                    <select
                      value={blk.dayOfWeek}
                      onChange={(e) =>
                        setBlocks((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, dayOfWeek: Number(e.target.value) } : x))
                        )
                      }
                      className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 text-xs"
                    >
                      {DAY_LABELS.map((dl, dIdx) => (
                        <option key={dl} value={dIdx}>
                          {dl}
                        </option>
                      ))}
                    </select>
                    <input
                      type="time"
                      value={blk.startLocal}
                      onChange={(e) =>
                        setBlocks((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, startLocal: e.target.value } : x))
                        )
                      }
                      className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 text-xs"
                    />
                    <input
                      type="time"
                      value={blk.endLocal}
                      onChange={(e) =>
                        setBlocks((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, endLocal: e.target.value } : x))
                        )
                      }
                      className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 text-xs"
                    />
                    {blocks.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setBlocks((prev) => prev.filter((_, idx) => idx !== i))}
                        className="text-[#B91C1C] p-1"
                        aria-label="Remove slot"
                      >
                        <AlertCircle className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex justify-end gap-2 pb-safe">
              <button
                type="button"
                onClick={() => setShowCourseForm(false)}
                className="min-h-[44px] px-4 rounded-xl border-[var(--cadence-border)] text-sm font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] px-5 rounded-xl cadence-accent-bg text-white text-sm font-medium hover:cadence-accent-bg"
              >
                Save Course
              </button>
            </div>
          </form>
        </div>
      )}

      <Suspense fallback={null}>
        {showAcademicCalendarImport && (
          <AcademicCalendarImportModal
            open={showAcademicCalendarImport}
            onClose={() => setShowAcademicCalendarImport(false)}
          />
        )}
      </Suspense>
    </div>
  );
};
