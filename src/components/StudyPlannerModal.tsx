import React, { useMemo, useState } from 'react';
import { CalendarPlus, Check, RefreshCw, Shuffle, SkipForward, Trash2, X } from 'lucide-react';
import { useCadence } from '../services/store';
import { getLocalDateParts, localWallClockToUtcIso } from '../lib/dates';
import { isGoogleCalendarWritesEnabled } from '../lib/featureFlags';
import {
  findStudyFreeGapsForDate,
  proposeDayStudyBlocks,
  proposeWeekStudyBlocks,
  proposalToAcceptedStudyBlock,
  type ProposedStudyBlock,
} from '../lib/studyPlanner';
import { courseDisplayName } from '../lib/courseLabels';

interface StudyPlannerModalProps {
  mode: 'day' | 'week';
  initialDateLocal?: string;
  onClose: () => void;
}

export const StudyPlannerModal: React.FC<StudyPlannerModalProps> = ({
  mode: initialMode,
  initialDateLocal,
  onClose,
}) => {
  const {
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    messSchedule,
    gymDays,
    calendarEvents,
    studyBlocks,
    saveStudyBlock,
    deleteStudyBlock,
    scheduleCadenceAlert,
    user,
  } = useCadence();

  const tz = profile.timeZone || 'Asia/Kolkata';
  const todayLocal = useMemo(() => getLocalDateParts(new Date(), tz).dateLocal, [tz]);
  const [mode, setMode] = useState<'day' | 'week'>(initialMode);
  const [targetDate, setTargetDate] = useState(initialDateLocal || todayLocal);
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const [skippedTaskIds, setSkippedTaskIds] = useState<string[]>([]);
  const [skippedProposalKeys, setSkippedProposalKeys] = useState<string[]>([]);

  const ownerId = user?.uid || profile.ownerId || 'local_student';
  const writesOn = isGoogleCalendarWritesEnabled();
  const courseById = useMemo(() => new Map(courses.map((c) => [c.id, c])), [courses]);

  const freeGapsToday = useMemo(
    () =>
      findStudyFreeGapsForDate({
        dateLocal: targetDate,
        courses,
        term: academicTerm,
        academicEvents,
        dayOrderOverrides,
        attendanceLogs,
        messSchedule,
        gymDays,
        calendarEvents,
        acceptedStudyBlocks: studyBlocks,
        wakeTimeLocal: profile.wakeTimeLocal,
        sleepTimeLocal: profile.sleepTimeLocal,
        timeZone: tz,
      }),
    [
      targetDate,
      courses,
      academicTerm,
      academicEvents,
      dayOrderOverrides,
      attendanceLogs,
      messSchedule,
      gymDays,
      calendarEvents,
      studyBlocks,
      profile.wakeTimeLocal,
      profile.sleepTimeLocal,
      tz,
    ]
  );

  const proposals: ProposedStudyBlock[] = useMemo(() => {
    const base =
      mode === 'day'
        ? proposeDayStudyBlocks({
            dateLocal: targetDate,
            tasks,
            courses,
            term: academicTerm,
            academicEvents,
            dayOrderOverrides,
            attendanceLogs,
            messSchedule,
            gymDays,
            calendarEvents,
            acceptedStudyBlocks: studyBlocks,
            wakeTimeLocal: profile.wakeTimeLocal,
            sleepTimeLocal: profile.sleepTimeLocal,
            timeZone: tz,
            shuffleSeed,
            skippedTaskIds,
          })
        : proposeWeekStudyBlocks({
            startDateLocal: targetDate,
            daysCount: 7,
            tasks,
            courses,
            term: academicTerm,
            academicEvents,
            dayOrderOverrides,
            attendanceLogs,
            messSchedule,
            gymDays,
            calendarEvents,
            acceptedStudyBlocks: studyBlocks,
            wakeTimeLocal: profile.wakeTimeLocal,
            sleepTimeLocal: profile.sleepTimeLocal,
            timeZone: tz,
            shuffleSeed,
            skippedTaskIds,
          });
    return base.filter((p) => !skippedProposalKeys.includes(p.proposalKey));
  }, [
    mode,
    targetDate,
    tasks,
    courses,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    attendanceLogs,
    messSchedule,
    gymDays,
    calendarEvents,
    studyBlocks,
    profile.wakeTimeLocal,
    profile.sleepTimeLocal,
    tz,
    shuffleSeed,
    skippedTaskIds,
    skippedProposalKeys,
  ]);

  const acceptedForView = useMemo(
    () =>
      studyBlocks
        .filter((b) => (mode === 'day' ? b.dateLocal === targetDate : b.dateLocal >= targetDate))
        .sort((a, b) => a.dateLocal.localeCompare(b.dateLocal) || a.startLocal.localeCompare(b.startLocal)),
    [mode, studyBlocks, targetDate]
  );

  const handleAccept = async (proposal: ProposedStudyBlock) => {
    const block = proposalToAcceptedStudyBlock(proposal, ownerId);
    await saveStudyBlock(block);
  };

  const handleSkipProposal = (proposal: ProposedStudyBlock) => {
    setSkippedProposalKeys((prev) => [...prev, proposal.proposalKey]);
    if (proposal.taskId) {
      setSkippedTaskIds((prev) => (prev.includes(proposal.taskId!) ? prev : [...prev, proposal.taskId!]));
    }
  };

  const handleReplan = () => {
    setSkippedProposalKeys([]);
    setSkippedTaskIds([]);
    setShuffleSeed((s) => s + 1);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'day' ? 'Plan My Day' : 'Plan My Week'}
      data-testid="study-planner-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto overflow-x-hidden rounded-t-2xl sm:rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-2xl p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              {mode === 'day' ? 'Plan My Day' : 'Plan My Week'}
            </h2>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              Free gaps ≥45m outside classes (+walk), meals & gym · Wake {profile.wakeTimeLocal || '07:00'}–{profile.sleepTimeLocal || '23:00'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close planner"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-zinc-200 dark:border-zinc-700 p-1 bg-zinc-50 dark:bg-zinc-800/60">
            <button
              type="button"
              onClick={() => setMode('day')}
              className={`min-h-[44px] px-3 rounded-lg text-sm font-medium ${
                mode === 'day'
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'text-zinc-700 dark:text-zinc-300'
              }`}
            >
              Day
            </button>
            <button
              type="button"
              onClick={() => setMode('week')}
              className={`min-h-[44px] px-3 rounded-lg text-sm font-medium ${
                mode === 'week'
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'text-zinc-700 dark:text-zinc-300'
              }`}
            >
              Week (7d)
            </button>
          </div>
          <input
            type="date"
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value || todayLocal)}
            aria-label="Planner start date"
            className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
          />
          <button
            type="button"
            onClick={() => setShuffleSeed((s) => s + 1)}
            data-testid="study-planner-shuffle-btn"
            className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 text-sm font-medium text-zinc-800 dark:text-zinc-100 inline-flex items-center gap-1.5"
          >
            <Shuffle className="w-4 h-4" />
            Shuffle
          </button>
          <button
            type="button"
            onClick={handleReplan}
            data-testid="study-planner-replan-btn"
            className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 text-sm font-medium text-zinc-800 dark:text-zinc-100 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-4 h-4" />
            Re-plan
          </button>
        </div>

        {mode === 'day' && (
          <div className="rounded-xl bg-zinc-50 dark:bg-zinc-800/50 border border-zinc-200 dark:border-zinc-800 p-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-zinc-600 dark:text-zinc-400 mb-1.5">
              Detected Free Gaps ({targetDate})
            </div>
            {freeGapsToday.length === 0 ? (
              <p className="text-sm text-zinc-600 dark:text-zinc-400">
                No remaining gaps of 45+ minutes on {targetDate}. Try another date or adjust wake/sleep hours in Settings.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {freeGapsToday.map((g) => (
                  <span
                    key={`${g.startLocal}_${g.endLocal}`}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800"
                  >
                    {g.startLocal}–{g.endLocal} ({g.durationMinutes}m)
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Proposed Study Blocks ({proposals.length})
          </h3>
          {proposals.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-4 text-sm text-zinc-600 dark:text-zinc-400">
              No pending tasks fit into remaining free gaps. Add tasks on the Tasks tab or click Re-plan to reset skipped suggestions.
            </div>
          ) : (
            <div className="space-y-2">
              {proposals.map((p) => {
                const course = p.courseId ? courseById.get(p.courseId) : undefined;
                return (
                  <div
                    key={p.proposalKey}
                    data-testid="proposed-study-block"
                    className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-3 flex flex-col gap-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 break-words">
                          {p.title}
                        </div>
                        <div className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                          {p.dateLocal} · {p.startLocal}–{p.endLocal} ({p.durationMinutes}m)
                          {course ? ` · ${courseDisplayName(course)}` : ''} · Priority {Math.round(p.priorityScore)}
                        </div>
                      </div>
                      <span className="shrink-0 text-xs px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300">
                        {p.effort}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleAccept(p)}
                        data-testid="accept-study-block-btn"
                        className="min-h-[44px] flex-1 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
                      >
                        <Check className="w-4 h-4" />
                        Accept Block
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSkipProposal(p)}
                        data-testid="skip-study-block-btn"
                        className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 text-sm font-medium inline-flex items-center gap-1.5"
                      >
                        <SkipForward className="w-4 h-4" />
                        Skip
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Accepted Study Blocks ({acceptedForView.length})
            </h3>
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              Kept intact on Re-plan
            </span>
          </div>
          {acceptedForView.length === 0 ? (
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              No accepted study blocks yet for this window.
            </p>
          ) : (
            <div className="space-y-2">
              {acceptedForView.map((block) => (
                <div
                  key={block.id}
                  data-testid="accepted-study-block"
                  className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-3 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100 break-words">
                      {block.title}
                    </div>
                    <div className="text-xs text-zinc-600 dark:text-zinc-400">
                      {block.dateLocal} · {block.startLocal}–{block.endLocal} ({block.durationMinutes}m)
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {writesOn && (
                      <button
                        type="button"
                        onClick={() =>
                          scheduleCadenceAlert({
                            targetKind: 'task',
                            targetId: block.taskId,
                            summary: `Study: ${block.title}`,
                            startUtc: localWallClockToUtcIso(block.dateLocal, block.startLocal, tz),
                            durationMinutes: block.durationMinutes,
                            popupMinutesBefore: 10,
                          })
                        }
                        aria-label="Add study block to Cadence Calendar"
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200"
                      >
                        <CalendarPlus className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void deleteStudyBlock(block.id)}
                      aria-label={`Remove ${block.title}`}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-zinc-300 dark:border-zinc-700 text-rose-600 dark:text-rose-400"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

export default StudyPlannerModal;
