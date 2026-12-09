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
import {
  hashVtopContent,
  parseVtopPastedText,
  postProcessVtopTimetable,
  readVtopPastedCache,
  writeVtopPastedCache,
  type VtopClassBlock,
  type VtopCourseInfo,
  type VtopTimetableDraft,
  type VtopTimetableRaw,
} from '../lib/vtopTimetable';
import { TimetableImportReviewSheet } from './TimetableImportReviewSheet';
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
    saveClassroomSelection,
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
  const [flags, setFlags] = useState(() => getFeatureFlags());

  useEffect(() => subscribeFeatureFlags(() => setFlags(getFeatureFlags())), []);

  useEffect(() => {
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (typeof ric === 'function') {
      const id = ric(() => {
        void import('./SemesterCalendarView');
      }, { timeout: 1500 });
      return () => (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => {
      void import('./SemesterCalendarView');
    }, 300);
    return () => window.clearTimeout(timer);
  }, []);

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
      setSubtab(initialSubtab);
    }
  }, [initialSubtab]);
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

  // OCR / ICS / VTOP importer state — everything funnels into one review sheet.
  const [importing, setImporting] = useState(false);
  const [importDraft, setImportDraft] = useState<VtopTimetableDraft | null>(null);
  const [importMode, setImportMode] = useState<'vtop' | 'generic'>('vtop');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');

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
    showToast(`Saved ${course.code}.`);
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

  /** Legacy flat rows (generic OCR / ICS) → unified VTOP-shaped draft. */
  const rowsToDraft = (rows: OcrRowDraft[]): VtopTimetableDraft => {
    const courseMap = new Map<string, VtopCourseInfo>();
    const blocks: VtopClassBlock[] = [];
    for (const r of rows) {
      const code = r.code.trim().toUpperCase();
      if (!code) continue;
      if (!courseMap.has(code)) {
        courseMap.set(code, { code, title: r.name.trim() || code, slots: [] });
      } else if (!courseMap.get(code)!.title && r.name.trim()) {
        courseMap.get(code)!.title = r.name.trim();
      }
      if (r.professor.trim()) courseMap.get(code)!.faculty = r.professor.trim();
      blocks.push({
        courseCode: code,
        blockType: 'theory',
        venue: r.location.trim() || undefined,
        dayOfWeek: r.dayOfWeek,
        startLocal: r.startLocal,
        endLocal: r.endLocal,
        confidence: r.confidence,
        lowConfidenceFields: r.lowConfidenceFields,
      });
    }
    return { courses: Array.from(courseMap.values()), blocks, warnings: [] };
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
      setImportDraft(
        rowsToDraft(
          parsed.map((ev, i) => ({
            code: ev.summary.split(/[\s:-]+/)[0]?.slice(0, 8).toUpperCase() || `CLS${i + 1}`,
            name: ev.summary,
            professor: '',
            location: ev.location ?? '',
            dayOfWeek: ev.dayOfWeek,
            startLocal: ev.startLocal,
            endLocal: ev.endLocal,
            confidence: 'high' as const,
            lowConfidenceFields: [],
          }))
        )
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
          kind: importMode === 'vtop' ? 'vtop_timetable' : 'timetable',
          fileBase64: prepared.base64,
          mimeType: prepared.mimeType,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Timetable import failed.');
      }
      if (importMode === 'vtop') {
        const raw = (await res.json()) as VtopTimetableRaw;
        const draft = postProcessVtopTimetable(raw);
        if (draft.courses.length === 0 && draft.blocks.length === 0) {
          showToast('No courses or class blocks found in that file.');
          return;
        }
        setImportDraft(draft);
      } else {
        const data = (await res.json()) as { rows: OcrRowDraft[] };
        setImportDraft(rowsToDraft(data.rows ?? []));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Timetable import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handlePasteImport = () => {
    const text = pasteText.trim();
    if (text.length < 20) {
      showToast('Paste the VTOP course list and/or slot grid text first.');
      return;
    }
    void (async () => {
      const hash = await hashVtopContent(text);
      const cached = readVtopPastedCache(hash);
      const { draft, parseNotes } = cached
        ? { draft: cached, parseNotes: ['Loaded from cache (same content as a previous paste).'] }
        : parseVtopPastedText(text);
      if (!cached) writeVtopPastedCache(hash, draft);
      if (draft.courses.length === 0 && draft.blocks.length === 0) {
        showToast('Could not find course codes or class cells in the pasted text.');
        return;
      }
      setImportDraft({ ...draft, warnings: [...draft.warnings, ...parseNotes] });
      setShowPasteBox(false);
      setPasteText('');
    })();
  };

  const handleConfirmImport = async (args: {
    courses: Course[];
    newCourseCount: number;
    blocksAdded: number;
    preselectedClassroomIds: string[];
  }) => {
    for (const c of args.courses) {
      await saveCourse(c);
    }
    // Classroom "My current classes" preselection — additive only, confirmed here.
    if (args.preselectedClassroomIds.length > 0) {
      const existing = new Set(profile.selectedClassroomCourseIds ?? []);
      const merged = Array.from(new Set([...Array.from(existing), ...args.preselectedClassroomIds]));
      await saveClassroomSelection(merged, profile.excludedClassroomCourseIds ?? [], true);
    }
    setImportDraft(null);
    showToast(
      `Imported ${args.newCourseCount} new course${args.newCourseCount === 1 ? '' : 's'} (${args.blocksAdded} class blocks).`
    );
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
    <div className="space-y-5">
      {/* Header & Subtab Navigation */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#1C1917] dark:text-[#FAFAF9]">
            Timetable &amp; Semester Calendar
          </h1>
          <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
            Weekly grid, Month &amp; Semester views, skip calculator ({profile.attendanceMode === 'semester_total' ? 'Semester-total' : 'To-date'} · {profile.attendanceScope === 'overall' ? 'Overall' : 'Per-subject'}), exams &amp; term dates
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={importMode}
            onChange={(e) => setImportMode(e.target.value as 'vtop' | 'generic')}
            className="min-h-[44px] rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] bg-white dark:bg-[#1C1917] px-2 text-xs text-[#1C1917] dark:text-[#FAFAF9]"
            aria-label="Timetable import type"
            data-testid="timetable-import-mode"
          >
            <option value="vtop">VTOP timetable</option>
            <option value="generic">Generic photo / PDF</option>
          </select>
          <label className="min-h-[44px] px-3.5 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] bg-white dark:bg-[#1C1917] text-xs font-medium text-[#1C1917] dark:text-[#FAFAF9] hover:bg-[#ECE9E2] dark:hover:bg-[#292524] inline-flex items-center gap-1.5 cursor-pointer">
            <FileUp className="w-4 h-4 text-[#0F766E] dark:text-[#5EEAD4]" />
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
          <label className="min-h-[44px] px-3.5 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] bg-white dark:bg-[#1C1917] text-xs font-medium text-[#1C1917] dark:text-[#FAFAF9] hover:bg-[#ECE9E2] dark:hover:bg-[#292524] inline-flex items-center gap-1.5 cursor-pointer">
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
            onClick={() => setShowPasteBox((v) => !v)}
            className="min-h-[44px] px-3.5 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] bg-white dark:bg-[#1C1917] text-xs font-medium text-[#1C1917] dark:text-[#FAFAF9] hover:bg-[#ECE9E2] dark:hover:bg-[#292524]"
          >
            Paste text
          </button>
          <button
            type="button"
            onClick={openNewCourseForm}
            className="min-h-[44px] px-4 rounded-xl bg-[#0F766E] text-white text-xs font-medium hover:bg-[#115E59] inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Add Course</span>
          </button>
        </div>
      </div>

      {showPasteBox && (
        <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-4 space-y-2">
          <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
            Paste VTOP course-list and/or slot-grid text (code, title, L-T-P-J-C, faculty, day rows with SLOT-TYPE-VENUE cells). Parsed locally — no AI call.
          </p>
          <textarea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={8}
            className="w-full rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3 py-2 text-xs font-mono"
            placeholder={'CS1001  Database Systems  3-1-0-0-4  Dr. Sharma\nMon: 09:00-10:00 A1-CS1001-THEORY-LH-201 ...'}
            data-testid="timetable-paste-text"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => { setShowPasteBox(false); setPasteText(''); }}
              className="min-h-[40px] px-3 rounded-lg text-xs text-[#78716C]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handlePasteImport}
              className="min-h-[40px] px-4 rounded-xl bg-[#0F766E] text-white text-xs font-medium"
            >
              Parse pasted text
            </button>
          </div>
        </div>
      )}

      {/* Subtab Bar */}
      <div className="no-print inline-flex flex-wrap gap-1 p-1 rounded-xl bg-[#ECE9E2] dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25]">
        {(
          [
            ['grid', 'Weekly Grid', true],
            ['month', 'Month', true],
            ['semester', 'Semester', true],
            ['attendance', 'Attendance & Skips', true],
            ['exams', `Exams (${exams.length})`, true],
            ['exam_prep', 'Exam Prep', flags.examPrepEnabled],
            ['grades', 'Grades', flags.gradesTrackerEnabled],
            ['contacts', 'Contacts', flags.courseContactsEnabled],
            ['term', 'Term & Holidays', true],
          ] as Array<[TimetableSubtab, string, boolean]>
        )
          .filter(([, , enabled]) => enabled)
          .map(([key, label]) => (
            <button
              key={key}
              type="button"
              data-testid={`timetable-subtab-${key}`}
              onClick={() => setSubtab(key)}
              className={`min-h-[40px] px-3.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                subtab === key
                  ? 'bg-white dark:bg-[#292524] text-[#1C1917] dark:text-[#FAFAF9]'
                  : 'text-[#57534E] dark:text-[#A8A29E]'
              }`}
            >
              {label}
            </button>
          ))}
      </div>

      {/* SUBTAB: MONTH & SEMESTER CALENDAR VIEWS (M1c) */}
      {(subtab === 'month' || subtab === 'semester') && (
        <Suspense
          fallback={
            <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-8 text-center text-xs text-[#78716C]">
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
            <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-8 text-center text-xs text-[#78716C]">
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
            <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-8 text-center text-xs text-[#78716C]">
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
            <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-8 text-center text-xs text-[#78716C]">
              Loading Course Contacts…
            </div>
          }
        >
          <CourseContactsPanel />
        </Suspense>
      )}

      {importing && (
        <div className="rounded-xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-4 flex items-center gap-2.5 text-sm text-[#0F766E] dark:text-[#5EEAD4]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Extracting timetable rows…</span>
        </div>
      )}

      {/* Unified import review sheet (VTOP vision / pasted text / OCR / ICS) */}
      {importDraft && (
        <TimetableImportReviewSheet
          draft={importDraft}
          existingCourses={courses}
          classroomCourses={classroomCourses}
          ownerId={profile.ownerId}
          schemaVersion={SCHEMA_VERSION}
          onConfirm={handleConfirmImport}
          onCancel={() => setImportDraft(null)}
        />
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
                    ? 'bg-[#0F766E] text-white'
                    : 'bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] text-[#57534E] dark:text-[#A8A29E]'
                }`}
              >
                {DAY_LABELS[d]}
              </button>
            ))}
          </div>

          {/* Mobile Single-Day Agenda */}
          <div className="md:hidden rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] divide-y divide-[#E5E1D8] dark:divide-[#2E2A25]">
            {slotsByDay[selectedDay].length === 0 ? (
              <div className="p-6 text-center text-xs text-[#78716C] dark:text-[#A8A29E]">
                No classes on {DAY_LABELS[selectedDay]}.
              </div>
            ) : (
              slotsByDay[selectedDay].map(({ course, block }) => (
                <button
                  key={`${course.id}_${block.blockId}`}
                  type="button"
                  onClick={() => setSelectedCourseId(course.id)}
                  className="w-full text-left p-4 flex items-center gap-3 hover:bg-[#F5F3EE] dark:hover:bg-[#292524]"
                >
                  <div
                    className="w-3 h-10 rounded-full shrink-0"
                    style={{ backgroundColor: uiPrefs.courseStylesById[course.id]?.color || course.color }}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9] truncate">
                      {course.code} · {course.name}
                    </div>
                    <div className="text-xs text-[#57534E] dark:text-[#A8A29E] font-mono tabular-nums">
                      {formatTimeWithPref(block.startLocal, uiPrefs.timeFormat)} – {formatTimeWithPref(block.endLocal, uiPrefs.timeFormat)}
                      {course.location ? ` · ${course.location}` : ''}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Desktop 6-Column Coursicle-Inspired Weekly Grid */}
          <div className="hidden md:grid grid-cols-6 gap-3">
            {WORK_DAYS.map((d) => (
              <div
                key={d}
                className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] overflow-hidden flex flex-col"
              >
                <div className="px-3.5 py-2.5 border-b border-[#E5E1D8] dark:border-[#2E2A25] text-xs font-semibold text-[#1C1917] dark:text-[#FAFAF9] flex items-center justify-between">
                  <span>{DAY_LABELS[d]}</span>
                  <span className="font-mono text-[#78716C] dark:text-[#A8A29E]">
                    {slotsByDay[d].length}
                  </span>
                </div>
                <div className="p-2.5 space-y-2 flex-1">
                  {slotsByDay[d].length === 0 ? (
                    <div className="py-8 text-center text-[11px] text-[#78716C] dark:text-[#A8A29E]">
                      Free
                    </div>
                  ) : (
                    slotsByDay[d].map(({ course, block }) => (
                      <button
                        key={`${course.id}_${block.blockId}`}
                        type="button"
                        onClick={() => setSelectedCourseId(course.id)}
                        className="w-full text-left rounded-xl p-2.5 border border-[#E5E1D8] dark:border-[#2E2A25] hover:border-[#0F766E]/50 transition-colors bg-[#F5F3EE] dark:bg-[#131110] space-y-1"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: uiPrefs.courseStylesById[course.id]?.color || course.color }}
                          />
                          <span className="text-xs font-bold text-[#1C1917] dark:text-[#FAFAF9] truncate">
                            {course.code}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#57534E] dark:text-[#A8A29E] line-clamp-2 leading-tight">
                          {course.name}
                        </div>
                        <div className="font-mono text-[10px] tabular-nums text-[#78716C] dark:text-[#A8A29E]">
                          {formatTimeWithPref(block.startLocal, uiPrefs.timeFormat)}–{formatTimeWithPref(block.endLocal, uiPrefs.timeFormat)}
                        </div>
                        {course.location && (
                          <div className="text-[10px] text-[#78716C] dark:text-[#A8A29E] truncate">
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
      )}

      {/* SUBTAB 2: ATTENDANCE & SKIP CALCULATOR (B6) */}
      {subtab === 'attendance' && (
        <div className="space-y-4">
          {/* Overall Summary Strip */}
          <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                Overall Attendance ({profile.attendanceMode === 'semester_total' ? 'Semester-total' : 'To-date'} mode · Target {profile.defaultTargetAttendancePct}%)
              </div>
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-2xl font-bold tabular-nums text-[#1C1917] dark:text-[#FAFAF9]">
                  {overallAttendance.currentPct.toFixed(1)}%
                </span>
                <span className="text-xs text-[#57534E] dark:text-[#A8A29E]">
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
          <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] divide-y divide-[#E5E1D8] dark:divide-[#2E2A25]">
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
                        className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9] hover:underline truncate"
                      >
                        {course.code} · {course.name}
                      </button>
                    </div>
                    <div className="text-xs text-[#78716C] dark:text-[#A8A29E]">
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
            className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-5 space-y-3"
          >
            <h2 className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">Add Exam / Quiz</h2>
            <input
              type="text"
              required
              value={examLabel}
              onChange={(e) => setExamLabel(e.target.value)}
              placeholder="e.g. CS301 Mid-Semester Exam"
              className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
            />
            <select
              value={examCourseId}
              onChange={(e) => setExamCourseId(e.target.value)}
              className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
            >
              <option value="">Link course (optional)</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                type="date"
                required
                value={examDate}
                onChange={(e) => setExamDate(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
              />
              <input
                type="time"
                value={examTime}
                onChange={(e) => setExamTime(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
              />
            </div>
            <input
              type="text"
              value={examRoom}
              onChange={(e) => setExamRoom(e.target.value)}
              placeholder="Exam Hall / Room (e.g. Main Hall A)"
              className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
            />
            <button
              type="submit"
              className="w-full min-h-[44px] rounded-xl bg-[#0F766E] text-white text-sm font-medium hover:bg-[#115E59]"
            >
              Save Exam
            </button>
          </form>

          <div className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] divide-y divide-[#E5E1D8] dark:divide-[#2E2A25]">
            {exams.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#78716C] dark:text-[#A8A29E]">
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
                      <div className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                        {ex.title}
                      </div>
                      <div className="text-xs text-[#57534E] dark:text-[#A8A29E]">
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
                          className="min-h-[36px] px-2.5 rounded-lg border border-[#E5E1D8] dark:border-[#2E2A25] text-xs font-medium text-[#0F766E] dark:text-[#5EEAD4] inline-flex items-center gap-1"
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
                          className="min-h-[36px] px-2.5 rounded-lg border border-[#E5E1D8] dark:border-[#2E2A25] text-xs font-medium text-[#1C1917] dark:text-[#FAFAF9]"
                        >
                          {ex.calendarEventId ? 'Update Alert' : 'Add Cal Alert'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void deleteAcademicEvent(ex.id)}
                        className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#78716C] hover:text-[#B91C1C]"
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
          <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1 max-w-xl">
              <h2 className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                Import College Academic Calendar
              </h2>
              <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                Upload a photo, screenshot, PDF, or .ics file of your semester calendar. Review low-confidence rows and resolve ambiguous years before saving holidays, breaks, exam weeks, fee deadlines, and working-Saturday day-order swaps.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAcademicCalendarImport(true)}
              className="min-h-[44px] px-4 rounded-xl bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59] inline-flex items-center gap-2 shrink-0"
            >
              <FileUp className="w-4 h-4" />
              <span>Import Academic Calendar (Photo / PDF / .ics)</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Semester Bounds + Day-Order Overrides */}
            <div className="lg:col-span-5 space-y-5">
              <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-5 space-y-4">
                <h2 className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">Semester Bounds</h2>
                <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                  Controls the total class occurrences denominator (T) in semester-total attendance calculations.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs text-[#78716C] dark:text-[#A8A29E]">Start Date</label>
                    <input
                      type="date"
                      value={academicTerm.semesterStartDate}
                      onChange={(e) => {
                        if (isValidCalendarDate(e.target.value)) {
                          void updateAcademicTerm({ semesterStartDate: e.target.value });
                        }
                      }}
                      className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-[#78716C] dark:text-[#A8A29E]">End Date</label>
                    <input
                      type="date"
                      value={academicTerm.semesterEndDate}
                      onChange={(e) => {
                        if (isValidCalendarDate(e.target.value)) {
                          void updateAcademicTerm({ semesterEndDate: e.target.value });
                        }
                      }}
                      className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                    />
                  </div>
                </div>
              </div>

              {/* Day-Order Overrides */}
              <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-5 space-y-4">
                <div className="flex items-center gap-2">
                  <Repeat className="w-4 h-4 text-[#0F766E] dark:text-[#5EEAD4]" />
                  <h2 className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                    Day-Order Swaps
                  </h2>
                </div>
                <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                  When a working Saturday (or weekday) follows another weekday&rsquo;s timetable. Honored automatically by Today&rsquo;s timeline and attendance totals.
                </p>
                <form onSubmit={(e) => void handleAddDayOrderOverride(e)} className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="date"
                      required
                      value={overrideDate}
                      onChange={(e) => setOverrideDate(e.target.value)}
                      className="min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                      aria-label="Day-order swap date"
                    />
                    <select
                      value={overrideFollowsDow}
                      onChange={(e) => setOverrideFollowsDow(Number(e.target.value))}
                      className="min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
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
                      className="flex-1 min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                    />
                    <button
                      type="submit"
                      className="min-h-[44px] px-4 rounded-xl bg-[#0F766E] text-white text-xs font-medium hover:bg-[#115E59] shrink-0"
                    >
                      Add Swap
                    </button>
                  </div>
                </form>

                {dayOrderOverrides.length === 0 ? (
                  <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                    No day-order swaps configured yet.
                  </p>
                ) : (
                  <div className="divide-y divide-[#E5E1D8] dark:divide-[#2E2A25]">
                    {dayOrderOverrides
                      .slice()
                      .sort((a, b) => a.dateLocal.localeCompare(b.dateLocal))
                      .map((ov) => (
                        <div key={ov.dateLocal} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                              {ov.dateLocal} · Follows {DAY_LABELS[ov.followsDayOfWeek]}
                            </div>
                            <div className="text-[#57534E] dark:text-[#A8A29E] truncate">{ov.label}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void deleteDayOrderOverride(ov.dateLocal)}
                            className="min-h-[36px] px-2 text-[#B91C1C] dark:text-[#F87171] hover:underline shrink-0"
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
              <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                      Academic Calendar Events ({academicEvents.length})
                    </h2>
                    <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                      Holidays &amp; breaks automatically pause classes and adjust your attendance denominator.
                    </p>
                  </div>
                </div>

                {academicEvents.length === 0 ? (
                  <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                    No academic events yet. Use &ldquo;Import Academic Calendar&rdquo; above to load your semester schedule.
                  </p>
                ) : (
                  <div className="divide-y divide-[#E5E1D8] dark:divide-[#2E2A25]">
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
                                <span className="font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                                  {ev.title}
                                </span>
                                <span className="text-[11px] font-medium text-[#57534E] dark:text-[#A8A29E]">
                                  · {EVENT_TYPE_LABELS[ev.type]}
                                </span>
                                {needsReview && (
                                  <span className="inline-flex items-center gap-1 font-semibold text-[#B45309] dark:text-[#FBBF24]">
                                    <AlertTriangle className="w-3 h-3" />
                                    <span>Needs review</span>
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[#78716C] dark:text-[#A8A29E]">
                                {dateRange}
                                {!ev.allDay && ev.startTimeLocal ? ` · ${formatTimeDisplay(ev.startTimeLocal)}` : ''}
                                {ev.room ? ` · ${ev.room}` : ''}
                              </div>
                              {ev.notes && (
                                <div className="text-[#57534E] dark:text-[#A8A29E]">{ev.notes}</div>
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
                                  className="min-h-[36px] px-2.5 rounded-lg border border-[#B45309]/40 text-[#B45309] dark:text-[#FBBF24] font-semibold inline-flex items-center gap-1"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Confirm</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void deleteAcademicEvent(ev.id)}
                                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#78716C] hover:text-[#B91C1C]"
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
              <div className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-5 space-y-4">
                <h2 className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                  Quick Single-Day Holidays (excluded from attendance &amp; timeline)
                </h2>
                <form onSubmit={(e) => void handleAddHoliday(e)} className="flex flex-wrap gap-2">
                  <input
                    type="date"
                    required
                    value={holidayDate}
                    onChange={(e) => setHolidayDate(e.target.value)}
                    className="min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                  />
                  <input
                    type="text"
                    required
                    value={holidayLabel}
                    onChange={(e) => setHolidayLabel(e.target.value)}
                    placeholder="Holiday name (e.g. Diwali Break)"
                    className="flex-1 min-w-[160px] min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                  />
                  <button
                    type="submit"
                    className="min-h-[44px] px-4 rounded-xl bg-[#0F766E] text-white text-xs font-medium hover:bg-[#115E59]"
                  >
                    Add Holiday
                  </button>
                </form>

                <div className="divide-y divide-[#E5E1D8] dark:divide-[#2E2A25]">
                  {academicEvents
                    .filter((ev) => ev.type === 'holiday' || ev.type === 'break')
                    .sort((a, b) => a.startDate.localeCompare(b.startDate))
                    .map((ev) => (
                      <div key={ev.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                        <div className="min-w-0">
                          <span className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                            {ev.startDate === ev.endDate ? ev.startDate : `${ev.startDate} → ${ev.endDate}`}
                          </span>
                          <span className="mx-2 text-[#78716C]">·</span>
                          <span className="text-[#57534E] dark:text-[#A8A29E]">{ev.title}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void deleteAcademicEvent(ev.id)}
                          className="text-[#B91C1C] hover:underline shrink-0"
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
          <div className="w-full sm:max-w-lg max-h-[90dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E5E1D8] dark:border-[#2E2A25] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="w-3 h-3 rounded-full shrink-0"
                  style={{ backgroundColor: selectedCourse.color }}
                />
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-[#1C1917] dark:text-[#FAFAF9] truncate">
                    {selectedCourse.code} · {selectedCourse.name}
                  </h2>
                  <p className="text-xs text-[#78716C] dark:text-[#A8A29E] truncate">
                    {selectedCourse.professor || 'Professor not set'}
                    {selectedCourse.location ? ` · ${selectedCourse.location}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCourseId(null)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#57534E] dark:text-[#A8A29E]"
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
                  <div className="rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] p-3.5 flex items-center justify-between">
                    <div>
                      <div className="text-xs text-[#78716C] dark:text-[#A8A29E]">Attendance</div>
                      <div className="font-mono text-xl font-bold tabular-nums text-[#1C1917] dark:text-[#FAFAF9]">
                        {s.currentPct.toFixed(1)}%
                      </div>
                      <div className="text-xs text-[#78716C] dark:text-[#A8A29E]">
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
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#0F766E] text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Mic className="w-3.5 h-3.5" />
                  <span>Dictate HW for {selectedCourse.code}</span>
                </button>
                {(selectedCourse.mapsQuery || selectedCourse.location) && (
                  <a
                    data-testid="open-in-maps-link"
                    href={buildMapsUrl(selectedCourse.mapsQuery || selectedCourse.location || '', {
                      campusPrefix: profile.campusMapsPrefix,
                    })}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[40px] px-3.5 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] text-xs font-medium text-[#1C1917] dark:text-[#FAFAF9] inline-flex items-center gap-1.5"
                  >
                    <MapPin className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Open in Maps</span>
                  </a>
                )}
                {selectedCourse.professorEmail && (
                  <button
                    type="button"
                    onClick={() => void handleAddProfessorToWhitelist(selectedCourse.professorEmail!)}
                    className="min-h-[40px] px-3.5 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] text-xs font-medium text-[#1C1917] dark:text-[#FAFAF9] inline-flex items-center gap-1.5"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>Whitelist Prof Email</span>
                  </button>
                )}
              </div>

              {/* Weekly Blocks + Quick Attendance Today */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#57534E] dark:text-[#A8A29E]">
                  Weekly Schedule Blocks
                </div>
                {Object.values(selectedCourse.scheduleBlocksById).map((blk) => (
                  <div
                    key={blk.blockId}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-[#E5E1D8] dark:border-[#2E2A25] text-xs"
                  >
                    <span className="font-mono text-[#1C1917] dark:text-[#FAFAF9]">
                      {DAY_LABELS[blk.dayOfWeek]} · {formatTimeDisplay(blk.startLocal)} – {formatTimeDisplay(blk.endLocal)}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void setAttendanceStatus(selectedCourse.id, blk.blockId, todayLocal, 'attended')}
                        className="px-2 py-1 rounded-md border border-[#E5E1D8] dark:border-[#2E2A25] hover:bg-[#DCFCE7] dark:hover:bg-[#052E16]"
                      >
                        +Attended
                      </button>
                      <button
                        type="button"
                        onClick={() => void setAttendanceStatus(selectedCourse.id, blk.blockId, todayLocal, 'missed')}
                        className="px-2 py-1 rounded-md border border-[#E5E1D8] dark:border-[#2E2A25] hover:bg-[#FEE2E2] dark:hover:bg-[#450A0A]"
                      >
                        +Missed
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Linked Assignments */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#57534E] dark:text-[#A8A29E]">
                  Linked Assignments
                </div>
                {tasks.filter((t) => t.courseId === selectedCourse.id && !t.completed).length === 0 ? (
                  <p className="text-xs text-[#78716C]">No open assignments linked to this course.</p>
                ) : (
                  tasks
                    .filter((t) => t.courseId === selectedCourse.id && !t.completed)
                    .map((t) => (
                      <div key={t.id} className="text-xs text-[#1C1917] dark:text-[#FAFAF9] flex justify-between">
                        <span className="truncate">{t.title}</span>
                        <span className="text-[#78716C] shrink-0 ml-2">
                          {t.dueAtUtc ? formatUtcForDisplay(t.dueAtUtc, profile.timeZone, { includeTime: false }) : 'No due'}
                        </span>
                      </div>
                    ))
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[#E5E1D8] dark:border-[#2E2A25] flex items-center justify-between pb-safe">
              <button
                type="button"
                onClick={() => {
                  void deleteCourse(selectedCourse.id);
                  setSelectedCourseId(null);
                  showToast(`Deleted ${selectedCourse.code}.`);
                }}
                className="min-h-[40px] px-3 rounded-xl text-xs font-medium text-[#B91C1C] dark:text-[#F87171]"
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
                className="min-h-[40px] px-4 rounded-xl bg-[#0F766E] text-white text-xs font-medium"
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
            className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[#E5E1D8] dark:border-[#2E2A25] flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                {editingCourseId ? 'Edit Course' : 'Add Course'}
              </h2>
              <button
                type="button"
                onClick={() => setShowCourseForm(false)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#57534E]"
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
                  className="min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                />
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Course name"
                  className="col-span-2 min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  value={professor}
                  onChange={(e) => setProfessor(e.target.value)}
                  placeholder="Professor name"
                  className="min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                />
                <input
                  type="email"
                  value={professorEmail}
                  onChange={(e) => setProfessorEmail(e.target.value)}
                  placeholder="Professor email (optional)"
                  className="min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Room / Building (Maps query)"
                  className="min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                />
                <input
                  type="number"
                  min={50}
                  max={99}
                  value={targetPct}
                  onChange={(e) => setTargetPct(e.target.value)}
                  placeholder="Target attendance %"
                  className="min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
                />
              </div>

              {classroomCourses.length > 0 && (
                <select
                  value={classroomCourseId}
                  onChange={(e) => setClassroomCourseId(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3"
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
                <span className="text-xs text-[#78716C]">Color:</span>
                {COURSE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-7 h-7 rounded-full border-2 ${
                      color === c ? 'border-[#1C1917] dark:border-white scale-110' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: c }}
                    aria-label={`Select color ${c}`}
                  />
                ))}
              </div>

              {/* Weekly Schedule Blocks */}
              <div className="space-y-2 pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#57534E] dark:text-[#A8A29E]">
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
                    className="text-xs font-medium text-[#0F766E] dark:text-[#5EEAD4]"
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
                      className="min-h-[40px] rounded-lg bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-2 text-xs"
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
                      className="min-h-[40px] rounded-lg bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-2 text-xs"
                    />
                    <input
                      type="time"
                      value={blk.endLocal}
                      onChange={(e) =>
                        setBlocks((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, endLocal: e.target.value } : x))
                        )
                      }
                      className="min-h-[40px] rounded-lg bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-2 text-xs"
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

            <div className="px-5 py-3.5 border-t border-[#E5E1D8] dark:border-[#2E2A25] flex justify-end gap-2 pb-safe">
              <button
                type="button"
                onClick={() => setShowCourseForm(false)}
                className="min-h-[44px] px-4 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] text-sm font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] px-5 rounded-xl bg-[#0F766E] text-white text-sm font-medium hover:bg-[#115E59]"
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
