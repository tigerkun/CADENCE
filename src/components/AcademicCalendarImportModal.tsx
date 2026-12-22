import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  FileUp,
  Loader2,
  Plus,
  Repeat,
  Trash2,
  X,
} from 'lucide-react';
import {
  applyAcademicCalendarMergePlan,
  buildDeterministicAcademicEventId,
  computeAcademicCalendarMergePlan,
} from '../lib/academicImport';
import {
  isValidCalendarDate,
  validateAcademicEventFields,
} from '../lib/dates';
import { prepareFileForAiUpload } from '../lib/imageCompress';
import { useCadence } from '../services/store';
import {
  type AcademicEventType,
} from '../types/cadence';

interface AcademicCalendarImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported?: (summary: {
    eventsSaved: number;
    overridesSaved: number;
    termUpdated: boolean;
  }) => void;
}

interface ReviewEventDraft {
  tempId: string;
  type: AcademicEventType;
  title: string;
  startDate: string; // YYYY-MM-DD or '' if year pending
  endDate: string;
  startMonthDay?: string; // MM-DD if year ambiguous
  endMonthDay?: string;
  allDay: boolean;
  startTimeLocal: string;
  endTimeLocal: string;
  room: string;
  notes: string;
  confidence: 'high' | 'low';
  lowConfidenceFields: string[];
  confirmed: boolean;
}

interface ReviewOverrideDraft {
  tempId: string;
  dateLocal: string;
  monthDay?: string;
  followsDayOfWeek: number;
  label: string;
  confidence: 'high' | 'low';
  lowConfidenceFields: string[];
  confirmed: boolean;
}

interface AcademicCalendarApiResponse {
  semesterStartDate?: string | null;
  semesterEndDate?: string | null;
  semesterStartMonthDay?: string | null;
  semesterEndMonthDay?: string | null;
  yearAmbiguous: boolean;
  detectedYears?: number[];
  yearHint?: string | null;
  events: Array<{
    type: AcademicEventType;
    title: string;
    startDate?: string | null;
    endDate?: string | null;
    startMonthDay?: string | null;
    endMonthDay?: string | null;
    allDay: boolean;
    startTimeLocal?: string | null;
    endTimeLocal?: string | null;
    room?: string | null;
    notes?: string | null;
    confidence: 'high' | 'low';
    lowConfidenceFields?: string[];
  }>;
  dayOrderOverrides: Array<{
    dateLocal?: string | null;
    monthDay?: string | null;
    followsDayOfWeek: number;
    label: string;
    confidence: 'high' | 'low';
    lowConfidenceFields?: string[];
  }>;
}

const EVENT_TYPE_OPTIONS: Array<{ value: AcademicEventType; label: string }> = [
  { value: 'holiday', label: 'Holiday' },
  { value: 'break', label: 'Break / Recess' },
  { value: 'exam_week', label: 'Exam Week' },
  { value: 'exam', label: 'Exam / Assessment' },
  { value: 'admin_deadline', label: 'Fee / Admin Deadline' },
  { value: 'event', label: 'College Event / Fest' },
];

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_DAY_REGEX = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function normalizeMonthDay(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (MONTH_DAY_REGEX.test(trimmed)) return trimmed;
  // Extract MM-DD if YYYY-MM-DD was provided
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed.slice(5);
  return undefined;
}

function applyYearToMonthDay(
  monthDay: string,
  mode: 'single' | 'academic_split',
  primaryYear: number
): string {
  if (!MONTH_DAY_REGEX.test(monthDay)) return '';
  if (mode === 'single') return `${primaryYear}-${monthDay}`;
  const month = Number(monthDay.slice(0, 2));
  // Indian academic year split: Jul–Dec belong to primaryYear, Jan–Jun belong to primaryYear + 1
  const resolvedYear = month >= 7 ? primaryYear : primaryYear + 1;
  return `${resolvedYear}-${monthDay}`;
}

