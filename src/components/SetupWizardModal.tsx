import React, { useEffect, useState } from 'react';
import { Calendar, Check, ChevronRight, FileUp, Loader2, Sparkles, Utensils, X } from 'lucide-react';
import { prepareFileForAiUpload } from '../lib/imageCompress';
import { useCadence } from '../services/store';
import { SCHEMA_VERSION, type Course, type MealType, type ScheduleBlock } from '../types/cadence';
import { AcademicCalendarImportModal } from './AcademicCalendarImportModal';
import { GoogleSignInButton } from './GoogleSignInButton';

interface SetupWizardModalProps {
  open: boolean;
  onClose: () => void;
}

const COURSE_COLORS = ['#2563EB', '#059669', '#D97706', '#7C3AED', '#DC2626', '#0891B2'];

export const SetupWizardModal: React.FC<SetupWizardModalProps> = ({ open, onClose }) => {
  const {
    profile,
    academicTerm,
    messSchedule,
    user,
    isSigningIn,
    signInWithGoogle,
    updateProfile,
    updateAcademicTerm,
    saveCourse,
    saveMessSchedule,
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
      const grouped = new Map<string, { code: string; name: string; location?: string; blocks: ScheduleBlock[] }>();
      parsed.forEach((ev, idx) => {
        const key = ev.summary.trim().toLowerCase();
        const existing = grouped.get(key) ?? {
          code: ev.summary.split(/[\s:-]+/)[0]?.slice(0, 8).toUpperCase() || `CLS${idx + 1}`,
          name: ev.summary.trim(),
          location: ev.location,
          blocks: [],
        };
        existing.blocks.push({
          blockId: `blk_${Date.now()}_${idx}`,
          dayOfWeek: ev.dayOfWeek,
          startLocal: ev.startLocal,
          endLocal: ev.endLocal,
        });
        grouped.set(key, existing);
      });

      let colorIdx = 0;
      for (const [, g] of grouped) {
        const blocksById: Record<string, ScheduleBlock> = {};
        g.blocks.forEach((b) => {
          blocksById[b.blockId] = b;
        });
        const course: Course = {
          ownerId: profile.ownerId,
          id: `crs_ics_${Date.now()}_${colorIdx}`,
          code: g.code,
          name: g.name,
          location: g.location,
          mapsQuery: g.location,
          color: COURSE_COLORS[colorIdx % COURSE_COLORS.length],
          scheduleBlocksById: blocksById,
          schemaVersion: SCHEMA_VERSION,
        };
        colorIdx += 1;
        await saveCourse(course);
      }
      setImportStatus(`Imported ${grouped.size} courses from .ics file.`);
      showToast(`Imported ${grouped.size} courses.`);
    } catch {
      setImportStatus('Could not parse that .ics file.');
    } finally {
      setImporting(false);
    }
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
        body: JSON.stringify({ kind, fileBase64: prepared.base64, mimeType: prepared.mimeType }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Import failed.');
      }

      if (kind === 'timetable') {
        const data = (await res.json()) as {
          rows: Array<{
            code: string;
            name: string;
            professor?: string;
            location?: string;
            dayOfWeek: number;
            startLocal: string;
            endLocal: string;
            confidence: 'high' | 'low';
          }>;
        };
        const byCode = new Map<string, Course>();
        data.rows.forEach((r, idx) => {
          const key = r.code.trim().toUpperCase();
          const cur =
            byCode.get(key) ??
            ({
              ownerId: profile.ownerId,
              id: `crs_ocr_${Date.now()}_${byCode.size}`,
              code: key,
              name: r.name,
              professor: r.professor,
              location: r.location,
              mapsQuery: r.location,
              color: COURSE_COLORS[byCode.size % COURSE_COLORS.length],
              scheduleBlocksById: {},
              schemaVersion: SCHEMA_VERSION,
            } as Course);
          const blkId = `blk_${idx}_${r.dayOfWeek}`;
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
        const lowCount = data.rows.filter((r) => r.confidence === 'low').length;
        setImportStatus(
          `Imported ${byCode.size} courses from photo.${lowCount > 0 ? ` ${lowCount} blurry cell(s) — verify in Timetable.` : ''}`
        );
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
      <div className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E4E7EF] dark:border-[#262B38]">
          <div>
            <h2 id="wizard-title" className="text-lg font-semibold text-[#111827] dark:text-[#F1F5F9]">
              Set up Cadence · Step {step} of 4
            </h2>
            <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
              Skip any step and configure later in Timetable or Life
            </p>
          </div>
          <button
            type="button"
            onClick={() => void finishWizard()}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
            aria-label="Close setup wizard"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {step === 1 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                <Calendar className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
                <span>Academic Term & Starter Data</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs text-[#6B7280] dark:text-[#94A3B8]">Semester Start</label>
                  <input
                    type="date"
                    value={semesterStart}
                    onChange={(e) => setSemesterStart(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[#6B7280] dark:text-[#94A3B8]">Semester End</label>
                  <input
                    type="date"
                    value={semesterEnd}
                    onChange={(e) => setSemesterEnd(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                  />
                </div>
              </div>

              <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3.5 space-y-2.5">
                <div className="text-xs font-medium text-[#111827] dark:text-[#F1F5F9]">
                  Have your college&rsquo;s academic calendar?
                </div>
                <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  Import a photo, screenshot, PDF, or .ics file to automatically extract term dates, holidays, exam weeks, fee deadlines, and working-Saturday day-order swaps.
                </p>
                <button
                  type="button"
                  onClick={() => setShowAcademicCalendarImport(true)}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[#2563EB]/40 bg-white dark:bg-[#161922] text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA] hover:bg-[#EFF6FF] dark:hover:bg-[#172554]/40 inline-flex items-center gap-1.5"
                >
                  <FileUp className="w-4 h-4" />
                  <span>Import Academic Calendar (Photo / PDF / .ics)</span>
                </button>
              </div>

              <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3.5 space-y-2.5">
                <div className="text-xs font-medium text-[#111827] dark:text-[#F1F5F9]">
                  Explore with realistic Indian college sample data?
                </div>
                <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  Sample items are clearly tagged and never written to your Google Calendar. Clear them anytime in one tap.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void loadSampleWeek()}
                    className="min-h-[44px] px-3.5 rounded-xl bg-[#2563EB] text-white text-xs font-medium hover:bg-[#1D4ED8] inline-flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Load Sample College Week</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void clearSampleData()}
                    className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#4B5563] dark:text-[#94A3B8] hover:bg-white dark:hover:bg-[#1E222E]"
                  >
                    Start Empty
                  </button>
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                <FileUp className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
                <span>Import Timetable (Photo/PDF or .ics)</span>
              </div>
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                Snap a photo of your college timetable PDF/poster or upload an .ics file exported from your university portal.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="min-h-[56px] rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#334155] p-3.5 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-[#F6F7FA] dark:hover:bg-[#0D0F14]">
                  <span className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
                    Upload Photo / PDF
                  </span>
                  <span className="text-xs text-[#6B7280] dark:text-[#94A3B8]">AI OCR with review flags</span>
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

                <label className="min-h-[56px] rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#334155] p-3.5 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-[#F6F7FA] dark:hover:bg-[#0D0F14]">
                  <span className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
                    Import .ics File
                  </span>
                  <span className="text-xs text-[#6B7280] dark:text-[#94A3B8]">Instant local parser</span>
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
                <div className="flex items-center gap-2 text-xs text-[#2563EB] dark:text-[#60A5FA]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Parsing timetable…</span>
                </div>
              )}
              {importStatus && <p className="text-xs text-[#15803D] dark:text-[#34D399]">{importStatus}</p>}
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                <Utensils className="w-4 h-4 text-[#15803D] dark:text-[#34D399]" />
                <span>Hostel Mess Menu</span>
              </div>
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                Upload a photo/PDF of your hostel mess chart, or keep the built-in 2-week rotating menu and edit meals anytime in Gym &amp; Mess.
              </p>
              <label className="min-h-[56px] rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#334155] p-4 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-[#F6F7FA] dark:hover:bg-[#0D0F14]">
                <span className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
                  Upload Mess Menu Photo / PDF
                </span>
                <span className="text-xs text-[#6B7280] dark:text-[#94A3B8]">Extracts Breakfast, Lunch, Snacks &amp; Dinner</span>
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
                <div className="flex items-center gap-2 text-xs text-[#2563EB] dark:text-[#60A5FA]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Reading mess menu…</span>
                </div>
              )}
              {importStatus && <p className="text-xs text-[#15803D] dark:text-[#34D399]">{importStatus}</p>}
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <div className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                Connect Google &amp; Campus Walk Buffer
              </div>
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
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
                <label className="block text-xs font-medium text-[#4B5563] dark:text-[#94A3B8]">
                  Campus Walk Time Buffer (minutes) — used for &ldquo;Leave Now&rdquo; &amp; study gaps
                </label>
                <input
                  type="number"
                  min={0}
                  max={45}
                  value={walkMins}
                  onChange={(e) => setWalkMins(Math.max(0, Math.min(45, Number(e.target.value) || 0)))}
                  className="w-32 min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                />
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] pb-safe flex items-center justify-between gap-2">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => {
                setImportStatus(null);
                setStep((s) => s - 1);
              }}
              className="min-h-[44px] px-4 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-sm font-medium text-[#4B5563] dark:text-[#94A3B8]"
            >
              Back
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void finishWizard()}
              className="min-h-[44px] px-3 rounded-xl text-sm font-medium text-[#6B7280] dark:text-[#94A3B8]"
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
              className="min-h-[44px] px-5 rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8] inline-flex items-center gap-1.5"
            >
              <span>Next</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void finishWizard()}
              className="min-h-[44px] px-5 rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8] inline-flex items-center gap-1.5"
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
