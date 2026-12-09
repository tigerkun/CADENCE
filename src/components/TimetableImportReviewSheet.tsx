import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, X } from 'lucide-react';
import {
  buildCoursesFromVtopDraft,
  suggestClassroomPreselect,
  type VtopClassBlock,
  type VtopTimetableDraft,
} from '../lib/vtopTimetable';
import type { Course } from '../types/cadence';
import type { ClassroomCourseSummary } from '../services/googleWorkspace';

/**
 * Phase E1: editable review sheet shown after ANY timetable import
 * (VTOP vision, pasted text, legacy OCR rows, ICS). Never saves silently —
 * low-confidence cells are highlighted and overlaps/warnings listed.
 */

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface TimetableImportReviewSheetProps {
  draft: VtopTimetableDraft;
  existingCourses: Course[];
  classroomCourses: ClassroomCourseSummary[];
  ownerId: string;
  schemaVersion: number;
  /** Persist courses + optional classroom preselection. */
  onConfirm: (args: {
    courses: Course[];
    newCourseCount: number;
    blocksAdded: number;
    preselectedClassroomIds: string[];
  }) => void | Promise<void>;
  onCancel: () => void;
}

export const TimetableImportReviewSheet: React.FC<TimetableImportReviewSheetProps> = ({
  draft,
  existingCourses,
  classroomCourses,
  ownerId,
  schemaVersion,
  onConfirm,
  onCancel,
}) => {
  const [blocks, setBlocks] = useState<VtopClassBlock[]>(() =>
    draft.blocks.map((b) => ({ ...b, lowConfidenceFields: [...b.lowConfidenceFields] }))
  );
  const [warnings, setWarnings] = useState<string[]>([...draft.warnings]);
  const [titles, setTitles] = useState<Record<string, string>>(() =>
    Object.fromEntries(draft.courses.map((c) => [c.code, c.title]))
  );
  const [saving, setSaving] = useState(false);

  // A new draft (second import without unmount) must reset all edit state.
  useEffect(() => {
    setBlocks(draft.blocks.map((b) => ({ ...b, lowConfidenceFields: [...b.lowConfidenceFields] })));
    setWarnings([...draft.warnings]);
    setTitles(Object.fromEntries(draft.courses.map((c) => [c.code, c.title])));
    setSaving(false);
    const sug = suggestClassroomPreselect({
      importedCourses: draft.courses.map((c) => ({ code: c.code, name: c.title })),
      classroomCourses,
    });
    setPickedClassroom(new Set(sug.map((s) => s.classroomCourseId)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const suggestions = useMemo(() => {
    const imported = draft.courses.map((c) => ({
      code: c.code,
      name: titles[c.code] ?? c.title,
    })) as Course[];
    return suggestClassroomPreselect({ importedCourses: imported, classroomCourses });
  }, [draft.courses, titles, classroomCourses]);

  const [pickedClassroom, setPickedClassroom] = useState<Set<string>>(
    () => new Set(suggestions.map((s) => s.classroomCourseId))
  );

  const patchBlock = (i: number, patch: Partial<VtopClassBlock>) => {
    setBlocks((prev) => prev.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  };

  const removeBlock = (i: number) => setBlocks((prev) => prev.filter((_, j) => j !== i));

  const handleConfirm = async () => {
    // Re-validate edited times before building courses.
    const cleaned = blocks.filter((b) => TIME_RE.test(b.startLocal) && TIME_RE.test(b.endLocal));
    const dropped = blocks.length - cleaned.length;
    const editedDraft: VtopTimetableDraft = {
      ...draft,
      courses: draft.courses.map((c) => ({ ...c, title: (titles[c.code] ?? c.title).trim() || c.code })),
      blocks: cleaned,
      warnings:
        dropped > 0
          ? [...warnings, `${dropped} block(s) had invalid times and were not imported.`]
          : warnings,
    };
    const built = buildCoursesFromVtopDraft({
      draft: editedDraft,
      existingCourses,
      ownerId,
      schemaVersion,
    });
    setSaving(true);
    try {
      const newCount = built.filter((r) => r.isNew).length;
      const blocksAdded = built.reduce((n, r) => n + r.blocksAdded, 0);
      await onConfirm({
        courses: built.map((r) => r.course),
        newCourseCount: newCount,
        blocksAdded,
        preselectedClassroomIds: Array.from(pickedClassroom),
      });
    } finally {
      setSaving(false);
    }
  };

  const lowCount = blocks.filter((b) => b.confidence === 'low').length;

  return (
    <div
      data-testid="timetable-import-review"
      className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-4 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
            Review imported timetable
          </h3>
          <p className="text-xs text-[#78716C] dark:text-[#A8A29E] mt-0.5">
            {draft.courses.length} courses · {blocks.length} class blocks
            {lowCount > 0 ? ` · ${lowCount} low-confidence` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-[36px] px-2 text-xs text-[#78716C] hover:underline"
        >
          Cancel
        </button>
      </div>

      {warnings.length > 0 && (
        <div
          data-testid="import-review-warnings"
          className="rounded-xl bg-[#FFFBEB] dark:bg-[#451A03] border border-[#FDE68A] dark:border-[#78350F] px-3 py-2 space-y-1"
        >
          {warnings.slice(0, 8).map((w, i) => (
            <p key={i} className="text-[11px] text-[#92400E] dark:text-[#FCD34D] flex gap-1.5">
              <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" /> {w}
            </p>
          ))}
          {warnings.length > 8 && (
            <p className="text-[11px] text-[#92400E] dark:text-[#FCD34D]">…and {warnings.length - 8} more</p>
          )}
        </div>
      )}

      {/* Course list */}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-[#78716C] dark:text-[#A8A29E] border-b border-[#E5E1D8] dark:border-[#2E2A25]">
              <th className="py-1 pr-2 font-medium">Code</th>
              <th className="py-1 pr-2 font-medium">Title</th>
              <th className="py-1 pr-2 font-medium">L-T-P-J-C</th>
              <th className="py-1 font-medium">Faculty</th>
            </tr>
          </thead>
          <tbody>
            {draft.courses.map((c) => (
              <tr key={c.code} className="border-b border-[#F3F4F6] dark:border-[#1F2430]">
                <td className="py-1.5 pr-2 font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">{c.code}</td>
                <td className="py-1.5 pr-2">
                  <input
                    value={titles[c.code] ?? c.title}
                    onChange={(e) => setTitles((t) => ({ ...t, [c.code]: e.target.value }))}
                    className="w-full min-h-[32px] rounded-lg bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-2"
                    data-testid={`review-title-${c.code}`}
                  />
                </td>
                <td className="py-1.5 pr-2 font-mono text-[#78716C] dark:text-[#A8A29E]">{c.ltpjc ?? '—'}</td>
                <td className="py-1.5 text-[#78716C] dark:text-[#A8A29E]">{c.faculty ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Class blocks — editable */}
      <div className="space-y-1.5 max-h-64 overflow-y-auto">
        {blocks.map((b, i) => {
          const low = b.confidence === 'low';
          return (
            <div
              key={i}
              data-testid={`review-block-${i}`}
              className={`flex flex-wrap items-center gap-2 rounded-xl border px-2.5 py-2 text-xs ${
                low
                  ? 'border-[#FDE68A] dark:border-[#78350F] bg-[#FFFBEB] dark:bg-[#451A03]'
                  : 'border-[#E5E1D8] dark:border-[#2E2A25]'
              }`}
            >
              <span className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9] w-20">{b.courseCode}</span>
              <select
                value={b.blockType}
                onChange={(e) => patchBlock(i, { blockType: e.target.value as VtopClassBlock['blockType'] })}
                className="min-h-[32px] rounded-lg bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-1.5"
              >
                {['theory', 'lab', 'embedded', 'project', 'tutorial', 'other'].map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
              <select
                value={b.dayOfWeek}
                onChange={(e) => patchBlock(i, { dayOfWeek: Number(e.target.value) })}
                className="min-h-[32px] rounded-lg bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-1.5"
              >
                {DAY_LABELS.map((d, di) => (
                  <option key={d} value={di}>{d}</option>
                ))}
              </select>
              <input
                value={b.startLocal}
                onChange={(e) => patchBlock(i, { startLocal: e.target.value })}
                className="w-16 min-h-[32px] rounded-lg bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-2 font-mono"
                placeholder="09:00"
              />
              <span className="text-[#A8A29E]">–</span>
              <input
                value={b.endLocal}
                onChange={(e) => patchBlock(i, { endLocal: e.target.value })}
                className="w-16 min-h-[32px] rounded-lg bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-2 font-mono"
                placeholder="10:00"
              />
              <input
                value={b.venue ?? ''}
                onChange={(e) => patchBlock(i, { venue: e.target.value || undefined })}
                className="flex-1 min-w-[90px] min-h-[32px] rounded-lg bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] px-2"
                placeholder="Venue / room"
              />
              {b.slot && <span className="font-mono text-[10px] text-[#A8A29E]">{b.slot}</span>}
              {low && (
                <span className="text-[10px] font-semibold text-[#B45309] dark:text-[#FBBF24]">
                  low confidence{b.lowConfidenceFields.length ? `: ${b.lowConfidenceFields.join(', ')}` : ''}
                </span>
              )}
              <button
                type="button"
                onClick={() => removeBlock(i)}
                className="min-h-[32px] px-1.5 text-[#A8A29E] hover:text-[#DC2626]"
                aria-label="Remove block"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Classroom "My current classes" preselection */}
      {suggestions.length > 0 && classroomCourses.length > 0 && (
        <div className="rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] px-3 py-2.5 space-y-1.5">
          <p className="text-xs font-medium text-[#44403C] dark:text-[#D6D3D1]">
            Match to your Google Classroom classes (optional — nothing is excluded)
          </p>
          {suggestions.map((s) => {
            const on = pickedClassroom.has(s.classroomCourseId);
            return (
              <label key={s.classroomCourseId} className="flex items-center gap-2 text-xs text-[#57534E] dark:text-[#A8A29E]">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => {
                    setPickedClassroom((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(s.classroomCourseId);
                      else next.delete(s.classroomCourseId);
                      return next;
                    });
                  }}
                  data-testid={`preselect-${s.classroomCourseId}`}
                />
                <span className="font-medium text-[#1C1917] dark:text-[#FAFAF9]">{s.classroomName}</span>
                <span className="text-[#A8A29E]">↔ {s.timetableCourseCode} {s.timetableCourseName}</span>
              </label>
            );
          })}
        </div>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          data-testid="import-review-confirm"
          disabled={saving || blocks.length === 0}
          onClick={() => void handleConfirm()}
          className="min-h-[44px] flex-1 rounded-xl bg-[#1C1917] text-white dark:bg-white dark:text-[#1C1917] text-sm font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
          <Check className="w-4 h-4" />
          {saving ? 'Saving…' : `Save ${draft.courses.length} courses`}
        </button>
      </div>
    </div>
  );
};
