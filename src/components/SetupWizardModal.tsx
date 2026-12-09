import React, { useEffect, useState } from 'react';
import { Calendar, Check, ChevronRight, FileUp, Loader2, Sparkles, Utensils, X } from 'lucide-react';
import { prepareFileForAiUpload } from '../lib/imageCompress';
import {
  postProcessVtopTimetable,
  type VtopClassBlock,
  type VtopCourseInfo,
  type VtopTimetableDraft,
  type VtopTimetableRaw,
} from '../lib/vtopTimetable';
import { TimetableImportReviewSheet } from './TimetableImportReviewSheet';
import { useCadence } from '../services/store';
import { SCHEMA_VERSION, type Course, type MealType } from '../types/cadence';
import { AcademicCalendarImportModal } from './AcademicCalendarImportModal';
import { GoogleSignInButton } from './GoogleSignInButton';

interface SetupWizardModalProps {
  open: boolean;
  onClose: () => void;
}

export const SetupWizardModal: React.FC<SetupWizardModalProps> = ({ open, onClose }) => {
  const {
    profile,
    academicTerm,
    messSchedule,
    courses,
    classroomCourses,
    user,
    isSigningIn,
    signInWithGoogle,
    updateProfile,
    updateAcademicTerm,
    saveCourse,
    saveMessSchedule,
    saveClassroomSelection,
    loadSampleWeek,
    clearSampleData,
    getServerAuthHeaders,
    showToast,
  } = useCadence();

  const [step, setStep] = useState(1);
  const [semesterStart, setSemesterStart] = useState(academicTerm.semesterStartDate);
  const [semesterEnd, setSemesterEnd] = useState(academicTerm.semesterEndDate);
  const [walkMins, setWalkMins] = useState(profile.walkTimeMinutes);
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importDraft, setImportDraft] = useState<VtopTimetableDraft | null>(null);
  const [showAcademicCalendarImport, setShowAcademicCalendarImport] = useState(false);

  useEffect(() => {
    setSemesterStart(academicTerm.semesterStartDate);
    setSemesterEnd(academicTerm.semesterEndDate);
  }, [academicTerm.semesterStartDate, academicTerm.semesterEndDate]);

  if (!open) return null;

  const finishWizard = async () => {
    await updateAcademicTerm({ semesterStartDate: semesterStart, semesterEndDate: semesterEnd });
    await updateProfile({ walkTimeMinutes: walkMins, onboardingCompleted: true });
    onClose();
  };

  /** ICS events → unified draft (review sheet decides what gets saved). */
  const icsToDraft = (
    parsed: Array<{ summary: string; location?: string; dayOfWeek: number; startLocal: string; endLocal: string }>
  ): VtopTimetableDraft => {
    const courseMap = new Map<string, VtopCourseInfo>();
    const blocks: VtopClassBlock[] = [];
    parsed.forEach((ev, idx) => {
      const code = ev.summary.split(/[\s:-]+/)[0]?.slice(0, 8).toUpperCase() || `CLS${idx + 1}`;
      if (!courseMap.has(code)) {
        courseMap.set(code, { code, title: ev.summary.trim(), slots: [] });
      }
      blocks.push({
        courseCode: code,
        blockType: 'theory',
        venue: ev.location?.trim() || undefined,
        dayOfWeek: ev.dayOfWeek,
        startLocal: ev.startLocal,
        endLocal: ev.endLocal,
        confidence: 'high',
        lowConfidenceFields: [],
      });
    });
    return { courses: Array.from(courseMap.values()), blocks, warnings: [] };
  };

  const handleIcsUpload = async (file: File) => {
    setImporting(true);
    setImportStatus(null);
    try {
      const text = await file.text();
      const { parseIcsTimetable } = await import('../lib/ics');
      const parsed = parseIcsTimetable(text, profile.timeZone);
      if (parsed.length === 0) {
        setImportStatus('No weekly class events found in that .ics file.');
        return;
      }
      setImportDraft(icsToDraft(parsed));
    } catch {
      setImportStatus('Could not parse that .ics file.');
    } finally {
      setImporting(false);
    }
  };

  const handleConfirmImportDraft = async (args: {
    courses: Course[];
    newCourseCount: number;
    blocksAdded: number;
    preselectedClassroomIds: string[];
  }) => {
    for (const c of args.courses) {
      await saveCourse(c);
    }
    if (args.preselectedClassroomIds.length > 0) {
      const existing = new Set(profile.selectedClassroomCourseIds ?? []);
      const merged = Array.from(new Set([...Array.from(existing), ...args.preselectedClassroomIds]));
      await saveClassroomSelection(merged, profile.excludedClassroomCourseIds ?? [], true);
    }
    setImportDraft(null);
    setImportStatus(`Imported ${args.newCourseCount} courses (${args.blocksAdded} class blocks).`);
    showToast(`Imported ${args.newCourseCount} courses.`);
  };

  const handlePhotoImport = async (kind: 'timetable' | 'mess', file: File) => {
    setImporting(true);
    setImportStatus(null);
    try {
      const prepared = await prepareFileForAiUpload(file);
      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/ai/import-schedule', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          kind: kind === 'timetable' ? 'vtop_timetable' : 'mess',
          fileBase64: prepared.base64,
          mimeType: prepared.mimeType,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Import failed.');
      }

      if (kind === 'timetable') {
        const raw = (await res.json()) as VtopTimetableRaw;
        const draft = postProcessVtopTimetable(raw);
        if (draft.courses.length === 0 && draft.blocks.length === 0) {
          setImportStatus('No courses or class blocks found in that file.');
          return;
        }
        setImportDraft(draft);
      } else {
        const data = (await res.json()) as {
          rows: Array<{
            dayOfWeek: number;
            type: MealType;
            startLocal: string;
            endLocal: string;
            items: string[];
            proteinGrams?: number;
          }>;
        };
        const nextDays = { ...messSchedule.days };
        for (const r of data.rows) {
          const k = `w0_d${r.dayOfWeek}`;
          const existing = nextDays[k] ?? [];
          nextDays[k] = [
            ...existing.filter((m) => m.type !== r.type),
            {
              type: r.type,
              startLocal: r.startLocal,
              endLocal: r.endLocal,
              items: r.items,
              proteinGrams: r.proteinGrams ?? 18,
              reminderEnabled: true,
              reminderMinutesBefore: 15,
            },
          ];
        }
        await saveMessSchedule({ ...messSchedule, days: nextDays, isSample: false });
        setImportStatus(`Imported ${data.rows.length} mess meal rows.`);
      }
    } catch (err) {
      setImportStatus(err instanceof Error ? err.message : 'Photo import failed.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wizard-title"
    >
      <div className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5E1D8] dark:border-[#2E2A25]">
          <div>
            <h2 id="wizard-title" className="text-lg font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
              Set up Cadence · Step {step} of 4
            </h2>
            <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
              Skip any step and configure later in Timetable or Life
            </p>
          </div>
          <button
            type="button"
            onClick={() => void finishWizard()}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#57534E] dark:text-[#A8A29E] hover:bg-[#ECE9E2] dark:hover:bg-[#292524]"
            aria-label="Close setup wizard"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {step === 1 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                <Calendar className="w-4 h-4 text-[#0F766E] dark:text-[#5EEAD4]" />
                <span>Academic Term & Starter Data</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs text-[#78716C] dark:text-[#A8A29E]">Semester Start</label>
                  <input
                    type="date"
                    value={semesterStart}
                    onChange={(e) => setSemesterStart(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3 text-[#1C1917] dark:text-[#FAFAF9]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[#78716C] dark:text-[#A8A29E]">Semester End</label>
                  <input
                    type="date"
                    value={semesterEnd}
                    onChange={(e) => setSemesterEnd(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3 text-[#1C1917] dark:text-[#FAFAF9]"
                  />
                </div>
              </div>

              <div className="rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] p-3.5 space-y-2.5">
                <div className="text-xs font-medium text-[#1C1917] dark:text-[#FAFAF9]">
                  Have your college&rsquo;s academic calendar?
                </div>
                <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                  Import a photo, screenshot, PDF, or .ics file to automatically extract term dates, holidays, exam weeks, fee deadlines, and working-Saturday day-order swaps.
                </p>
                <button
                  type="button"
                  onClick={() => setShowAcademicCalendarImport(true)}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[#0F766E]/40 bg-white dark:bg-[#1C1917] text-xs font-semibold text-[#0F766E] dark:text-[#5EEAD4] hover:bg-[#F0FDFA] dark:hover:bg-[#134E4A]/40 inline-flex items-center gap-1.5"
                >
                  <FileUp className="w-4 h-4" />
                  <span>Import Academic Calendar (Photo / PDF / .ics)</span>
                </button>
              </div>

              <div className="rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] p-3.5 space-y-2.5">
                <div className="text-xs font-medium text-[#1C1917] dark:text-[#FAFAF9]">
                  Explore with realistic Indian college sample data?
                </div>
                <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                  Sample items are clearly tagged and never written to your Google Calendar. Clear them anytime in one tap.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void loadSampleWeek()}
                    className="min-h-[44px] px-3.5 rounded-xl bg-[#0F766E] text-white text-xs font-medium hover:bg-[#115E59] inline-flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Load Sample College Week</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void clearSampleData()}
                    className="min-h-[44px] px-3.5 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] text-xs font-medium text-[#57534E] dark:text-[#A8A29E] hover:bg-white dark:hover:bg-[#292524]"
                  >
                    Start Empty
                  </button>
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                <FileUp className="w-4 h-4 text-[#0F766E] dark:text-[#5EEAD4]" />
                <span>Import Timetable (Photo/PDF or .ics)</span>
              </div>
              <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                Snap a photo of your college timetable PDF/poster or upload an .ics file exported from your university portal.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="min-h-[56px] rounded-xl border border-dashed border-[#D6D3D1] dark:border-[#44403C] p-3.5 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-[#F5F3EE] dark:hover:bg-[#131110]">
                  <span className="text-sm font-medium text-[#1C1917] dark:text-[#FAFAF9]">
                    Upload Photo / PDF
                  </span>
                  <span className="text-xs text-[#78716C] dark:text-[#A8A29E]">AI OCR with review flags</span>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handlePhotoImport('timetable', f);
                    }}
                  />
                </label>

                <label className="min-h-[56px] rounded-xl border border-dashed border-[#D6D3D1] dark:border-[#44403C] p-3.5 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-[#F5F3EE] dark:hover:bg-[#131110]">
                  <span className="text-sm font-medium text-[#1C1917] dark:text-[#FAFAF9]">
                    Import .ics File
                  </span>
                  <span className="text-xs text-[#78716C] dark:text-[#A8A29E]">Instant local parser</span>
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
              </div>

              {importing && (
                <div className="flex items-center gap-2 text-xs text-[#0F766E] dark:text-[#5EEAD4]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Parsing timetable…</span>
                </div>
              )}
              {importStatus && <p className="text-xs text-[#15803D] dark:text-[#34D399]">{importStatus}</p>}
              {importDraft && (
                <TimetableImportReviewSheet
                  draft={importDraft}
                  existingCourses={courses}
                  classroomCourses={classroomCourses}
                  ownerId={profile.ownerId}
                  schemaVersion={SCHEMA_VERSION}
                  onConfirm={handleConfirmImportDraft}
                  onCancel={() => setImportDraft(null)}
                />
              )}
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                <Utensils className="w-4 h-4 text-[#15803D] dark:text-[#34D399]" />
                <span>Hostel Mess Menu</span>
              </div>
              <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                Upload a photo/PDF of your hostel mess chart, or keep the built-in 2-week rotating menu and edit meals anytime in Gym &amp; Mess.
              </p>
              <label className="min-h-[56px] rounded-xl border border-dashed border-[#D6D3D1] dark:border-[#44403C] p-4 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-[#F5F3EE] dark:hover:bg-[#131110]">
                <span className="text-sm font-medium text-[#1C1917] dark:text-[#FAFAF9]">
                  Upload Mess Menu Photo / PDF
                </span>
                <span className="text-xs text-[#78716C] dark:text-[#A8A29E]">Extracts Breakfast, Lunch, Snacks &amp; Dinner</span>
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handlePhotoImport('mess', f);
                  }}
                />
              </label>
              {importing && (
                <div className="flex items-center gap-2 text-xs text-[#0F766E] dark:text-[#5EEAD4]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Reading mess menu…</span>
                </div>
              )}
              {importStatus && <p className="text-xs text-[#15803D] dark:text-[#34D399]">{importStatus}</p>}
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <div className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                Connect Google &amp; Campus Walk Buffer
              </div>
              <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
                Connecting Google reads your primary Calendar, syncs Classroom coursework, pulls whitelisted college emails, and lets Cadence create native iOS alerts on a dedicated secondary &ldquo;Cadence&rdquo; calendar (only after you confirm).
              </p>

              {user ? (
                <div className="rounded-xl bg-[#DCFCE7] dark:bg-[#052E16] p-3 text-xs font-medium text-[#15803D] dark:text-[#34D399] flex items-center gap-2">
                  <Check className="w-4 h-4" />
                  <span>Connected as {user.email}</span>
                </div>
              ) : (
                <GoogleSignInButton
                  onClick={() => void signInWithGoogle()}
                  disabled={isSigningIn}
                  label={isSigningIn ? 'Connecting…' : 'Sign in with Google'}
                />
              )}

              <div className="space-y-1.5 pt-2">
                <label className="block text-xs font-medium text-[#57534E] dark:text-[#A8A29E]">
                  Campus Walk Time Buffer (minutes) — used for &ldquo;Leave Now&rdquo; &amp; study gaps
                </label>
                <input
                  type="number"
                  min={0}
                  max={45}
                  value={walkMins}
                  onChange={(e) => setWalkMins(Math.max(0, Math.min(45, Number(e.target.value) || 0)))}
                  className="w-32 min-h-[44px] rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-3 text-[#1C1917] dark:text-[#FAFAF9]"
                />
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#E5E1D8] dark:border-[#2E2A25] bg-[#F5F3EE] dark:bg-[#131110] pb-safe flex items-center justify-between gap-2">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => {
                setImportStatus(null);
                setStep((s) => s - 1);
              }}
              className="min-h-[44px] px-4 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] text-sm font-medium text-[#57534E] dark:text-[#A8A29E]"
            >
              Back
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void finishWizard()}
              className="min-h-[44px] px-3 rounded-xl text-sm font-medium text-[#78716C] dark:text-[#A8A29E]"
            >
              Skip for now
            </button>
          )}

          {step < 4 ? (
            <button
              type="button"
              onClick={() => {
                setImportStatus(null);
                setStep((s) => s + 1);
              }}
              className="min-h-[44px] px-5 rounded-xl bg-[#0F766E] text-white text-sm font-medium hover:bg-[#115E59] inline-flex items-center gap-1.5"
            >
              <span>Next</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void finishWizard()}
              className="min-h-[44px] px-5 rounded-xl bg-[#0F766E] text-white text-sm font-medium hover:bg-[#115E59] inline-flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>Finish Setup</span>
            </button>
          )}
        </div>
      </div>

      <AcademicCalendarImportModal
        open={showAcademicCalendarImport}
        onClose={() => setShowAcademicCalendarImport(false)}
      />
    </div>
  );
};
