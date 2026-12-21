import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Clock, Pause, Play, RotateCcw, Sparkles, Volume2, X } from 'lucide-react';
import { useCadence } from '../services/store';
import {
  isClassroomTaskVisible,
  resolveClassroomSelectionState,
} from '../lib/classroomPolicy';
import { getLocalDateParts } from '../lib/dates';
import {
  FOCUS_PRESETS,
  computeEffortSuggestions,
  computeElapsedFocusMinutes,
  computeTaskEstimateVsActual,
  computeFocusRemainingSeconds,
  computeWeeklyStudyByCourse,
} from '../lib/focusSessions';
import { SCHEMA_VERSION, type FocusSessionMode, type TaskItem } from '../types/cadence';

interface FocusSessionModalProps {
  initialTask?: TaskItem | null;
  onClose: () => void;
}

function formatClock(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const FocusSessionModal: React.FC<FocusSessionModalProps> = ({
  initialTask = null,
  onClose,
}) => {
  const {
    profile,
    courses,
    classroomCourses,
    tasks,
    focusSessions,
    logFocusSession,
    saveTask,
    user,
  } = useCadence();

  const tz = profile.timeZone || 'Asia/Kolkata';
  const todayLocal = useMemo(() => getLocalDateParts(new Date(), tz).dateLocal, [tz]);
  const ownerId = user?.uid || profile.ownerId || 'local_student';

  // Same classroom visibility rules as Today/Tasks — ghost/tombstoned
  // classroom tasks must not appear in the focus picker either.
  const classroomSelection = useMemo(
    () =>
      resolveClassroomSelectionState({
        activeCourses: classroomCourses,
        timetableCourses: courses,
        selectedClassroomCourseIds: profile.selectedClassroomCourseIds,
        excludedClassroomCourseIds: profile.excludedClassroomCourseIds,
        classroomSelectionConfirmed: profile.classroomSelectionConfirmed,
        hiddenClassroomCourseIds: profile.hiddenClassroomCourseIds,
      }),
    [
      classroomCourses,
      courses,
      profile.classroomSelectionConfirmed,
      profile.excludedClassroomCourseIds,
      profile.hiddenClassroomCourseIds,
      profile.selectedClassroomCourseIds,
    ]
  );
  const activeClassroomIds = useMemo(
    () => new Set(classroomCourses.map((c) => c.id)),
    [classroomCourses]
  );
  const deletedExternalIds = useMemo(
    () => new Set(profile.deletedClassroomExternalIds ?? []),
    [profile.deletedClassroomExternalIds]
  );

  const activeTasks = useMemo(
    () =>
      tasks.filter(
        (t) =>
          !t.completed &&
          !t.archived &&
          isClassroomTaskVisible(t, {
            selection: classroomSelection,
            activeClassroomCourseIds: activeClassroomIds,
            deletedClassroomExternalIds: deletedExternalIds,
          })
      ),
    [tasks, classroomSelection, activeClassroomIds, deletedExternalIds]
  );

  const [selectedTaskId, setSelectedTaskId] = useState<string>(
    initialTask?.id || activeTasks[0]?.id || ''
  );
  const [customTitle, setCustomTitle] = useState(initialTask?.title || '');
  const [mode, setMode] = useState<FocusSessionMode>('pomodoro_25_5');
  const [customMinutes, setCustomMinutes] = useState(35);
  const [phase, setPhase] = useState<'focus' | 'break'>('focus');

  const activePreset = FOCUS_PRESETS.find((p) => p.mode === mode) ?? FOCUS_PRESETS[0];
  const plannedMinutes =
    mode === 'custom'
      ? Math.max(1, Math.min(180, customMinutes))
      : phase === 'focus'
        ? activePreset.focusMinutes
        : activePreset.breakMinutes;

  const [isRunning, setIsRunning] = useState(false);
  const [startedAtMs, setStartedAtMs] = useState<number | null>(null);
  const [endsAtMs, setEndsAtMs] = useState<number | null>(null);
  const [remainingSec, setRemainingSec] = useState<number>(plannedMinutes * 60);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const completedLoggedRef = useRef(false);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? null,
    [selectedTaskId, tasks]
  );

  const playChime = () => {
    if (!soundEnabled || typeof window === 'undefined') return;
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = audioCtxRef.current ?? new Ctx();
      audioCtxRef.current = ctx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.18);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.45);
    } catch {
      // AudioContext blocked until user gesture — ignore gracefully
    }
  };

  // Sync display clock when preset changes while idle
  useEffect(() => {
    if (!isRunning && startedAtMs === null) {
      setRemainingSec(plannedMinutes * 60);
    }
  }, [isRunning, plannedMinutes, startedAtMs]);

  // Wake Lock acquisition & guaranteed cleanup on unmount
  useEffect(() => {
    let cancelled = false;
    const nav = typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        })
      : null;

    if (isRunning && nav?.wakeLock) {
      nav.wakeLock
        .request('screen')
        .then((sentinel) => {
          if (cancelled) {
            void sentinel.release().catch(() => {});
          } else {
            wakeLockRef.current = sentinel;
            setWakeLockActive(true);
          }
        })
        .catch(() => {
          setWakeLockActive(false);
        });
    } else if (!isRunning && wakeLockRef.current) {
      void wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
      setWakeLockActive(false);
    }

    return () => {
      cancelled = true;
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [isRunning]);

  // Cleanup AudioContext on unmount
  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  // End-timestamp driven timer tick (accurate across iOS Safari backgrounding)
  useEffect(() => {
    if (!isRunning || endsAtMs === null) return;

    const tick = () => {
      const rem = computeFocusRemainingSeconds(endsAtMs, Date.now());
      setRemainingSec(rem);
      if (rem === 0 && !completedLoggedRef.current) {
        completedLoggedRef.current = true;
        setIsRunning(false);
        playChime();
        if (phase === 'focus' && startedAtMs !== null) {
          const nowMs = Date.now();
          const mins = computeElapsedFocusMinutes(startedAtMs, nowMs, plannedMinutes);
          const title = selectedTask?.title || customTitle.trim() || 'Focus Study';
          void logFocusSession({
            ownerId,
            id: `fs_${nowMs}`,
            taskId: selectedTask?.id,
            courseId: selectedTask?.courseId,
            title,
            mode,
            plannedMinutes,
            actualMinutes: mins,
            startedAtUtc: new Date(startedAtMs).toISOString(),
            endedAtUtc: new Date(nowMs).toISOString(),
            dateLocal: todayLocal,
            schemaVersion: SCHEMA_VERSION,
          });
        }
        setStartedAtMs(null);
        setEndsAtMs(null);
      }
    };

    tick();
    const intervalId = window.setInterval(tick, 500);
    const onVisibility = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    customTitle,
    endsAtMs,
    isRunning,
    logFocusSession,
    mode,
    ownerId,
    phase,
    plannedMinutes,
    selectedTask,
    startedAtMs,
    todayLocal,
  ]);

  const handleStartOrResume = () => {
    const nowMs = Date.now();
    completedLoggedRef.current = false;
    if (startedAtMs === null) {
      setStartedAtMs(nowMs);
    }
    setEndsAtMs(nowMs + remainingSec * 1000);
    setIsRunning(true);
  };

  const handlePause = () => {
    if (endsAtMs !== null) {
      setRemainingSec(computeFocusRemainingSeconds(endsAtMs, Date.now()));
    }
    setIsRunning(false);
    setEndsAtMs(null);
  };

  const handleReset = () => {
    setIsRunning(false);
    setStartedAtMs(null);
    setEndsAtMs(null);
    setRemainingSec(plannedMinutes * 60);
  };

  const handleFinishAndLogNow = async () => {
    const nowMs = Date.now();
    const mins =
      startedAtMs !== null
        ? computeElapsedFocusMinutes(startedAtMs, nowMs, plannedMinutes)
        : Math.max(1, plannedMinutes);
    const title = selectedTask?.title || customTitle.trim() || 'Focus Study';
    await logFocusSession({
      ownerId,
      id: `fs_${nowMs}`,
      taskId: selectedTask?.id,
      courseId: selectedTask?.courseId,
      title,
      mode,
      plannedMinutes,
      actualMinutes: mins,
      startedAtUtc: new Date(startedAtMs ?? nowMs - mins * 60_000).toISOString(),
      endedAtUtc: new Date(nowMs).toISOString(),
      dateLocal: todayLocal,
      schemaVersion: SCHEMA_VERSION,
    });
    handleReset();
  };

  const weekly = useMemo(
    () => computeWeeklyStudyByCourse(focusSessions, courses, todayLocal, 7),
    [focusSessions, courses, todayLocal]
  );

  const taskEstimate = useMemo(
    () => (selectedTask ? computeTaskEstimateVsActual(selectedTask, focusSessions) : null),
    [selectedTask, focusSessions]
  );

  const effortSuggestions = useMemo(
    () => computeEffortSuggestions(tasks, focusSessions),
    [tasks, focusSessions]
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Focus Session Timer"
      data-testid="focus-session-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto overflow-x-hidden rounded-t-2xl sm:rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-2xl p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              Focus Sessions
            </h2>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              End-timestamp timer · {wakeLockActive ? 'Screen Wake Lock active' : 'Wake Lock on start'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close focus timer"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Task selector */}
        <div className="space-y-2">
          <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
            Task to focus on
          </label>
          <select
            value={selectedTaskId}
            onChange={(e) => setSelectedTaskId(e.target.value)}
            aria-label="Select task for focus session"
            className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
          >
            <option value="">Free study (custom label)</option>
            {activeTasks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.subjectLabel ? `[${t.subjectLabel}] ` : ''}{t.title} ({t.effort})
              </option>
            ))}
          </select>
          {!selectedTaskId && (
            <input
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="e.g. Revise Operating Systems Ch. 4"
              className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
            />
          )}
        </div>

        {/* Preset selector */}
        <div className="flex flex-wrap items-center gap-2">
          {(['pomodoro_25_5', 'deep_50_10', 'custom'] as FocusSessionMode[]).map((m) => (
            <button
              key={m}
              type="button"
              disabled={isRunning}
              onClick={() => {
                setMode(m);
                setPhase('focus');
                setStartedAtMs(null);
              }}
              className={`min-h-[44px] px-3 rounded-xl text-sm font-medium border ${
                mode === m
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200'
              }`}
            >
              {m === 'pomodoro_25_5' ? '25 / 5' : m === 'deep_50_10' ? '50 / 10' : 'Custom'}
            </button>
          ))}
          {mode === 'custom' && (
            <input
              type="number"
              min={1}
              max={180}
              value={customMinutes}
              disabled={isRunning}
              onChange={(e) => setCustomMinutes(Math.max(1, Math.min(180, Number(e.target.value) || 25)))}
              aria-label="Custom focus minutes"
              className="w-24 min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
            />
          )}
          <button
            type="button"
            onClick={() => setSoundEnabled((s) => !s)}
            aria-label={soundEnabled ? 'Mute sound cue' : 'Enable sound cue'}
            className={`min-h-[44px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1 ${
              soundEnabled
                ? 'border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                : 'border-zinc-300 dark:border-zinc-700 text-zinc-500'
            }`}
          >
            <Volume2 className="w-4 h-4" />
            {soundEnabled ? 'Chime ON' : 'Muted'}
          </button>
        </div>

        {/* Clock Display */}
        <div className="rounded-2xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 p-5 text-center space-y-3">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            <Clock className="w-3.5 h-3.5" />
            {phase === 'focus' ? 'Focus Block' : 'Break'}
          </div>
          <div
            data-testid="focus-timer-display"
            className="text-5xl font-mono font-bold tabular-nums text-zinc-900 dark:text-zinc-100"
          >
            {formatClock(remainingSec)}
          </div>
          <div className="flex items-center justify-center gap-2 pt-1">
            {!isRunning ? (
              <button
                type="button"
                onClick={handleStartOrResume}
                data-testid="focus-start-btn"
                className="min-h-[44px] px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold inline-flex items-center gap-1.5"
              >
                <Play className="w-4 h-4" />
                {startedAtMs ? 'Resume' : 'Start Focus'}
              </button>
            ) : (
              <button
                type="button"
                onClick={handlePause}
                data-testid="focus-pause-btn"
                className="min-h-[44px] px-5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold inline-flex items-center gap-1.5"
              >
                <Pause className="w-4 h-4" />
                Pause
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleFinishAndLogNow()}
              data-testid="focus-log-now-btn"
              className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold inline-flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-4 h-4" />
              Log Session
            </button>
            <button
              type="button"
              onClick={handleReset}
              aria-label="Reset timer"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400" data-testid="ios-sound-limit-note">
            Note: iOS Safari pauses web audio when the screen is locked; the timer stays exact via end timestamps and alerts when you return.
          </p>
        </div>

        {/* Estimate vs Actual for selected task */}
        {taskEstimate && (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 flex items-center justify-between text-sm">
            <div>
              <div className="font-medium text-zinc-900 dark:text-zinc-100">Estimate vs Actual</div>
              <div className="text-xs text-zinc-600 dark:text-zinc-400">
                Effort: {taskEstimate.effort} (~{taskEstimate.estimatedMinutes}m) · {taskEstimate.sessionCount} session{taskEstimate.sessionCount === 1 ? '' : 's'}
              </div>
            </div>
            <div className="text-right font-semibold text-zinc-900 dark:text-zinc-100">
              {taskEstimate.actualMinutes}m logged
            </div>
          </div>
        )}

        {/* Effort adjustment suggestions (>=3 sessions rule) */}
        {effortSuggestions.length > 0 && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
              <Sparkles className="w-4 h-4" />
              Effort Estimate Suggestion
            </div>
            {effortSuggestions.slice(0, 2).map((s) => {
              const target = tasks.find((t) => t.id === s.taskId);
              return (
                <div key={s.taskId} className="flex items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
                  <span>{s.message}</span>
                  {target && (
                    <button
                      type="button"
                      onClick={() => void saveTask({ ...target, effort: s.suggestedEffort })}
                      className="min-h-[44px] px-3 rounded-lg bg-amber-600 text-white font-medium shrink-0"
                    >
                      Set {s.suggestedEffort}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Weekly Study Time by Course (Pure SVG/CSS Chart — zero chart lib) */}
        <section className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Last 7 Days by Course
            </h3>
            <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
              {weekly.totalMinutes}m · {weekly.sessionCount} sessions
            </span>
          </div>
          {weekly.bars.length === 0 ? (
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Complete or log a focus session to see your weekly study breakdown by course.
            </p>
          ) : (
            <div className="space-y-2" data-testid="focus-weekly-chart">
              {weekly.bars.map((bar) => (
                <div key={bar.courseId} className="space-y-1">
                  <div className="flex justify-between text-xs text-zinc-700 dark:text-zinc-300">
                    <span className="font-medium truncate">{bar.code} · {bar.name}</span>
                    <span className="shrink-0 tabular-nums">{bar.totalMinutes}m</span>
                  </div>
                  <svg className="w-full h-3 rounded-full overflow-hidden" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
                    <rect x="0" y="0" width="100" height="8" rx="4" className="fill-zinc-200 dark:fill-zinc-800" />
                    <rect
                      x="0"
                      y="0"
                      width={Math.max(4, Math.round((bar.totalMinutes / weekly.maxCourseMinutes) * 100))}
                      height="8"
                      rx="4"
                      fill={bar.colorHex}
                    />
                  </svg>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

export default FocusSessionModal;