export const AcademicCalendarImportModal: React.FC<AcademicCalendarImportModalProps> = ({
  open,
  onClose,
  onImported,
}) => {
  const {
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    updateAcademicTerm,
    saveAcademicEvent,
    saveDayOrderOverride,
    getServerAuthHeaders,
    showToast,
  } = useCadence();

  const [step, setStep] = useState<'upload' | 'review'>('upload');
  const [sourceKind, setSourceKind] = useState<'photo' | 'pdf' | 'ics'>('photo');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  // Term bounds draft + D8 explicit overwrite opt-in (default unchecked)
  const [termStart, setTermStart] = useState<string>('');
  const [termEnd, setTermEnd] = useState<string>('');
  const [termStartMonthDay, setTermStartMonthDay] = useState<string | undefined>(undefined);
  const [termEndMonthDay, setTermEndMonthDay] = useState<string | undefined>(undefined);
  const [confirmTermUpdate, setConfirmTermUpdate] = useState(false);

  // Never-guess year ambiguity prompt state
  const [yearAmbiguous, setYearAmbiguous] = useState(false);
  const [yearHint, setYearHint] = useState<string | null>(null);
  const [yearMode, setYearMode] = useState<'single' | 'academic_split'>('single');
  const [selectedYear, setSelectedYear] = useState<number>(() => new Date().getFullYear());
  const [yearApplied, setYearApplied] = useState(false);

  // Editable review drafts
  const [events, setEvents] = useState<ReviewEventDraft[]>([]);
  const [overrides, setOverrides] = useState<ReviewOverrideDraft[]>([]);

  const resetAll = () => {
    setStep('upload');
    setBusy(false);
    setSaving(false);
    setErrorMsg(null);
    setWarnings([]);
    setTermStart('');
    setTermEnd('');
    setTermStartMonthDay(undefined);
    setTermEndMonthDay(undefined);
    setConfirmTermUpdate(false);
    setYearAmbiguous(false);
    setYearHint(null);
    setYearApplied(false);
    setEvents([]);
    setOverrides([]);
  };

  const handleClose = () => {
    resetAll();
    onClose();
  };

  const handlePhotoOrPdfUpload = async (file: File) => {
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('File exceeds 5 MB limit (PDFs max 10 pages). Try a compressed photo/screenshot or smaller PDF.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setWarnings([]);
    const detectedSource: 'photo' | 'pdf' = file.type === 'application/pdf' ? 'pdf' : 'photo';
    setSourceKind(detectedSource);

    try {
      const prepared = await prepareFileForAiUpload(file);

      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/ai/import-schedule', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          kind: 'academic_calendar',
          fileBase64: prepared.base64,
          mimeType: prepared.mimeType,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Could not extract academic calendar from that file.');
      }

      const data = (await res.json()) as AcademicCalendarApiResponse;
      const nowStamp = Date.now();

      const nextEvents: ReviewEventDraft[] = (data.events ?? []).map((ev, idx) => {
        const startClean = ev.startDate && isValidCalendarDate(ev.startDate) ? ev.startDate : '';
        const endRaw = ev.endDate && isValidCalendarDate(ev.endDate) ? ev.endDate : '';
        const startMd = normalizeMonthDay(ev.startMonthDay) ?? (startClean ? startClean.slice(5) : undefined);
        const endMd = normalizeMonthDay(ev.endMonthDay) ?? (endRaw ? endRaw.slice(5) : startMd);
        const lowFields = Array.isArray(ev.lowConfidenceFields) ? [...ev.lowConfidenceFields] : [];

        // If Gemini returned an invalid calendar date (C4), clear it & flag low confidence
        if (ev.startDate && !startClean && !lowFields.includes('startDate')) {
          lowFields.push('startDate');
        }
        if (ev.endDate && !endRaw && !lowFields.includes('endDate')) {
          lowFields.push('endDate');
        }

        const isLow = ev.confidence === 'low' || lowFields.length > 0 || !startClean;
        return {
          tempId: `rev_ev_${nowStamp}_${idx}`,
          type: ev.type,
          title: ev.title.trim().slice(0, 200),
          startDate: startClean,
          endDate: endRaw || startClean,
          startMonthDay: startMd,
          endMonthDay: endMd,
          allDay: ev.allDay,
          startTimeLocal: ev.allDay ? '' : (ev.startTimeLocal ?? '09:30'),
          endTimeLocal: ev.allDay ? '' : (ev.endTimeLocal ?? ''),
          room: (ev.room ?? '').slice(0, 100),
          notes: (ev.notes ?? '').slice(0, 2000),
          confidence: isLow ? 'low' : 'high',
          lowConfidenceFields: lowFields,
          confirmed: !isLow,
        };
      });

      const nextOverrides: ReviewOverrideDraft[] = (data.dayOrderOverrides ?? []).map((ov, idx) => {
        const dateClean = ov.dateLocal && isValidCalendarDate(ov.dateLocal) ? ov.dateLocal : '';
        const md = normalizeMonthDay(ov.monthDay) ?? (dateClean ? dateClean.slice(5) : undefined);
        const lowFields = Array.isArray(ov.lowConfidenceFields) ? [...ov.lowConfidenceFields] : [];
        if (ov.dateLocal && !dateClean && !lowFields.includes('dateLocal')) {
          lowFields.push('dateLocal');
        }
        const isLow = ov.confidence === 'low' || lowFields.length > 0 || !dateClean;
        return {
          tempId: `rev_ov_${nowStamp}_${idx}`,
          dateLocal: dateClean,
          monthDay: md,
          followsDayOfWeek: ov.followsDayOfWeek,
          label: ov.label.trim().slice(0, 100),
          confidence: isLow ? 'low' : 'high',
          lowConfidenceFields: lowFields,
          confirmed: !isLow,
        };
      });

      const tStartClean =
        data.semesterStartDate && isValidCalendarDate(data.semesterStartDate)
          ? data.semesterStartDate
          : '';
      const tEndClean =
        data.semesterEndDate && isValidCalendarDate(data.semesterEndDate)
          ? data.semesterEndDate
          : '';

      setTermStart(tStartClean);
      setTermEnd(tEndClean);
      setTermStartMonthDay(normalizeMonthDay(data.semesterStartMonthDay));
      setTermEndMonthDay(normalizeMonthDay(data.semesterEndMonthDay));

      const hasUnresolvedYear =
        Boolean(data.yearAmbiguous) ||
        nextEvents.some((e) => !e.startDate && Boolean(e.startMonthDay)) ||
        nextOverrides.some((o) => !o.dateLocal && Boolean(o.monthDay)) ||
        (!tStartClean && Boolean(data.semesterStartMonthDay));

      setYearAmbiguous(hasUnresolvedYear);
      setYearHint(data.yearHint ?? null);
      if (data.detectedYears && data.detectedYears.length > 0) {
        setSelectedYear(Math.min(...data.detectedYears));
        if (data.detectedYears.length >= 2) {
          setYearMode('academic_split');
        }
      }
      setYearApplied(false);

      setEvents(nextEvents);
      setOverrides(nextOverrides);
      setStep('review');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Academic calendar import failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleIcsUpload = async (file: File) => {
    setBusy(true);
    setErrorMsg(null);
    setWarnings([]);
    setSourceKind('ics');
    try {
      const text = await file.text();
      const { parseIcsCalendarFile } = await import('../lib/ics');
      const parsed = parseIcsCalendarFile(text, profile.timeZone);
      if (parsed.events.length === 0 && parsed.warnings.length > 0) {
        setErrorMsg(parsed.warnings[0]);
        return;
      }
      if (parsed.events.length === 0) {
        setErrorMsg('No calendar events found in that .ics file.');
        return;
      }

      setWarnings(parsed.warnings);
      const nowStamp = Date.now();
      const nextEvents: ReviewEventDraft[] = parsed.events.map((ev, idx) => ({
        tempId: `ics_ev_${nowStamp}_${idx}`,
        type: ev.type,
        title: ev.title.slice(0, 200),
        startDate: ev.startDate,
        endDate: ev.endDate,
        allDay: ev.allDay,
        startTimeLocal: ev.allDay ? '' : (ev.startTimeLocal ?? '09:30'),
        endTimeLocal: ev.allDay ? '' : (ev.endTimeLocal ?? ''),
        room: (ev.room ?? '').slice(0, 100),
        notes: (ev.notes ?? '').slice(0, 2000),
        confidence: ev.confidence,
        lowConfidenceFields: ev.lowConfidenceFields,
        confirmed: ev.confidence === 'high',
      }));

      // Derive suggested term bounds from earliest & latest imported event dates (user can edit/clear)
      const sortedDates = nextEvents.map((e) => e.startDate).filter(isValidCalendarDate).sort();
      const sortedEnds = nextEvents.map((e) => e.endDate).filter(isValidCalendarDate).sort();
      setTermStart(sortedDates[0] ?? academicTerm.semesterStartDate);
      setTermEnd(sortedEnds[sortedEnds.length - 1] ?? academicTerm.semesterEndDate);
      setYearAmbiguous(false);
      setYearHint(null);
      setEvents(nextEvents);
      setOverrides([]);
      setStep('review');
    } catch {
      setErrorMsg('Could not read that .ics file.');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyYear = () => {
    if (selectedYear < 2000 || selectedYear > 2100) return;

    if (!termStart && termStartMonthDay) {
      const resolved = applyYearToMonthDay(termStartMonthDay, yearMode, selectedYear);
      if (isValidCalendarDate(resolved)) setTermStart(resolved);
    }
    if (!termEnd && termEndMonthDay) {
      const resolved = applyYearToMonthDay(termEndMonthDay, yearMode, selectedYear);
      if (isValidCalendarDate(resolved)) setTermEnd(resolved);
    }

    setEvents((prev) =>
      prev.map((ev) => {
        let nextStart = ev.startDate;
        let nextEnd = ev.endDate;
        if (!nextStart && ev.startMonthDay) {
          nextStart = applyYearToMonthDay(ev.startMonthDay, yearMode, selectedYear);
        }
        if (!nextEnd && ev.endMonthDay) {
          nextEnd = applyYearToMonthDay(ev.endMonthDay, yearMode, selectedYear);
        }
        if (!nextEnd && nextStart) nextEnd = nextStart;
        return {
          ...ev,
          startDate: nextStart,
          endDate: nextEnd,
        };
      })
    );

    setOverrides((prev) =>
      prev.map((ov) => {
        if (!ov.dateLocal && ov.monthDay) {
          return {
            ...ov,
            dateLocal: applyYearToMonthDay(ov.monthDay, yearMode, selectedYear),
          };
        }
        return ov;
      })
    );

    setYearApplied(true);
    setYearAmbiguous(false);
  };

  // Validate every row using C3 + C4 rules before allowing save
  const validationState = useMemo(() => {
    const eventErrors = new Map<string, string[]>();
    for (const ev of events) {
      const errs = validateAcademicEventFields({
        title: ev.title,
        startDate: ev.startDate,
        endDate: ev.endDate || ev.startDate,
        allDay: ev.allDay,
        startTimeLocal: ev.allDay ? null : ev.startTimeLocal || null,
        endTimeLocal: ev.allDay ? null : ev.endTimeLocal || null,
        room: ev.room || null,
        notes: ev.notes || null,
      });
      if (errs.length > 0) eventErrors.set(ev.tempId, errs);
    }

    const overrideErrors = new Map<string, string[]>();
    for (const ov of overrides) {
      const errs: string[] = [];
      if (!isValidCalendarDate(ov.dateLocal)) {
        errs.push(`Date "${ov.dateLocal || '(missing)'}" is not a valid calendar date.`);
      }
      if (!ov.label.trim()) errs.push('Label is required.');
      if (ov.label.length > 100) errs.push('Label must be 100 characters or fewer.');
      if (ov.followsDayOfWeek < 0 || ov.followsDayOfWeek > 6) {
        errs.push('Select a valid weekday (Sun–Sat).');
      }
      if (errs.length > 0) overrideErrors.set(ov.tempId, errs);
    }

    const termErrors: string[] = [];
    if (termStart && !isValidCalendarDate(termStart)) {
      termErrors.push(`Semester start "${termStart}" is not a valid calendar date.`);
    }
    if (termEnd && !isValidCalendarDate(termEnd)) {
      termErrors.push(`Semester end "${termEnd}" is not a valid calendar date.`);
    }
    if (termStart && termEnd && isValidCalendarDate(termStart) && isValidCalendarDate(termEnd) && termEnd < termStart) {
      termErrors.push('Semester end date cannot be before start date.');
    }

    return {
      eventErrors,
      overrideErrors,
      termErrors,
      totalErrors: eventErrors.size + overrideErrors.size + termErrors.length,
    };
  }, [events, overrides, termStart, termEnd]);

  const lowConfidenceCount = useMemo(
    () =>
      events.filter((e) => e.confidence === 'low' && !e.confirmed).length +
      overrides.filter((o) => o.confidence === 'low' && !o.confirmed).length,
    [events, overrides]
  );

  // D5 & D8: Live deterministic merge preview against existing Cadence academic events & term bounds
  const mergePlan = useMemo(
    () =>
      computeAcademicCalendarMergePlan({
        ownerId: profile.ownerId,
        incomingEvents: events
          .filter((e) => e.title.trim() && isValidCalendarDate(e.startDate))
          .map((e) => ({
            type: e.type,
            title: e.title,
            startDate: e.startDate,
            endDate: e.endDate || e.startDate,
            allDay: e.allDay,
            startTimeLocal: e.allDay ? undefined : e.startTimeLocal || undefined,
            endTimeLocal: e.allDay ? undefined : e.endTimeLocal || undefined,
            room: e.room || undefined,
            notes: e.notes || undefined,
            source: sourceKind,
            confidence: e.confidence,
            confirmed: e.confirmed,
          })),
        existingEvents: academicEvents,
        incomingOverrides: overrides
          .filter((o) => o.label.trim() && isValidCalendarDate(o.dateLocal))
          .map((o) => ({
            dateLocal: o.dateLocal,
            followsDayOfWeek: o.followsDayOfWeek,
            label: o.label,
            source: sourceKind,
            confidence: o.confidence,
            confirmed: o.confirmed,
          })),
        existingOverrides: dayOrderOverrides,
        proposedTermStart: termStart,
        proposedTermEnd: termEnd,
        currentTerm: academicTerm,
      }),
    [
      profile.ownerId,
      events,
      sourceKind,
      academicEvents,
      overrides,
      dayOrderOverrides,
      termStart,
      termEnd,
      academicTerm,
    ]
  );

  const rowMergeStatusById = useMemo(() => {
    const statusMap = new Map<string, 'new' | 'changed' | 'unchanged'>();
    for (const entry of mergePlan.newEvents) statusMap.set(entry.merged.id, 'new');
    for (const entry of mergePlan.changedEvents) statusMap.set(entry.merged.id, 'changed');
    for (const entry of mergePlan.unchangedEvents) statusMap.set(entry.merged.id, 'unchanged');
    return statusMap;
  }, [mergePlan]);

  const handleSaveAll = async () => {
    if (validationState.totalErrors > 0) {
      setErrorMsg('Please fix the highlighted invalid dates or fields before saving.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const { eventsToSave, overridesToSave, termPatch } = applyAcademicCalendarMergePlan(
        mergePlan,
        { confirmTermUpdate }
      );

      let termUpdated = false;
      if (termPatch) {
        await updateAcademicTerm({
          semesterStartDate: termPatch.semesterStartDate,
          semesterEndDate: termPatch.semesterEndDate,
        });
        termUpdated = true;
      }

      for (const payload of eventsToSave) {
        await saveAcademicEvent(payload);
      }

      for (const payload of overridesToSave) {
        await saveDayOrderOverride(payload);
      }

      const skippedUnchanged = mergePlan.counts.unchangedCount;
      showToast(
        `Saved ${eventsToSave.length} academic event${eventsToSave.length === 1 ? '' : 's'}` +
          (skippedUnchanged > 0 ? ` (${skippedUnchanged} unchanged skipped)` : '') +
          (overridesToSave.length > 0
            ? ` and ${overridesToSave.length} day-order swap${overridesToSave.length === 1 ? '' : 's'}`
            : '') +
          (termUpdated ? ' + updated semester dates.' : '.')
      );
      onImported?.({
        eventsSaved: eventsToSave.length,
        overridesSaved: overridesToSave.length,
        termUpdated,
      });
      handleClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save academic calendar.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const isFieldLow = (fields: string[], fieldName: string, confirmed: boolean) =>
    !confirmed && fields.includes(fieldName);

  const cellHighlight = (flagged: boolean) =>
    flagged
      ? 'border-[#B45309] dark:border-[#FBBF24] bg-[#FEF3C7]/60 dark:bg-[#451A03]/40 text-[#B45309] dark:text-[#FBBF24]'
      : 'border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] text-[#111827] dark:text-[#F1F5F9]';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/55 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="acad-import-title"
    >
      <div className="w-full sm:max-w-3xl max-h-[94dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden">
        {/* Header with explicit Back / Close (B8) */}
        <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-b border-[#E4E7EF] dark:border-[#262B38]">
          <div className="flex items-center gap-2 min-w-0">
            {step === 'review' && (
              <button
                type="button"
                onClick={() => setStep('upload')}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
                aria-label="Back to file picker"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <div className="min-w-0">
              <h2
                id="acad-import-title"
                className="text-base font-semibold text-[#111827] dark:text-[#F1F5F9] truncate"
              >
                {step === 'upload'
                  ? 'Import Academic Calendar'
                  : `Review Academic Calendar (${events.length} events, ${overrides.length} swaps)`}
              </h2>
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] truncate">
                {step === 'upload'
                  ? 'Photo, screenshot, PDF, or .ics · Stored as local Asia/Kolkata dates'
                  : 'Verify amber low-confidence cells before saving'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
            aria-label="Close academic calendar importer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {errorMsg && (
            <div className="rounded-xl bg-[#FEE2E2] dark:bg-[#450A0A] border border-[#B91C1C]/30 px-4 py-3 text-xs text-[#B91C1C] dark:text-[#F87171] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="rounded-xl bg-[#FEF3C7] dark:bg-[#451A03]/60 border border-[#B45309]/30 px-4 py-3 text-xs text-[#B45309] dark:text-[#FBBF24] space-y-1">
              {warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {step === 'upload' && (
            <div className="space-y-4">
              <p className="text-xs text-[#4B5563] dark:text-[#94A3B8] leading-relaxed">
                Upload your college&rsquo;s official semester calendar circular. Cadence extracts term start/end dates, holidays, breaks, exam weeks, individual exams, fee/registration deadlines, college fests, and working-Saturday day-order swaps — and lets you review every cell before saving.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="min-h-[112px] rounded-2xl border-2 border-dashed border-[#CBD5E1] dark:border-[#334155] p-5 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-[#F6F7FA] dark:hover:bg-[#0D0F14] transition-colors">
                  <FileUp className="w-6 h-6 text-[#2563EB] dark:text-[#60A5FA] mb-2" />
                  <span className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                    Upload Photo, Screenshot or PDF
                  </span>
                  <span className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-1">
                    AI OCR · Max 5 MB · PDFs max 10 pages
                  </span>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    disabled={busy}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void handlePhotoOrPdfUpload(f);
                    }}
                  />
                </label>

                <label className="min-h-[112px] rounded-2xl border-2 border-dashed border-[#CBD5E1] dark:border-[#334155] p-5 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-[#F6F7FA] dark:hover:bg-[#0D0F14] transition-colors">
                  <Calendar className="w-6 h-6 text-[#15803D] dark:text-[#34D399] mb-2" />
                  <span className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                    Import .ics Calendar File
                  </span>
                  <span className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-1">
                    Instant local RFC 5545 parser (ical.js)
                  </span>
                  <input
                    type="file"
                    accept=".ics,text/calendar"
                    disabled={busy}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void handleIcsUpload(f);
                    }}
                  />
                </label>
              </div>

              {busy && (
                <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-4 flex items-center gap-3 text-sm text-[#2563EB] dark:text-[#60A5FA]">
                  <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                  <span>Reading academic calendar and flagging uncertain cells…</span>
                </div>
              )}

              <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3.5 text-xs text-[#6B7280] dark:text-[#94A3B8] space-y-1">
                <div className="font-semibold text-[#111827] dark:text-[#F1F5F9]">
                  What gets checked automatically:
                </div>
                <p>• Missing or ambiguous years are never guessed — Cadence asks you in the review sheet.</p>
                <p>• Date-only holidays and breaks stay exact local dates (Asia/Kolkata) with no timezone drift.</p>
                <p>• Impossible dates (like Feb 31) and time overlaps are blocked before saving.</p>
              </div>
            </div>
          )}

          {step === 'review' && (
            <div className="space-y-5">
              {/* Never-Guess Year Ambiguity Banner */}
              {(yearAmbiguous ||
                events.some((e) => !e.startDate && Boolean(e.startMonthDay)) ||
                overrides.some((o) => !o.dateLocal && Boolean(o.monthDay))) && (
                <section className="rounded-2xl bg-[#FEF3C7] dark:bg-[#451A03]/60 border border-[#B45309]/40 p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-[#B45309] dark:text-[#FBBF24] shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <h3 className="text-sm font-semibold text-[#B45309] dark:text-[#FBBF24]">
                        Confirm the Academic Year (Never Guessed)
                      </h3>
                      <p className="text-xs text-[#92400E] dark:text-[#FDE68A]">
                        {yearHint ||
                          'The uploaded calendar did not clearly print the 4-digit year for every row. Choose the exact year below to fill missing dates.'}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-end gap-2.5">
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-[#B45309] dark:text-[#FBBF24]">
                        Year Rule
                      </label>
                      <select
                        value={yearMode}
                        onChange={(e) => setYearMode(e.target.value as 'single' | 'academic_split')}
                        className="min-h-[44px] rounded-xl bg-white dark:bg-[#0D0F14] border border-[#B45309]/40 px-3 text-[#111827] dark:text-[#F1F5F9]"
                      >
                        <option value="single">Single calendar year (e.g. all in {selectedYear})</option>
                        <option value="academic_split">
                          Academic year split (Jul–Dec {selectedYear}, Jan–Jun {selectedYear + 1})
                        </option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-[#B45309] dark:text-[#FBBF24]">
                        Start Year
                      </label>
                      <input
                        type="number"
                        min={2020}
                        max={2035}
                        value={selectedYear}
                        onChange={(e) => setSelectedYear(Number(e.target.value) || new Date().getFullYear())}
                        className="w-28 min-h-[44px] rounded-xl bg-white dark:bg-[#0D0F14] border border-[#B45309]/40 px-3 font-mono text-[#111827] dark:text-[#F1F5F9]"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleApplyYear}
                      className="min-h-[44px] px-4 rounded-xl bg-[#B45309] text-white text-xs font-semibold hover:bg-[#92400E]"
                    >
                      Apply Year to Missing Dates
                    </button>
                  </div>
                </section>
              )}

              {yearApplied && (
                <div className="rounded-xl bg-[#DCFCE7] dark:bg-[#052E16] px-3.5 py-2.5 text-xs text-[#15803D] dark:text-[#34D399] flex items-center gap-2">
                  <Check className="w-4 h-4 shrink-0" />
                  <span>Applied year to unresolved dates. Double-check any December/January transitions below.</span>
                </div>
              )}

              {/* Low-Confidence Legend */}
              {lowConfidenceCount > 0 && (
                <div className="rounded-xl bg-[#FEF3C7]/60 dark:bg-[#451A03]/40 border border-[#B45309]/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#B45309] dark:text-[#FBBF24]">
                  <span>
                    {lowConfidenceCount} row{lowConfidenceCount === 1 ? '' : 's'} flagged in amber for review. Unconfirmed low-confidence rows stay local and are never synced to Google Calendar until confirmed.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEvents((prev) => prev.map((e) => ({ ...e, confirmed: true })));
                      setOverrides((prev) => prev.map((o) => ({ ...o, confirmed: true })));
                    }}
                    className="min-h-[44px] px-3 rounded-lg bg-[#B45309] text-white font-medium shrink-0"
                  >
                    Confirm All Reviewed
                  </button>
                </div>
              )}

              {/* D5: Idempotent Merge Diff Summary */}
              <section className="rounded-2xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-3 text-[#4B5563] dark:text-[#94A3B8]">
                  <span className="font-semibold text-[#111827] dark:text-[#F1F5F9]">Merge preview</span>
                  <span className="font-mono tabular-nums text-[#15803D] dark:text-[#34D399]">
                    +{mergePlan.counts.newCount} new
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[#2563EB] dark:text-[#60A5FA]">
                    {mergePlan.counts.changedCount} updated
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {mergePlan.counts.unchangedCount} unchanged
                  </span>
                  {mergePlan.counts.missingFromFileCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {mergePlan.counts.missingFromFileCount} existing kept
                      </span>
                    </>
                  )}
                </div>
                <span className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                  Existing events not in this file are never auto-deleted.
                </span>
              </section>

              {/* 1. Semester Bounds (D8: Explicit opt-in before overwriting existing term dates) */}
              <section className="rounded-2xl border border-[#E4E7EF] dark:border-[#262B38] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                    Semester Bounds
                  </h3>
                  <span className="text-xs font-mono tabular-nums text-[#6B7280] dark:text-[#94A3B8]">
                    Current: {academicTerm.semesterStartDate} → {academicTerm.semesterEndDate}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                      Proposed Start Date {termStartMonthDay && !termStart ? `(detected ${termStartMonthDay})` : ''}
                    </label>
                    <input
                      type="date"
                      value={termStart}
                      onChange={(e) => setTermStart(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                      Proposed End Date {termEndMonthDay && !termEnd ? `(detected ${termEndMonthDay})` : ''}
                    </label>
                    <input
                      type="date"
                      value={termEnd}
                      onChange={(e) => setTermEnd(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                    />
                  </div>
                </div>
                {mergePlan.termBoundsProposal.hasProposedBounds && (
                  <label className="flex items-start gap-2.5 rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmTermUpdate}
                      onChange={(e) => setConfirmTermUpdate(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded accent-[#2563EB]"
                    />
                    <span className="text-xs text-[#111827] dark:text-[#F1F5F9]">
                      {mergePlan.termBoundsProposal.hasChange ? (
                        <>
                          Also overwrite my semester dates from{' '}
                          <span className="font-mono">
                            {mergePlan.termBoundsProposal.currentStart} → {mergePlan.termBoundsProposal.currentEnd}
                          </span>{' '}
                          to{' '}
                          <span className="font-mono font-semibold">
                            {mergePlan.termBoundsProposal.proposedStart} → {mergePlan.termBoundsProposal.proposedEnd}
                          </span>
                          .
                        </>
                      ) : (
                        <>Proposed semester dates already match your current term.</>
                      )}
                    </span>
                  </label>
                )}
                {validationState.termErrors.length > 0 && (
                  <p className="text-xs text-[#B91C1C] dark:text-[#F87171]">
                    {validationState.termErrors.join(' ')}
                  </p>
                )}
              </section>

              {/* 2. Extracted Academic Events */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                    Academic Events ({events.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      setEvents((prev) => [
                        ...prev,
                        {
                          tempId: `manual_ev_${Date.now()}`,
                          type: 'holiday',
                          title: '',
                          startDate: academicTerm.semesterStartDate,
                          endDate: academicTerm.semesterStartDate,
                          allDay: true,
                          startTimeLocal: '',
                          endTimeLocal: '',
                          room: '',
                          notes: '',
                          confidence: 'high',
                          lowConfidenceFields: [],
                          confirmed: true,
                        },
                      ])
                    }
                    className="min-h-[40px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Event Row</span>
                  </button>
                </div>

                {events.length === 0 ? (
                  <div className="rounded-xl border border-[#E4E7EF] dark:border-[#262B38] p-5 text-center text-xs text-[#6B7280] dark:text-[#94A3B8]">
                    No academic events extracted. You can add rows manually above.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {events.map((ev, idx) => {
                      const rowErrs = validationState.eventErrors.get(ev.tempId) ?? [];
                      const needsReview = ev.confidence === 'low' && !ev.confirmed;
                      const updateRow = (patch: Partial<ReviewEventDraft>) => {
                        setEvents((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, ...patch, confirmed: true }
                              : item
                          )
                        );
                      };
                      return (
                        <div
                          key={ev.tempId}
                          className={`rounded-2xl border p-3.5 space-y-3 ${
                            rowErrs.length > 0
                              ? 'border-[#B91C1C] bg-[#FEE2E2]/30 dark:bg-[#450A0A]/25'
                              : needsReview
                              ? 'border-[#B45309]/60 bg-[#FEF3C7]/40 dark:bg-[#451A03]/30'
                              : 'border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#161922]'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-mono text-[#6B7280]">#{idx + 1}</span>
                              {(() => {
                                if (!ev.title.trim() || !isValidCalendarDate(ev.startDate)) return null;
                                const detId = buildDeterministicAcademicEventId({
                                  type: ev.type,
                                  startDate: ev.startDate,
                                  endDate: ev.endDate || ev.startDate,
                                  title: ev.title,
                                });
                                const st = rowMergeStatusById.get(detId);
                                if (st === 'unchanged') {
                                  return (
                                    <span className="text-[11px] font-medium text-[#6B7280] dark:text-[#94A3B8]">
                                      · Unchanged
                                    </span>
                                  );
                                }
                                if (st === 'changed') {
                                  return (
                                    <span className="text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA]">
                                      · Updates existing
                                    </span>
                                  );
                                }
                                if (st === 'new') {
                                  return (
                                    <span className="text-[11px] font-medium text-[#15803D] dark:text-[#34D399]">
                                      · New
                                    </span>
                                  );
                                }
                                return null;
                              })()}
                              {needsReview && (
                                <span className="text-xs font-semibold text-[#B45309] dark:text-[#FBBF24]">
                                  Low confidence — check highlighted fields
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              {needsReview && (
                                <button
                                  type="button"
                                  onClick={() => updateRow({ confirmed: true })}
                                  className="min-h-[44px] px-2.5 rounded-lg bg-[#B45309] text-white text-xs font-medium inline-flex items-center gap-1"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Confirm</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setEvents((prev) => prev.filter((_, i) => i !== idx))}
                                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[#B91C1C] hover:bg-[#FEE2E2] dark:hover:bg-[#450A0A]"
                                aria-label="Remove event row"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                            <div className="sm:col-span-4 space-y-1">
                              <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">Type</label>
                              <select
                                value={ev.type}
                                onChange={(e) =>
                                  updateRow({ type: e.target.value as AcademicEventType })
                                }
                                className={`w-full min-h-[44px] rounded-xl border px-3 text-sm ${cellHighlight(
                                  isFieldLow(ev.lowConfidenceFields, 'type', ev.confirmed)
                                )}`}
                              >
                                {EVENT_TYPE_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="sm:col-span-8 space-y-1">
                              <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                Title (plain text, max 200)
                              </label>
                              <input
                                type="text"
                                maxLength={200}
                                value={ev.title}
                                onChange={(e) => updateRow({ title: e.target.value })}
                                placeholder="e.g. Diwali Break or Mid-Sem Exam Week"
                                className={`w-full min-h-[44px] rounded-xl border px-3 text-sm ${cellHighlight(
                                  isFieldLow(ev.lowConfidenceFields, 'title', ev.confirmed)
                                )}`}
                              />
                            </div>

                            <div className="sm:col-span-4 space-y-1">
                              <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                Start Date {ev.startMonthDay && !ev.startDate ? `(${ev.startMonthDay})` : ''}
                              </label>
                              <input
                                type="date"
                                value={ev.startDate}
                                onChange={(e) =>
                                  updateRow({
                                    startDate: e.target.value,
                                    endDate:
                                      !ev.endDate || ev.endDate < e.target.value
                                        ? e.target.value
                                        : ev.endDate,
                                  })
                                }
                                className={`w-full min-h-[44px] rounded-xl border px-3 text-sm font-mono ${cellHighlight(
                                  isFieldLow(ev.lowConfidenceFields, 'startDate', ev.confirmed) ||
                                    !isValidCalendarDate(ev.startDate)
                                )}`}
                              />
                            </div>

                            <div className="sm:col-span-4 space-y-1">
                              <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                End Date (inclusive)
                              </label>
                              <input
                                type="date"
                                value={ev.endDate}
                                onChange={(e) => updateRow({ endDate: e.target.value })}
                                className={`w-full min-h-[44px] rounded-xl border px-3 text-sm font-mono ${cellHighlight(
                                  isFieldLow(ev.lowConfidenceFields, 'endDate', ev.confirmed) ||
                                    !isValidCalendarDate(ev.endDate)
                                )}`}
                              />
                            </div>

                            <div className="sm:col-span-4 flex items-end pb-1">
                              <label className="min-h-[44px] w-full flex items-center gap-2 px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={ev.allDay}
                                  onChange={(e) =>
                                    updateRow({
                                      allDay: e.target.checked,
                                      startTimeLocal: e.target.checked ? '' : ev.startTimeLocal || '09:30',
                                      endTimeLocal: e.target.checked ? '' : ev.endTimeLocal,
                                    })
                                  }
                                  className="w-4 h-4 accent-[#2563EB]"
                                />
                                <span>All-day event</span>
                              </label>
                            </div>

                            {!ev.allDay && (
                              <>
                                <div className="sm:col-span-4 space-y-1">
                                  <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                    Start Time (required)
                                  </label>
                                  <input
                                    type="time"
                                    value={ev.startTimeLocal}
                                    onChange={(e) => updateRow({ startTimeLocal: e.target.value })}
                                    className={`w-full min-h-[44px] rounded-xl border px-3 text-sm font-mono ${cellHighlight(
                                      isFieldLow(ev.lowConfidenceFields, 'startTimeLocal', ev.confirmed)
                                    )}`}
                                  />
                                </div>
                                <div className="sm:col-span-4 space-y-1">
                                  <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                    End Time (optional)
                                  </label>
                                  <input
                                    type="time"
                                    value={ev.endTimeLocal}
                                    onChange={(e) => updateRow({ endTimeLocal: e.target.value })}
                                    className={`w-full min-h-[44px] rounded-xl border px-3 text-sm font-mono ${cellHighlight(
                                      isFieldLow(ev.lowConfidenceFields, 'endTimeLocal', ev.confirmed)
                                    )}`}
                                  />
                                </div>
                                <div className="sm:col-span-4 space-y-1">
                                  <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                    Room / Hall (max 100)
                                  </label>
                                  <input
                                    type="text"
                                    maxLength={100}
                                    value={ev.room}
                                    onChange={(e) => updateRow({ room: e.target.value })}
                                    placeholder="Optional room"
                                    className={`w-full min-h-[44px] rounded-xl border px-3 text-sm ${cellHighlight(
                                      isFieldLow(ev.lowConfidenceFields, 'room', ev.confirmed)
                                    )}`}
                                  />
                                </div>
                              </>
                            )}

                            <div className="sm:col-span-12 space-y-1">
                              <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                Notes (optional)
                              </label>
                              <input
                                type="text"
                                maxLength={2000}
                                value={ev.notes}
                                onChange={(e) => updateRow({ notes: e.target.value })}
                                placeholder="Additional circular details"
                                className="w-full min-h-[44px] rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] px-3 text-sm text-[#111827] dark:text-[#F1F5F9]"
                              />
                            </div>
                          </div>

                          {rowErrs.length > 0 && (
                            <div className="text-xs text-[#B91C1C] dark:text-[#F87171] space-y-0.5">
                              {rowErrs.map((msg, eIdx) => (
                                <div key={eIdx}>• {msg}</div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* 3. Day-Order Overrides (e.g. Working Saturday follows Wednesday) */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-1.5">
                    <Repeat className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
                    <span>Day-Order Swaps ({overrides.length})</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      setOverrides((prev) => [
                        ...prev,
                        {
                          tempId: `manual_ov_${Date.now()}`,
                          dateLocal: academicTerm.semesterStartDate,
                          followsDayOfWeek: 3,
                          label: 'Working Saturday follows Wednesday',
                          confidence: 'high',
                          lowConfidenceFields: [],
                          confirmed: true,
                        },
                      ])
                    }
                    className="min-h-[40px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Swap</span>
                  </button>
                </div>

                {overrides.length === 0 ? (
                  <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                    No working-Saturday or day-order swaps detected in this document.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {overrides.map((ov, idx) => {
                      const rowErrs = validationState.overrideErrors.get(ov.tempId) ?? [];
                      const needsReview = ov.confidence === 'low' && !ov.confirmed;
                      const updateOv = (patch: Partial<ReviewOverrideDraft>) => {
                        setOverrides((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, ...patch, confirmed: true } : item
                          )
                        );
                      };
                      return (
                        <div
                          key={ov.tempId}
                          className={`rounded-2xl border p-3.5 space-y-2.5 ${
                            rowErrs.length > 0
                              ? 'border-[#B91C1C] bg-[#FEE2E2]/30 dark:bg-[#450A0A]/25'
                              : needsReview
                              ? 'border-[#B45309]/60 bg-[#FEF3C7]/40 dark:bg-[#451A03]/30'
                              : 'border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#161922]'
                          }`}
                        >
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                            <div className="sm:col-span-3 space-y-1">
                              <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                Date {ov.monthDay && !ov.dateLocal ? `(${ov.monthDay})` : ''}
                              </label>
                              <input
                                type="date"
                                value={ov.dateLocal}
                                onChange={(e) => updateOv({ dateLocal: e.target.value })}
                                className={`w-full min-h-[44px] rounded-xl border px-3 text-sm font-mono ${cellHighlight(
                                  isFieldLow(ov.lowConfidenceFields, 'dateLocal', ov.confirmed) ||
                                    !isValidCalendarDate(ov.dateLocal)
                                )}`}
                              />
                            </div>
                            <div className="sm:col-span-3 space-y-1">
                              <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                Follows Timetable Of
                              </label>
                              <select
                                value={ov.followsDayOfWeek}
                                onChange={(e) =>
                                  updateOv({ followsDayOfWeek: Number(e.target.value) })
                                }
                                className={`w-full min-h-[44px] rounded-xl border px-3 text-sm ${cellHighlight(
                                  isFieldLow(ov.lowConfidenceFields, 'followsDayOfWeek', ov.confirmed)
                                )}`}
                              >
                                {DAY_NAMES.map((dn, dIdx) => (
                                  <option key={dn} value={dIdx}>
                                    {dn}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="sm:col-span-5 space-y-1">
                              <label className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                                Label (max 100)
                              </label>
                              <input
                                type="text"
                                maxLength={100}
                                value={ov.label}
                                onChange={(e) => updateOv({ label: e.target.value })}
                                placeholder="Working Saturday follows Wednesday"
                                className={`w-full min-h-[44px] rounded-xl border px-3 text-sm ${cellHighlight(
                                  isFieldLow(ov.lowConfidenceFields, 'label', ov.confirmed)
                                )}`}
                              />
                            </div>
                            <div className="sm:col-span-1 flex justify-end">
                              <button
                                type="button"
                                onClick={() =>
                                  setOverrides((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#B91C1C] hover:bg-[#FEE2E2] dark:hover:bg-[#450A0A]"
                                aria-label="Remove day-order swap"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                          {rowErrs.length > 0 && (
                            <div className="text-xs text-[#B91C1C] dark:text-[#F87171]">
                              {rowErrs.join(' ')}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] pb-safe flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[44px] px-4 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-sm font-medium text-[#4B5563] dark:text-[#94A3B8]"
          >
            Cancel
          </button>

          {step === 'review' && (
            <button
              type="button"
              disabled={
                saving ||
                validationState.totalErrors > 0 ||
                (mergePlan.counts.newCount === 0 &&
                  mergePlan.counts.changedCount === 0 &&
                  mergePlan.overridesToUpsert.length === 0 &&
                  !(confirmTermUpdate && mergePlan.termBoundsProposal.hasProposedBounds))
              }
              onClick={() => void handleSaveAll()}
              className="min-h-[44px] px-5 rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8] disabled:opacity-50 inline-flex items-center gap-2"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Saving…</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  <span>
                    Save {mergePlan.counts.newCount + mergePlan.counts.changedCount} Change
                    {mergePlan.counts.newCount + mergePlan.counts.changedCount === 1 ? '' : 's'}
                    {mergePlan.overridesToUpsert.length > 0
                      ? ` + ${mergePlan.overridesToUpsert.length} Swap${mergePlan.overridesToUpsert.length === 1 ? '' : 's'}`
                      : ''}
                    {confirmTermUpdate && mergePlan.termBoundsProposal.hasChange ? ' + Term' : ''}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
