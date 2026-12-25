import React, { useMemo, useState } from 'react';
import { AlertTriangle, Award, Calculator, Plus, Settings, Trash2 } from 'lucide-react';
import { useCadence } from '../services/store';
import {
  computeCgpaEstimate,
  computeCourseStanding,
  computeFinalNeededForTarget,
} from '../lib/grades';
import {
  SCHEMA_VERSION,
  type CourseGradeRecord,
  type GradeComponent,
} from '../types/cadence';
import { courseDisplayName, courseDisplayNameWithCode } from '../lib/courseLabels';

export const GradesTrackerPanel: React.FC = () => {
  const {
    profile,
    courses,
    courseGrades,
    saveCourseGradeRecord,
    setActiveTabDirect,
    user,
  } = useCadence();

  const ownerId = user?.uid || profile.ownerId || 'local_student';
  const [selectedCourseId, setSelectedCourseId] = useState<string>(courses[0]?.id || '');
  const activeCourse = useMemo(
    () => courses.find((c) => c.id === selectedCourseId) ?? courses[0] ?? null,
    [courses, selectedCourseId]
  );

  const activeRecord = useMemo(
    () => (activeCourse ? courseGrades.find((g) => g.courseId === activeCourse.id) : undefined),
    [activeCourse, courseGrades]
  );

  const [compName, setCompName] = useState('');
  const [compWeight, setCompWeight] = useState('25');
  const [compMax, setCompMax] = useState('100');
  const [compScore, setCompScore] = useState('');
  const [targetPct, setTargetPct] = useState<number>(activeRecord?.targetPct ?? 80);

  const scale = profile.gradeScale;
  const cgpa = useMemo(
    () => computeCgpaEstimate(courseGrades, courses, scale),
    [courseGrades, courses, scale]
  );

  const standing = useMemo(() => {
    if (!activeRecord) return null;
    return computeCourseStanding(activeRecord, scale);
  }, [activeRecord, scale]);

  const finalNeeded = useMemo(() => {
    if (!activeRecord) return null;
    return computeFinalNeededForTarget(activeRecord, targetPct);
  }, [activeRecord, targetPct]);

  const upsertRecord = async (
    nextComponents: GradeComponent[],
    opts?: { credits?: number; nextTargetPct?: number }
  ) => {
    if (!activeCourse) return;
    const record: CourseGradeRecord = {
      ownerId,
      id: activeRecord?.id || activeCourse.id,
      courseId: activeCourse.id,
      credits: opts?.credits ?? activeRecord?.credits ?? 4,
      targetPct: opts?.nextTargetPct ?? targetPct,
      components: nextComponents,
      updatedAtUtc: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION,
    };
    await saveCourseGradeRecord(record);
  };

  const handleAddComponent = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = compName.trim();
    if (!name || !activeCourse) return;
    const weightPct = Math.max(0, Math.min(100, Number(compWeight) || 0));
    const maxScore = Math.max(1, Number(compMax) || 100);
    const score = compScore.trim() === '' ? null : Math.max(0, Number(compScore));
    const existing = activeRecord?.components ?? [];
    await upsertRecord([
      ...existing,
      {
        id: `gc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        weightPct,
        maxScore,
        score: score !== null && Number.isFinite(score) ? score : null,
      },
    ]);
    setCompName('');
    setCompScore('');
  };

  const handleUpdateScore = async (compId: string, rawScore: string) => {
    if (!activeRecord) return;
    const parsed = rawScore.trim() === '' ? null : Number(rawScore);
    const next = activeRecord.components.map((c) =>
      c.id === compId
        ? { ...c, score: parsed !== null && Number.isFinite(parsed) ? parsed : null }
        : c
    );
    await upsertRecord(next);
  };

  const handleDeleteComponent = async (compId: string) => {
    if (!activeRecord) return;
    await upsertRecord(activeRecord.components.filter((c) => c.id !== compId));
  };

  if (courses.length === 0) {
    return (
      <div
        data-testid="grades-tracker-panel"
        className="rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center space-y-2"
      >
        <Award className="w-7 h-7 mx-auto text-zinc-400" />
        <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          Add Courses First
        </h3>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Once your courses are added to your timetable, track graded components, weighted standing, and target final scores here.
        </p>
      </div>
    );
  }

  return (
    <div data-testid="grades-tracker-panel" className="space-y-4">
      {/* Assumed scale notice until confirmed in Settings */}
      {!profile.gradeScaleConfirmed && (
        <div
          data-testid="assumed-grade-scale-notice"
          className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="text-xs text-amber-900 dark:text-amber-200">
            <strong>Assumed scale - edit:</strong> Using default 10-point Indian college scale (O=90%, A+=80%…). Confirm or customize your institute&apos;s cutoffs in Settings.
          </div>
          <button
            type="button"
            onClick={() => setActiveTabDirect('life', 'settings')}
            className="min-h-[44px] px-3 rounded-xl bg-amber-600 text-white text-xs font-semibold inline-flex items-center gap-1"
          >
            <Settings className="w-3.5 h-3.5" />
            Edit Scale
          </button>
        </div>
      )}

      {/* Optional CGPA Estimator */}
      <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 flex items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Estimated Semester SGPA / CGPA
          </div>
          <div className="text-sm text-zinc-600 dark:text-zinc-400">
            {cgpa.gradedCourseCount > 0
              ? `Across ${cgpa.gradedCourseCount} graded course${cgpa.gradedCourseCount === 1 ? '' : 's'} (${cgpa.totalCredits} credits)`
              : 'Enter scores below to estimate GPA'}
          </div>
        </div>
        <div
          data-testid="cgpa-estimate-value"
          className="text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400"
        >
          {cgpa.cgpa !== null ? `${cgpa.cgpa} / ${cgpa.maxScalePoints}` : '—'}
        </div>
      </div>

      {/* Course selector */}
      <div className="flex flex-wrap gap-2">
        {courses.map((c) => {
          const isActive = activeCourse?.id === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setSelectedCourseId(c.id);
                const rec = courseGrades.find((g) => g.courseId === c.id);
                setTargetPct(rec?.targetPct ?? 80);
              }}
              className={`min-h-[44px] px-3 rounded-xl text-sm font-medium border ${
                isActive
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 border-zinc-200 dark:border-zinc-800'
              }`}
            >
              {courseDisplayName(c)}
            </button>
          );
        })}
      </div>

      {activeCourse && (
        <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                {courseDisplayNameWithCode(activeCourse)}
              </h3>
              <p className="text-xs text-zinc-600 dark:text-zinc-400">
                {standing && standing.currentNormalizedPct !== null
                  ? `Weighted standing: ${standing.currentNormalizedPct}% (${standing.currentBand?.grade ?? '—'}) · ${standing.earnedWeightedPct}/${standing.gradedWeightPct}% earned`
                  : 'Add graded components (Midsem, Quizzes, Labs, Final) below.'}
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
              Credits
              <input
                type="number"
                min={0.5}
                max={12}
                step={0.5}
                value={activeRecord?.credits ?? 4}
                onChange={(e) =>
                  void upsertRecord(activeRecord?.components ?? [], {
                    credits: Math.max(0.5, Number(e.target.value) || 4),
                  })
                }
                className="w-16 min-h-[44px] px-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
              />
            </label>
          </div>

          {/* Weight != 100% warning */}
          {standing?.weightWarning && (
            <div
              data-testid="grade-weight-warning"
              className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 flex items-center gap-2 text-xs text-amber-900 dark:text-amber-200"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{standing.weightWarning}</span>
            </div>
          )}

          {/* Add component form */}
          <form onSubmit={(e) => void handleAddComponent(e)} className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <input
              type="text"
              value={compName}
              onChange={(e) => setCompName(e.target.value)}
              placeholder="Component (e.g. Midsem)"
              data-testid="grade-comp-name"
              className="col-span-2 min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
            />
            <input
              type="number"
              min={0}
              max={100}
              value={compWeight}
              onChange={(e) => setCompWeight(e.target.value)}
              placeholder="Weight %"
              aria-label="Weight percentage"
              data-testid="grade-comp-weight"
              className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
            />
            <input
              type="number"
              min={1}
              value={compMax}
              onChange={(e) => setCompMax(e.target.value)}
              placeholder="Max"
              aria-label="Max score"
              data-testid="grade-comp-max"
              className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
            />
            <div className="col-span-2 sm:col-span-1 flex gap-2">
              <input
                type="number"
                min={0}
                value={compScore}
                onChange={(e) => setCompScore(e.target.value)}
                placeholder="Score"
                aria-label="Earned score"
                data-testid="grade-comp-score"
                className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
              />
              <button
                type="submit"
                data-testid="grade-comp-add-btn"
                aria-label="Add grade component"
                className="min-h-[44px] px-3 rounded-xl bg-indigo-600 text-white font-semibold inline-flex items-center justify-center shrink-0"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </form>

          {/* Components list */}
          {(activeRecord?.components ?? []).length > 0 && (
            <div className="space-y-2">
              {(activeRecord?.components ?? []).map((comp) => (
                <div
                  key={comp.id}
                  data-testid="grade-component-row"
                  className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100 break-words">
                      {comp.name}
                    </div>
                    <div className="text-xs text-zinc-600 dark:text-zinc-400">
                      Weight {comp.weightPct}% · Max {comp.maxScore}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={0}
                      max={comp.maxScore * 2}
                      value={comp.score === null ? '' : comp.score}
                      onChange={(e) => void handleUpdateScore(comp.id, e.target.value)}
                      placeholder="Pending"
                      aria-label={`Score for ${comp.name}`}
                      className="w-24 min-h-[44px] px-2.5 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
                    />
                    <button
                      type="button"
                      onClick={() => void handleDeleteComponent(comp.id)}
                      aria-label={`Delete ${comp.name}`}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center text-zinc-500 hover:text-rose-600"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* What do I need on the final? */}
          {finalNeeded && (
            <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <Calculator className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  What do I need on the final?
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                  Target %
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={targetPct}
                    onChange={(e) => setTargetPct(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                    data-testid="grade-target-input"
                    className="w-20 min-h-[44px] px-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[16px] text-zinc-900 dark:text-zinc-100"
                  />
                </label>
              </div>
              <p
                data-testid="grade-final-needed-msg"
                className={`text-sm font-medium ${
                  finalNeeded.status === 'impossible'
                    ? 'text-rose-700 dark:text-rose-300'
                    : finalNeeded.status === 'guaranteed'
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-zinc-800 dark:text-zinc-200'
                }`}
              >
                {finalNeeded.message}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default GradesTrackerPanel;
