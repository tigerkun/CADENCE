import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  Bell,
  Check,
  Clock,
  Droplets,
  Dumbbell,
  FileUp,
  History,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Utensils,
  X,
  Calendar,
} from 'lucide-react';
import {
  CURATED_EXERCISES,
  EXERCISE_BY_ID,
  createGymSplitPreset,
} from '../data/exercises';
import { playRestTimerChime } from '../lib/audioQueue';
import { formatTimeDisplay, getLocalDateParts, localWallClockToUtcIso } from '../lib/dates';
import {
  FITNESS_DISCLAIMER,
  computeExerciseProgressionAndPR,
  computeRestRemainingSeconds,
  detectExercisePR,
  displayWeightValue,
  formatWeight,
  lbToKg,
  selectBestExercisesForDay,
} from '../lib/gymEngine';
import { prepareFileForAiUpload } from '../lib/imageCompress';
import { parseRoutineBlob, parseRoutineBlobViaGrok } from '../lib/gymRoutineParser';
import { searchFoods, type UsdaResult } from '../lib/usdaClient';
import {
  dishMatchesDietaryFilter,
  isFavoriteDish,
  mergeMessImportRowsIntoSchedule,
  parseMessImportDraft,
  type MessImportRow,
} from '../lib/mess';
import { partitionAndRankTasks } from '../lib/priority';
import { useCadence } from '../services/store';
import {
  DEFAULT_GYM_EQUIPMENT,
  SCHEMA_VERSION,
  type GymDay,
  type GymExerciseSlot,
  type GymSplitPreset,
  type MealType,
  type MessDietaryFilter,
  type MessMeal,
  type Supplement,
  type WeightUnit,
  type WorkoutLogExercise,
  type WorkoutSetEntry,
} from '../types/cadence';

interface GymMessViewProps {
  initialSubtab?: string;
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MEAL_ORDER: MealType[] = ['Breakfast', 'Lunch', 'Snacks', 'Dinner'];
const SPLIT_PRESET_LABELS: Array<{ id: Exclude<GymSplitPreset, 'custom'>; label: string }> = [
  { id: 'ppl', label: 'Push / Pull / Legs' },
  { id: 'ppl6', label: '6-Day PPL (Sun Rest)' },
  { id: 'upper_lower', label: 'Upper / Lower' },
  { id: 'bro', label: 'Bro Split' },
  { id: 'full_body', label: 'Full Body' },
];

function MessNutritionBadge({ dish }: { dish: string }) {
  const [res, setRes] = useState<UsdaResult | null>(null);
  const [fetching, setFetching] = useState(false);
  const handle = async () => {
    setFetching(true);
    try {
      setRes(await searchFoods(dish));
    } finally {
      setFetching(false);
    }
  };
  if (!dish) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px]">
      <button
        disabled={fetching}
        onClick={handle}
        className="min-h-[44px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] bg-[#F3F4F6] dark:bg-[#161922]/50 text-[var(--cadence-ink-soft)] hover:bg-[var(--cadence-bg-soft)] disabled:opacity-60"
      >
        Estimate nutrition
      </button>
      {fetching && <span className="text-[var(--cadence-ink-soft)]">…</span>}
      {res && res.foods.length > 0 && (
        <span className="text-[var(--cadence-ink-soft)]">
          Estimate ({res.source === 'off' ? 'Open Food Facts' : 'USDA FDC'}): {res.foods[0].calories} kcal · {res.foods[0].proteinGram}g protein / 100g · source {res.source}
        </span>
      )}
      {res && res.foods.length === 0 && <span className="text-[var(--cadence-ink-soft)]">No USDA data</span>}
      <span className="text-[#B45309] dark:text-[#FBBF24]">{FITNESS_DISCLAIMER}</span>
    </div>
  );
}

interface MyWeekDayCardProps {
  dayLabel: string;
  dayOfWeek: number;
  isToday: boolean;
  dayGym?: GymDay;
  meals: MessMeal[];
  supplements: Supplement[];
  onSaveFocus: (dayOfWeek: number, focusDraft: string) => Promise<void>;
}

const MyWeekDayCard: React.FC<MyWeekDayCardProps> = ({
  dayLabel,
  dayOfWeek,
  isToday,
  dayGym,
  meals,
  supplements,
  onSaveFocus,
}) => {
  const [isEditing, setIsEditing] = React.useState(false);
  const [focusDraft, setFocusDraft] = React.useState('');

  const handleSave = async () => {
    await onSaveFocus(dayOfWeek, focusDraft);
    setIsEditing(false);
  };

  return (
    <div className={`rounded-2xl border p-3 space-y-1.5 ${
      isToday ? 'border-[var(--cadence-accent)] bg-[#F3F4F6] dark:bg-[#161922]/50' : 'border-[var(--cadence-border)] dark:border-[#262B38] bg-[#F9FAFB] dark:bg-[#161922]'
    }`}>
      <div className="flex items-center justify-between gap-1 mb-1">
        <span className={`text-[10px] font-semibold ${isToday ? 'text-[var(--cadence-accent-text)]' : 'text-[var(--cadence-ink-soft)]'}`}>
          {dayLabel}{isToday ? ' · today' : ''}
        </span>
        {isEditing ? (
          <button
            type="button"
            onClick={() => { setIsEditing(false); setFocusDraft(''); }}
            className="min-h-[44px] px-2 rounded text-[10px] text-[#B91C1C] hover:bg-[#FEE2E2]"
          >
            Cancel
          </button>
        ) : (
          <button
            type="button"
            onClick={() => { setFocusDraft(dayGym?.focusTitle ?? ''); setIsEditing(true); }}
            className="min-h-[44px] px-2 rounded border-[var(--cadence-border)] text-[10px] text-[var(--cadence-ink-soft)] hover:bg-[var(--cadence-bg-soft)]"
          >
            Edit focus
          </button>
        )}
      </div>
      {isEditing ? (
        <div className="space-y-1.5">
          <input
            value={focusDraft}
            onChange={(e) => setFocusDraft(e.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-[#E4E7EF] dark:border-[#262B38] bg-[#F3F4F6] dark:bg-[#161922]/50 px-2.5 text-[11px] focus:outline-none focus:border-[var(--cadence-accent)]"
          />
          <button
            type="button"
            onClick={() => void handleSave()}
            className="min-h-[44px] px-2 rounded-lg bg-[var(--cadence-accent-bg)] text-[var(--cadence-accent-text)] text-[10px] font-medium hover:bg-[var(--cadence-accent-hover)]"
          >
            Save
          </button>
        </div>
      ) : (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-medium text-[var(--cadence-ink)] truncate">{dayGym?.focusTitle || 'Rest / Mobility'}</span>
            <span className="text-[9px] text-[var(--cadence-ink-soft)]">{dayGym ? `${dayGym.exercises.length} ex` : '—'}</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {MEAL_ORDER.map((type) => {
              const m = meals.find((x) => x.type === type);
              return (
                <span key={type} className="inline-flex items-center gap-1 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] bg-[#F3F4F6] dark:bg-[#161922]/50 px-1.5 py-0.5">
                  <span className="text-[9px] text-[var(--cadence-ink-soft)]">{type[0]}</span>
                  <span className="text-[9px] font-medium text-[var(--cadence-ink)]">{m?.items.length ?? 0}</span>
                </span>
              );
            })}
          </div>
          {supplements.length > 0 && (
            <div className="flex items-center gap-1 mt-0.5">
              <span className="text-[9px] text-[var(--cadence-ink-soft)]">Sup:</span>
              {supplements.map((s) => (
                <span key={s.id} className="inline-flex items-center gap-1 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] bg-[#DCFCE7] text-[#166534] dark:bg-[#052E16] dark:text-[#86EFAC] px-1.5 py-0.5">
                  <span className="text-[9px]">{s.name}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const GymMessView: React.FC<GymMessViewProps> = ({ initialSubtab }) => {
  const {
    profile,
    gymDays,
    supplements,
    courses,
    workoutLogs,
    messSchedule,
    dailyMetrics,
    saveSupplements,
    tasks,
    hasGoogleToken,
    activeRestTimer,
    activeWorkout,
    updateProfile,
    saveGymDay,
    saveMessSchedule,
    saveDailyMetric,
    deleteWorkoutLog,
    startRestTimer: dispatchStartRestTimer,
    clearRestTimer,
    startWorkout,
    updateActiveWorkout,
    finishWorkout,
    skipMeal,
    scheduleCadenceAlert,
    getServerAuthHeaders,
    showToast,
  } = useCadence();

  const todayParts = useMemo(() => getLocalDateParts(new Date(), profile.timeZone), [profile.timeZone]);
  const weekStartDateLocal = useMemo(() => {
    const [y, m, d] = todayParts.dateLocal.split('-').map(Number);
    const base = new Date(Date.UTC(y, m - 1, d));
    const daysSinceMonday = (base.getUTCDay() + 6) % 7;
    base.setUTCDate(base.getUTCDate() - daysSinceMonday);
    const Y = base.getUTCFullYear();
    const M = String(base.getUTCMonth() + 1).padStart(2, '0');
    const D = String(base.getUTCDate()).padStart(2, '0');
    return `${Y}-${M}-${D}`;
  }, [todayParts.dateLocal]);
  const [subtab, setSubtab] = useState<'gym' | 'mess' | 'week'>(initialSubtab === 'mess' ? 'mess' : 'gym');
  const [selectedDow, setSelectedDow] = useState<number>(todayParts.weekday);

  const weightUnit: WeightUnit = profile.weightUnit ?? 'kg';
  const defaultRestSec = profile.defaultRestSeconds ?? 90;
  const availableEquipment = profile.gymEquipment ?? DEFAULT_GYM_EQUIPMENT;

  const timeToMin = (t: string): number => {
    const [h, m] = t.split(':').map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };

  // Longest daytime gap between timetable blocks for the selected weekday;
  // suggests the best "when" slot for the day's gym session.
  const freeSlotForDay = useMemo(() => {
    const busy: { startLocal: string; endLocal: string }[] = [];
    for (const c of courses) {
      for (const b of Object.values(c.scheduleBlocksById ?? {})) {
        if (b.dayOfWeek === selectedDow) busy.push({ startLocal: b.startLocal, endLocal: b.endLocal });
      }
    }
    busy.sort((a, b) => a.startLocal.localeCompare(b.startLocal));
    const dayStart = '06:00';
    const dayEnd = '22:00';
    let prevEnd = dayStart;
    let best: { startLocal: string; endLocal: string } | null = null;
    const span = (s: string, e: string) => timeToMin(e) - timeToMin(s);
    for (const b of busy) {
      const gap = timeToMin(b.startLocal) - timeToMin(prevEnd);
      if (gap >= 45 && (!best || gap > span(best.startLocal, best.endLocal))) {
        best = { startLocal: prevEnd, endLocal: b.startLocal };
      }
      if (timeToMin(b.endLocal) > timeToMin(prevEnd)) prevEnd = b.endLocal;
    }
    const tailGap = timeToMin(dayEnd) - timeToMin(prevEnd);
    if (tailGap >= 45 && (!best || tailGap > span(best.startLocal, best.endLocal))) {
      best = { startLocal: prevEnd, endLocal: dayEnd };
    }
    return best;
  }, [courses, selectedDow]);

  const nearestMessWindowLabel = (): string => {
    const slot = freeSlotForDay ?? { startLocal: currentGymDay.startLocal, endLocal: currentGymDay.endLocal };
    const slotEndMin = timeToMin(slot.endLocal);
    let nearest: MessMeal | null = null;
    let nearestGap = Infinity;
    for (const m of dayMeals) {
      const startMin = timeToMin(m.startLocal);
      const gap = startMin - slotEndMin;
      if (gap >= 0 && gap < nearestGap) {
        nearestGap = gap;
        nearest = m;
      }
    }
    if (!nearest) return dayMeals[dayMeals.length - 1]?.type ?? 'Dinner';
    return nearest.type;
  };

  const recoveryEnabled = profile.recoverySuggestionsEnabled ?? true;
  const wakeLockEnabled = profile.wakeLockEnabled ?? true;

  // ---------------- GYM STATE ----------------
  const [showExercisePicker, setShowExercisePicker] = useState(false);
  const [routineBlob, setRoutineBlob] = useState('');
  const [buildingPlan, setBuildingPlan] = useState(false);
  const [showSuppForm, setShowSuppForm] = useState(false);
  const [editingSupplementId, setEditingSupplementId] = useState<string | null>(null);
  const [suppForm, setSuppForm] = useState<{
    name: string;
    dose: string;
    timeLocal: string;
    daysOfWeek: number[];
    reminderEnabled: boolean;
    reminderMinutesBefore: number;
  }>({ name: '', dose: '', timeLocal: '08:00', daysOfWeek: [], reminderEnabled: true, reminderMinutesBefore: 15 });
  const [scheduledSupplementIds, setScheduledSupplementIds] = useState<Set<string>>(new Set());
  const [muscleFilter, setMuscleFilter] = useState<string>('All');
  const [tailoring, setTailoring] = useState(false);
  const [aiRecoveryNote, setAiRecoveryNote] = useState<string | null>(null);
  const [customRestInput, setCustomRestInput] = useState<string>(String(defaultRestSec));
  const [workoutNotes, setWorkoutNotes] = useState('');
  const [elapsedMinutes, setElapsedMinutes] = useState<number>(0);

  // Synced End-Timestamp Rest Timer (survives iOS tab backgrounding + Web Audio chime, zero navigator.vibrate)
  const [restRemainingSec, setRestRemainingSec] = useState<number>(0);
  const restEndAtMs = useMemo(() => {
    if (!activeRestTimer) return null;
    const ms = Date.parse(activeRestTimer.endsAtUtc);
    return Number.isNaN(ms) ? null : ms;
  }, [activeRestTimer]);

  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const lastChimedTimerIdRef = useRef<string | null>(null);

  // Screen Wake Lock during active workout OR active rest timer (when enabled & supported, with strict unmount cleanup)
  const shouldHoldWakeLock = wakeLockEnabled && (activeWorkout !== null || restEndAtMs !== null);
  useEffect(() => {
    let cancelled = false;
    const releaseLock = () => {
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };

    if (!shouldHoldWakeLock) {
      releaseLock();
      return;
    }

    const navWithWake =
      typeof navigator !== 'undefined'
        ? (navigator as Navigator & {
            wakeLock?: { request: (mode: 'screen') => Promise<{ release: () => Promise<void> }> };
          })
        : null;

    if (navWithWake?.wakeLock && !wakeLockRef.current) {
      navWithWake.wakeLock
        .request('screen')
        .then((lock) => {
          if (cancelled) {
            void lock.release().catch(() => {});
          } else {
            wakeLockRef.current = lock;
          }
        })
        .catch(() => {
          // Graceful fallback when unsupported or denied (e.g., Low Power Mode on iOS)
        });
    }

    return () => {
      cancelled = true;
      releaseLock();
    };
  }, [shouldHoldWakeLock]);

  // End-timestamp countdown loop
  useEffect(() => {
    if (!restEndAtMs || !activeRestTimer) {
      setRestRemainingSec(0);
      return;
    }

    const timerId = activeRestTimer.id;
    const tick = () => {
      const rem = computeRestRemainingSeconds(restEndAtMs, Date.now());
      setRestRemainingSec(rem);
      if (rem <= 0 && lastChimedTimerIdRef.current !== timerId) {
        lastChimedTimerIdRef.current = timerId;
        playRestTimerChime();
        clearRestTimer();
        showToast('Rest complete — ready for your next set.');
      }
    };

    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [activeRestTimer, clearRestTimer, restEndAtMs, showToast]);

  // Active workout elapsed minutes updater
  useEffect(() => {
    if (!activeWorkout) {
      setElapsedMinutes(0);
      return;
    }
    const updateElapsed = () => {
      const startedMs = Date.parse(activeWorkout.startedAtUtc);
      if (!Number.isNaN(startedMs)) {
        setElapsedMinutes(Math.max(0, Math.floor((Date.now() - startedMs) / 60_000)));
      }
    };
    updateElapsed();
    const id = window.setInterval(updateElapsed, 15_000);
    return () => window.clearInterval(id);
  }, [activeWorkout]);

  const triggerRestTimer = (seconds: number, label?: string) => {
    const clamped = Math.max(10, Math.min(600, Math.round(seconds)));
    void dispatchStartRestTimer(clamped, label);
  };

  const currentGymDay: GymDay = useMemo(() => {
    const found = gymDays.find((g) => g.dayOfWeek === selectedDow);
    if (found) return found;
    return {
      ownerId: profile.ownerId,
      dayOfWeek: selectedDow,
      focusTitle: 'Rest / Mobility',
      startLocal: '17:30',
      endLocal: '18:30',
      exercises: [],
      schemaVersion: SCHEMA_VERSION,
    };
  }, [gymDays, profile.ownerId, selectedDow]);

  const saveDayFocus = useCallback(
    async (dayOfWeek: number, focusDraft: string) => {
      const existing = gymDays.find((g) => g.dayOfWeek === dayOfWeek);
      const next = focusDraft.trim() || existing?.focusTitle || 'Rest / Mobility';
      const base = existing ?? currentGymDay;
      const day: GymDay = {
        ownerId: profile.ownerId,
        dayOfWeek,
        focusTitle: next,
        startLocal: base.startLocal,
        endLocal: base.endLocal,
        exercises: existing?.exercises ?? [],
        schemaVersion: SCHEMA_VERSION,
      };
      if (existing) await saveGymDay({ ...existing, ...day });
      else await saveGymDay(day);
    },
    [gymDays, currentGymDay, profile.ownerId, saveGymDay]
  );

  const todayMetric = useMemo(
    () => dailyMetrics.find((m) => m.dateLocal === todayParts.dateLocal),
    [dailyMetrics, todayParts.dateLocal]
  );

  // Deterministic best-exercises recommendation for selected day
  const selectedDayRecommendation = useMemo(
    () =>
      selectBestExercisesForDay({
        gymDay: currentGymDay,
        dateLocal: todayParts.dateLocal,
        availableEquipment,
        workoutLogs,
        dailyMetrics,
        recoverySuggestionsEnabled: recoveryEnabled,
        defaultRestSeconds: defaultRestSec,
      }),
    [
      availableEquipment,
      currentGymDay,
      dailyMetrics,
      defaultRestSec,
      recoveryEnabled,
      todayParts.dateLocal,
      workoutLogs,
    ]
  );

  const handleApplySplitPreset = async (preset: Exclude<GymSplitPreset, 'custom'>) => {
    const days = createGymSplitPreset(preset, profile.ownerId);
    for (const d of days) {
      await saveGymDay(d);
    }
    await updateProfile({ gymSplitPreset: preset });
    showToast(`Applied ${SPLIT_PRESET_LABELS.find((p) => p.id === preset)?.label ?? preset} weekly split.`);
  };

  const handleApplySuggestedPlan = async () => {
    const nextSlots: GymExerciseSlot[] = selectedDayRecommendation.exercises.map((rec) => ({
      exerciseId: rec.exercise.id,
      sets: rec.recommendedSets,
      reps: rec.reps,
      weightKg: rec.weightKg,
      restSeconds: rec.restSeconds,
      completedSets: 0,
    }));
    await saveGymDay({ ...currentGymDay, exercises: nextSlots });
    showToast('Applied suggested exercises & recovery-adjusted sets.');
  };

  const savePlanDays = async (days: GymDay[]) => {
    for (const day of days) {
      const existing = gymDays.find((g) => g.dayOfWeek === day.dayOfWeek);
      if (existing) await saveGymDay({ ...existing, ...day });
      else await saveGymDay(day);
    }
  };

  const handleBuildPlanFromBlob = async () => {
    const trimmed = routineBlob.trim();
    if (!trimmed) { showToast('Enter a routine first.'); return; }
    setBuildingPlan(true);
    try {
      // Grok consultant (cached once/day per blob), falling back to the
      // deterministic parser when Grok is unconfigured or returns nothing.
      let { days, unmatched } = await parseRoutineBlobViaGrok(trimmed, {
        ownerId: profile.ownerId,
        weekStartDateLocal,
        availableEquipment,
        defaultRestSeconds: defaultRestSec,
      });
      let usedGrok = days.length > 0;
      if (!usedGrok) {
        const fallback = parseRoutineBlob(trimmed, {
          ownerId: profile.ownerId,
          weekStartDateLocal,
          availableEquipment,
          defaultRestSeconds: defaultRestSec,
        });
        days = fallback.days;
        unmatched = fallback.unmatched;
        usedGrok = false;
      }
      await savePlanDays(days);
      const src = usedGrok ? ' (Grok consultant)' : '';
      const unmatchedMsg = unmatched.length
        ? ` (unrecognized: ${unmatched.join(', ')})`
        : '';
      showToast(`Built plan: ${days.length} day(s) saved.${src}${unmatchedMsg}`);
      setRoutineBlob('');
    } catch {
      showToast('Failed to build plan from routine.');
    } finally {
      setBuildingPlan(false);
    }
  };

  const suppDaysLabels = ['Su', 'M', 'Tu', 'W', 'Th', 'F', 'Sa'];
  const toggleSuppDay = (d: number) => {
    setSuppForm((p) => {
      const next = p.daysOfWeek.includes(d) ? p.daysOfWeek.filter((x) => x !== d) : [...p.daysOfWeek, d].sort((a, b) => a - b);
      return { ...p, daysOfWeek: next };
    });
  };

  const openSuppForm = (edit?: Supplement) => {
    setEditingSupplementId(edit?.id ?? null);
    setSuppForm({
      name: edit?.name ?? '',
      dose: edit?.dose ?? '',
      timeLocal: edit?.timeLocal ?? '08:00',
      daysOfWeek: edit?.daysOfWeek ?? [],
      reminderEnabled: edit?.reminderEnabled ?? true,
      reminderMinutesBefore: edit?.reminderMinutesBefore ?? 15,
    });
    setShowSuppForm(true);
  };

  const handleSaveSupplement = async () => {
    const { name, dose, timeLocal, daysOfWeek, reminderEnabled, reminderMinutesBefore } = suppForm;
    if (!name.trim() || daysOfWeek.length === 0) { showToast('Name and at least one day required.'); return; }
    const now = new Date().toISOString();
    const item: Supplement = {
      id: editingSupplementId ?? `sup_${Date.now()}`,
      name: name.trim(),
      dose: dose.trim() || undefined,
      timeLocal,
      daysOfWeek,
      reminderEnabled,
      reminderMinutesBefore,
      updatedAtUtc: now,
      ...(editingSupplementId ? {} : { createdAtUtc: now }),
    };
    await saveSupplements([...supplements.filter((s) => s.id !== item.id), item]);
    setShowSuppForm(false);
    setEditingSupplementId(null);
    showToast(editingSupplementId ? 'Supplement updated.' : 'Supplement added.');
  };

  const handleDeleteSupplement = async (id: string) => {
    await saveSupplements(supplements.filter((s) => s.id !== id));
    setScheduledSupplementIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
    showToast('Supplement removed.');
  };

  const handleScheduleReminder = async (s: Supplement) => {
    if (scheduledSupplementIds.has(s.id)) { showToast('Reminder already scheduled.'); return; }
    if (!s.reminderEnabled || s.daysOfWeek.length === 0) { showToast('Enable reminder and pick days first.'); return; }
    const startUtc = localWallClockToUtcIso(todayParts.dateLocal, s.timeLocal, profile.timeZone);
    const byday = s.daysOfWeek.map((d) => ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][d]).join(',');
    await scheduleCadenceAlert({
      targetKind: 'due',
      targetId: s.id,
      summary: `Supplement · ${s.name}${s.dose ? ` (${s.dose})` : ''}`,
      description: s.dose ? `Dose: ${s.dose}` : 'Daily supplement reminder',
      startUtc,
      durationMinutes: 10,
      popupMinutesBefore: s.reminderMinutesBefore,
      recurrenceRule: [`RRULE:FREQ=WEEKLY;BYDAY=${byday}`],
    });
    setScheduledSupplementIds((prev) => { const next = new Set(prev); next.add(s.id); return next; });
    showToast(`Reminder set for ${s.name}.`);
  };

  const handleStartSession = async (useSuggested = true) => {
    const sourceList = useSuggested
      ? selectedDayRecommendation.exercises.map((rec) => {
          const hist = computeExerciseProgressionAndPR(rec.exercise.id, workoutLogs, weightUnit);
          const baseWeight = rec.weightKg > 0 ? rec.weightKg : hist.lastWeightKg;
          const setLogs: WorkoutSetEntry[] = Array.from({ length: Math.max(1, rec.recommendedSets) }, () => ({
            reps: rec.reps,
            weightKg: baseWeight,
            completed: false,
          }));
          return {
            exerciseId: rec.exercise.id,
            sets: rec.recommendedSets,
            reps: rec.reps,
            weightKg: baseWeight,
            completedSets: 0,
            setLogs,
          };
        })
      : currentGymDay.exercises.map((slot) => {
          const hist = computeExerciseProgressionAndPR(slot.exerciseId, workoutLogs, weightUnit);
          const baseWeight = slot.weightKg > 0 ? slot.weightKg : hist.lastWeightKg;
          const setLogs: WorkoutSetEntry[] = Array.from({ length: Math.max(1, slot.sets) }, () => ({
            reps: slot.reps,
            weightKg: baseWeight,
            completed: false,
          }));
          return {
            exerciseId: slot.exerciseId,
            sets: slot.sets,
            reps: slot.reps,
            weightKg: baseWeight,
            completedSets: 0,
            setLogs,
          };
        });

    await startWorkout({
      dayOfWeek: currentGymDay.dayOfWeek,
      focusTitle: currentGymDay.focusTitle,
      exercises: sourceList,
    });
    setWorkoutNotes('');
    showToast(`Started ${currentGymDay.focusTitle}.`);
  };

  const handlePrefillSameAsLastTime = (exerciseIdx?: number) => {
    if (!activeWorkout) return;
    let filledCount = 0;
    updateActiveWorkout((prev) => {
      if (!prev) return prev;
      const nextExercises = prev.exercises.map((ex, idx) => {
        if (exerciseIdx !== undefined && idx !== exerciseIdx) return ex;
        const hist = computeExerciseProgressionAndPR(ex.exerciseId, workoutLogs, weightUnit);
        if (!hist.lastLoggedDateLocal) return ex;
        filledCount += 1;
        return {
          ...ex,
          sets: hist.lastSetLogs.length || hist.lastSets,
          reps: hist.lastReps,
          weightKg: hist.lastWeightKg,
          completedSets: 0,
          setLogs: hist.lastSetLogs.map((s) => ({ ...s, completed: false })),
        };
      });
      return { ...prev, exercises: nextExercises };
    });
    showToast(
      filledCount > 0
        ? `Prefilled ${filledCount} exercise${filledCount === 1 ? '' : 's'} with same sets & weight as last time.`
        : 'No previous logged session found yet for these exercises.'
    );
  };

  const handleUpdateActiveSet = (
    exIdx: number,
    setIdx: number,
    patch: Partial<WorkoutSetEntry>
  ) => {
    if (!activeWorkout) return;
    const targetEx = activeWorkout.exercises[exIdx];
    const wasCompleted = targetEx?.setLogs?.[setIdx]?.completed ?? false;
    let hitNewPR = false;

    updateActiveWorkout((prev) => {
      if (!prev) return prev;
      const nextExercises = prev.exercises.map((ex, i) => {
        if (i !== exIdx) return ex;
        const currentLogs =
          ex.setLogs && ex.setLogs.length > 0
            ? ex.setLogs.map((s) => ({ ...s }))
            : Array.from({ length: Math.max(1, ex.sets) }, () => ({
                reps: ex.reps,
                weightKg: ex.weightKg,
                completed: false,
              }));
        const updatedRow = { ...currentLogs[setIdx], ...patch };
        currentLogs[setIdx] = updatedRow;
        const completedCount = currentLogs.filter((s) => s.completed).length;
        const maxWeight = currentLogs.reduce((m, s) => Math.max(m, s.weightKg), 0);
        const anyPR = currentLogs.some(
          (s) => s.completed && detectExercisePR(ex.exerciseId, s.weightKg, s.reps, workoutLogs).isPR
        );
        if (patch.completed && !wasCompleted && anyPR) {
          hitNewPR = true;
        }
        return {
          ...ex,
          sets: currentLogs.length,
          reps: updatedRow.reps,
          weightKg: maxWeight,
          completedSets: completedCount,
          setLogs: currentLogs,
          prHit: anyPR,
        };
      });
      return { ...prev, exercises: nextExercises };
    });

    if (patch.completed && !wasCompleted) {
      const curated = targetEx ? EXERCISE_BY_ID[targetEx.exerciseId] : undefined;
      const restSec = curated?.defaultRestSeconds ?? defaultRestSec;
      if (restSec > 0) {
        triggerRestTimer(restSec, curated ? `${curated.name} Rest` : 'Rest Timer');
      }
      if (hitNewPR && curated) {
        showToast(`New PR on ${curated.name}!`);
      }
    }
  };

  const handleAddActiveSetRow = (exIdx: number) => {
    updateActiveWorkout((prev) => {
      if (!prev) return prev;
      const nextExercises = prev.exercises.map((ex, i) => {
        if (i !== exIdx) return ex;
        const currentLogs = ex.setLogs ? [...ex.setLogs] : [];
        const last = currentLogs[currentLogs.length - 1] ?? {
          reps: ex.reps,
          weightKg: ex.weightKg,
          completed: false,
        };
        currentLogs.push({ reps: last.reps, weightKg: last.weightKg, completed: false });
        return { ...ex, sets: currentLogs.length, setLogs: currentLogs };
      });
      return { ...prev, exercises: nextExercises };
    });
  };

  const handleFinishSession = async () => {
    if (!activeWorkout) return;
    const durationMin = Math.max(
      1,
      Math.round((Date.now() - Date.parse(activeWorkout.startedAtUtc)) / 60_000)
    );
    await finishWorkout({
      durationMinutes: durationMin,
      notes: workoutNotes.trim() || undefined,
      dateLocal: todayParts.dateLocal,
      exercises: activeWorkout.exercises,
      focusTitle: activeWorkout.focusTitle,
      dayOfWeek: activeWorkout.dayOfWeek,
    });
    setWorkoutNotes('');
    clearRestTimer();
    showToast(`Saved "${activeWorkout.focusTitle}" (${durationMin} min) to workout logs.`);
  };

  const handleUpdateSlot = async (idx: number, patch: Partial<GymExerciseSlot>) => {
    const updated = currentGymDay.exercises.map((slot, i) => (i === idx ? { ...slot, ...patch } : slot));
    await saveGymDay({ ...currentGymDay, exercises: updated });
  };

  const handleAddExercise = async (exerciseId: string) => {
    const ex = EXERCISE_BY_ID[exerciseId];
    if (!ex) return;
    if (activeWorkout) {
      const hist = computeExerciseProgressionAndPR(ex.id, workoutLogs, weightUnit);
      const baseWeight = hist.lastWeightKg;
      const newEntry: WorkoutLogExercise = {
        exerciseId: ex.id,
        sets: ex.defaultSets,
        reps: ex.defaultReps,
        weightKg: baseWeight,
        completedSets: 0,
        setLogs: Array.from({ length: ex.defaultSets }, () => ({
          reps: ex.defaultReps,
          weightKg: baseWeight,
          completed: false,
        })),
      };
      updateActiveWorkout((prev) =>
        prev ? { ...prev, exercises: [...prev.exercises, newEntry] } : prev
      );
      setShowExercisePicker(false);
      showToast(`Added ${ex.name} to active workout.`);
      return;
    }
    const nextSlot: GymExerciseSlot = {
      exerciseId: ex.id,
      sets: ex.defaultSets,
      reps: ex.defaultReps,
      weightKg: 0,
      restSeconds: ex.defaultRestSeconds || defaultRestSec,
      completedSets: 0,
    };
    await saveGymDay({
      ...currentGymDay,
      exercises: [...currentGymDay.exercises, nextSlot],
    });
    setShowExercisePicker(false);
    showToast(`Added ${ex.name}.`);
  };

  const handleTailorWorkout = async () => {
    setTailoring(true);
    setAiRecoveryNote(null);
    try {
      const headers = await getServerAuthHeaders();
      const { activeRanked } = partitionAndRankTasks(tasks, new Date());
      const highDeadlineLoad = activeRanked.filter((x) => x.priority.total >= 70).length >= 2;
      const res = await fetch('/api/ai/workout-suggest', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          focusTitle: currentGymDay.focusTitle || 'Full Body',
          availableMinutes: 50,
          sleepHours: todayMetric?.sleepHours ?? null,
          highDeadlineLoad,
          availableEquipment,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Could not tailor workout.');
      }
      const data = (await res.json()) as {
        focusTitle: string;
        recoveryNote: string;
        exercises: Array<{ exerciseId: string; sets: number; reps: string; restSeconds: number }>;
      };

      const validSlots: GymExerciseSlot[] = data.exercises
        .filter((e) => Boolean(EXERCISE_BY_ID[e.exerciseId]))
        .map((e) => ({
          exerciseId: e.exerciseId,
          sets: e.sets,
          reps: e.reps,
          weightKg: 0,
          restSeconds: e.restSeconds,
          completedSets: 0,
        }));

      if (validSlots.length > 0) {
        await saveGymDay({
          ...currentGymDay,
          focusTitle: data.focusTitle,
          exercises: validSlots,
        });
      }
      setAiRecoveryNote(data.recoveryNote);
      showToast('Tailored workout strictly from curated library.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Workout suggestion failed.');
    } finally {
      setTailoring(false);
    }
  };

  const recentWorkouts = useMemo(
    () =>
      [...workoutLogs]
        .sort((a, b) => b.loggedAtUtc.localeCompare(a.loggedAtUtc))
        .slice(0, 6),
    [workoutLogs]
  );

  // ---------------- MESS STATE ----------------
  const [messWeekIdx, setMessWeekIdx] = useState(0);
  const [offDateInput, setOffDateInput] = useState('');
  const [messImporting, setMessImporting] = useState(false);
  const [messImportDraft, setMessImportDraft] = useState<{
    cycleWeeks: number;
    rows: MessImportRow[];
  } | null>(null);
  const [favoriteDishInput, setFavoriteDishInput] = useState('');

  const messDietaryFilter: MessDietaryFilter = profile.messDietaryFilter ?? 'all';
  const messFavoriteDishes = profile.messFavoriteDishes ?? [];
  const todaySkippedMeals = messSchedule.skippedMealsByDate?.[todayParts.dateLocal] ?? [];

  const messDayKey = `w${messWeekIdx}_d${selectedDow}`;
  const dayMeals: MessMeal[] = useMemo(() => {
    const list = messSchedule.days[messDayKey] ?? messSchedule.days[`w0_d${selectedDow}`] ?? [];
    return MEAL_ORDER.map((type) => {
      const existing = list.find((m) => m.type === type);
      if (existing) return existing;
      const defaults: Record<MealType, [string, string]> = {
        Breakfast: ['07:30', '09:00'],
        Lunch: ['12:30', '14:00'],
        Snacks: ['16:45', '17:45'],
        Dinner: ['19:45', '21:15'],
      };
      return {
        type,
        startLocal: defaults[type][0],
        endLocal: defaults[type][1],
        items: [],
        proteinGrams: 18,
        reminderEnabled: true,
        reminderMinutesBefore: 15,
      };
    });
  }, [messDayKey, messSchedule.days, selectedDow]);

  const updateMeal = async (mealType: MealType, patch: Partial<MessMeal>) => {
    const updatedList = dayMeals.map((m) => (m.type === mealType ? { ...m, ...patch } : m));
    await saveMessSchedule({
      ...messSchedule,
      isSample: false,
      days: {
        ...messSchedule.days,
        [messDayKey]: updatedList,
      },
    });
  };

  const handleMessPhotoImport = async (file: File) => {
    setMessImporting(true);
    try {
      const prepared = await prepareFileForAiUpload(file);
      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/ai/import-schedule', {
        method: 'POST',
        headers,
        body: JSON.stringify({ kind: 'mess', fileBase64: prepared.base64, mimeType: prepared.mimeType }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Mess photo OCR failed.');
      }
      const rawData = await res.json();
      const parsed = parseMessImportDraft(rawData);
      if (!parsed.ok) {
        throw new Error(parsed.error);
      }
      // S5b: Never auto-save — open review sheet with low-confidence rows flagged
      setMessImportDraft({
        cycleWeeks: parsed.cycleWeeks,
        rows: parsed.rows.map((r) => ({ ...r, weekIndex: r.weekIndex ?? messWeekIdx })),
      });
      const lowCount = parsed.rows.filter((r) => r.confidence === 'low').length;
      showToast(
        `Extracted ${parsed.rows.length} mess meal(s) for review.${lowCount > 0 ? ` ${lowCount} low-confidence row(s) flagged.` : ''}`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Mess menu import failed.');
    } finally {
      setMessImporting(false);
    }
  };

  const handleConfirmMessImport = async () => {
    if (!messImportDraft || messImportDraft.rows.length === 0) return;
    const merged = mergeMessImportRowsIntoSchedule(
      messSchedule,
      messImportDraft.rows,
      messImportDraft.cycleWeeks
    );
    await saveMessSchedule(merged);
    setMessImportDraft(null);
    showToast(`Saved ${messImportDraft.rows.length} confirmed mess meal(s).`);
  };

  const handleScheduleMealAlert = (meal: MessMeal) => {
    const startUtc = localWallClockToUtcIso(todayParts.dateLocal, meal.startLocal, profile.timeZone);
    scheduleCadenceAlert({
      targetKind: 'mess_all',
      summary: `Hostel Mess · ${meal.type}`,
      description: meal.items.length > 0 ? `Menu: ${meal.items.join(', ')}` : 'Hostel mess serving window',
      startUtc,
      durationMinutes: 60,
      popupMinutesBefore: meal.reminderMinutesBefore,
      recurrenceRule: ['RRULE:FREQ=DAILY'],
    });
  };

  return (
    <div className="cadence-stagger space-y-5">
      {/* Header + Segmented Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-eyebrow">GYM & MESS</div>
          <h1 className="text-display sm:text-display-lg">
            Gym &amp; Hostel Mess
          </h1>
          <p className="text-xs text-[var(--cadence-ink-soft)]">
            51 curated offline exercises · Multi-session workout logging &amp; PRs · End-timestamp rest timer
          </p>
        </div>

        <div className="flex flex-wrap gap-1 -mb-px border-b border-[var(--cadence-border)] pb-1">
          <button
            type="button"
            onClick={() => setSubtab('gym')}
            className={`min-h-[44px] px-4 text-xs font-medium border-b-2 pb-1 inline-flex items-center gap-1.5 transition-colors ${
              subtab === 'gym'
                ? 'border-b-[var(--cadence-accent)] text-[var(--cadence-ink)]'
                : 'border-b-transparent text-[var(--cadence-ink-soft)]'
            }`}
          >
            <Dumbbell className="w-3.5 h-3.5" />
            <span>Gym</span>
          </button>
          <button
            type="button"
            onClick={() => setSubtab('mess')}
            className={`min-h-[44px] px-4 text-xs font-medium border-b-2 pb-1 inline-flex items-center gap-1.5 transition-colors ${
              subtab === 'mess'
                ? 'border-b-[var(--cadence-accent)] text-[var(--cadence-ink)]'
                : 'border-b-transparent text-[var(--cadence-ink-soft)]'
            }`}
          >
            <Utensils className="w-3.5 h-3.5" />
            <span>Hostel Mess</span>
          </button>
          <button
            type="button"
            onClick={() => setSubtab('week')}
            className={`min-h-[44px] px-4 text-xs font-medium border-b-2 pb-1 inline-flex items-center gap-1.5 transition-colors ${
              subtab === 'week'
                ? 'border-b-[var(--cadence-accent)] text-[var(--cadence-ink)]'
                : 'border-b-transparent text-[var(--cadence-ink-soft)]'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>My Week</span>
          </button>
        </div>
      </div>

      {/* Shared Day Selector */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {DAY_LABELS.map((dl, idx) => (
          <button
            key={dl}
            type="button"
            onClick={() => setSelectedDow(idx)}
            className={`min-h-[44px] flex-1 min-w-[52px] rounded-xl text-xs font-semibold transition-colors ${
              selectedDow === idx
                ? 'cadence-accent-bg text-white'
                : 'cadence-panel overflow-hidden text-[var(--cadence-ink-soft)]'
            }`}
          >
            {dl}
            {idx === todayParts.weekday ? ' ·' : ''}
          </button>
        ))}
      </div>

      {/* ---------------- GYM TAB ---------------- */}
      {subtab === 'gym' && (
        <div className="space-y-4">
          {/* Build weekly plan from a free-text routine (NL blob → per-day gym days) */}
          <section className="rounded-2xl cadence-panel overflow-hidden p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--cadence-ink-soft)]">
                  Build weekly plan from routine
                </div>
                <p className="text-xs text-[var(--cadence-ink-soft)]">
                  Enter exercises like 'push-ups, bench, squats, planks' — each becomes a gym day
                  scheduled at your free period (default 17:30–18:30).
                </p>
              </div>
              <button
                type="button"
                disabled={buildingPlan}
                onClick={() => void handleBuildPlanFromBlob()}
                className={`min-h-[44px] px-4 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                  buildingPlan
                    ? 'bg-[#E4E7EF] dark:bg-[#262B38] cursor-not-allowed opacity-70'
                    : 'bg-[var(--cadence-accent-bg)] text-[var(--cadence-accent-text)] hover:bg-[var(--cadence-accent-hover)]'
                }`}
              >
                {buildingPlan ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                <span>Build plan</span>
              </button>
            </div>
            <textarea
              value={routineBlob}
              onChange={(e) => setRoutineBlob(e.target.value)}
              placeholder="e.g. push-ups, bench, squats, planks"
              className="min-h-[44px] w-full rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F3F4F6] dark:bg-[#161922]/50 px-3 py-2 text-sm text-[var(--cadence-ink)] placeholder-[var(--cadence-ink-soft)] focus:outline-none focus:border-[var(--cadence-accent)] transition-colors"
              rows={2}
            />
          </section>

          {/* Supplements + reminders */}
          <section className="rounded-2xl cadence-panel overflow-hidden p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--cadence-ink-soft)]">
                  Supplements
                </div>
                <p className="text-xs text-[var(--cadence-ink-soft)]">
                  Scheduled reminders fire on your selected days (calendar write must be ON).
                </p>
              </div>
              <button
                type="button"
                onClick={() => openSuppForm()}
                className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs hover:bg-[var(--cadence-bg-soft)]"
              >
                <Plus className="w-3 h-3" />
                <span>Add supplement</span>
              </button>
            </div>
            {supplements.length === 0 ? (
              <div className="text-xs text-center text-[var(--cadence-ink-soft)]">No supplements yet.</div>
            ) : (
              <ul className="space-y-2">
                {supplements.map((s) => {
                  const scheduled = scheduledSupplementIds.has(s.id);
                  return (
                    <li key={s.id} className="rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-[#F3F4F6] dark:bg-[#161922]/50 p-3 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-[var(--cadence-ink)] truncate">{s.name}</span>
                            {s.dose && <span className="text-[10px] text-[var(--cadence-ink-soft)]">{s.dose}</span>}
                          </div>
                          <p className="text-xs text-[var(--cadence-ink-soft)]">
                            {s.timeLocal} · {s.daysOfWeek.map((d) => suppDaysLabels[d]).join(' · ')}{' '}
                            {s.reminderEnabled ? 'reminder on' : 'reminder off'}
                          </p>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); openSuppForm(s); }}
                            className="min-h-[44px] min-w-[44px] px-2 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] text-[10px] hover:bg-[var(--cadence-bg-soft)]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); void handleDeleteSupplement(s.id); }}
                            className="min-h-[44px] min-w-[44px] px-2 rounded-lg border border-[#B91C1C]/30 text-[#B91C1C] text-[10px] hover:bg-[#B91C1C]/10"
                          >
                            Del
                          </button>
                          <button
                            type="button"
                            disabled={scheduled || !s.reminderEnabled || s.daysOfWeek.length === 0}
                            onClick={(e) => { e.stopPropagation(); void handleScheduleReminder(s); }}
                            className={`min-h-[44px] min-w-[44px] px-2 rounded-lg text-[10px] font-medium transition-colors ${
                              scheduled
                                ? 'bg-[#15803D] text-white'
                                : 'bg-[#E4E7EF] dark:bg-[#262B38] text-[var(--cadence-ink-soft)] hover:bg-[var(--cadence-bg-soft)]'
                            }`}
                          >
                            {scheduled ? 'Scheduled' : 'Schedule'}
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {showSuppForm && (
            <section className="rounded-2xl cadence-panel overflow-hidden p-4 space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--cadence-ink-soft)]">
                {editingSupplementId ? 'Edit supplement' : 'Add supplement'}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="text-[11px] text-[var(--cadence-ink-soft)] block mb-1">Name</label>
                  <input
                    value={suppForm.name}
                    onChange={(e) => setSuppForm((p) => ({ ...p, name: e.target.value }))}
                    className="min-h-[44px] w-full rounded-lg border border-[#E4E7EF] dark:border-[#262B38] bg-[#F3F4F6] dark:bg-[#161922]/50 px-3 py-2 text-sm text-[var(--cadence-ink)] focus:outline-none focus:border-[var(--cadence-accent)]"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[var(--cadence-ink-soft)] block mb-1">Dose</label>
                  <input
                    value={suppForm.dose}
                    onChange={(e) => setSuppForm((p) => ({ ...p, dose: e.target.value }))}
                    placeholder="e.g. 1 tab"
                    className="min-h-[44px] w-full rounded-lg border border-[#E4E7EF] dark:border-[#262B38] bg-[#F3F4F6] dark:bg-[#161922]/50 px-3 py-2 text-sm text-[var(--cadence-ink)] focus:outline-none focus:border-[var(--cadence-accent)]"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[var(--cadence-ink-soft)] block mb-1">Time</label>
                  <input
                    type="time"
                    value={suppForm.timeLocal}
                    onChange={(e) => setSuppForm((p) => ({ ...p, timeLocal: e.target.value }))}
                    className="min-h-[44px] w-full rounded-lg border border-[#E4E7EF] dark:border-[#262B38] bg-[#F3F4F6] dark:bg-[#161922]/50 px-3 py-2 text-sm text-[var(--cadence-ink)] focus:outline-none focus:border-[var(--cadence-accent)]"
                  />
                </div>
                <div className="col-span-2">
                  <label className="text-[11px] text-[var(--cadence-ink-soft)] block mb-1">Days</label>
                  <div className="flex gap-1 flex-wrap">
                    {suppDaysLabels.map((label, d) => (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={suppForm.daysOfWeek.includes(d)}
                        onClick={() => toggleSuppDay(d)}
                        className={`min-h-[44px] px-2.5 rounded-lg text-[10px] font-medium transition-colors ${
                          suppForm.daysOfWeek.includes(d)
                            ? 'bg-[var(--cadence-accent-bg)] text-[var(--cadence-accent-text)] border border-[var(--cadence-accent)]'
                            : 'bg-[#F3F4F6] dark:bg-[#161922]/50 text-[var(--cadence-ink-soft)] border border-[#E4E7EF] dark:border-[#262B38] hover:bg-[var(--cadence-bg-soft)]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between gap-3 pt-2 border-t border-[#E4E7EF] dark:border-[#262B38]">
                <label className="flex items-center gap-2 text-xs text-[var(--cadence-ink-soft)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={suppForm.reminderEnabled}
                    onChange={(e) => setSuppForm((p) => ({ ...p, reminderEnabled: e.target.checked }))}
                    className="w-4 h-4 accent-[#2563EB]"
                  />
                  <span>Enable reminder</span>
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSuppForm(false)}
                    className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] text-xs hover:bg-[var(--cadence-bg-soft)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveSupplement()}
                    className="min-h-[44px] px-3.5 rounded-lg bg-[var(--cadence-accent-bg)] text-[var(--cadence-accent-text)] text-xs font-medium hover:bg-[var(--cadence-accent-hover)]"
                  >
                    {editingSupplementId ? 'Save changes' : 'Create'}
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Active Rest Timer Banner (end-timestamp driven, survives backgrounding) */}
          {restEndAtMs !== null && (
            <div
              data-testid="active-rest-timer"
              className="rounded-2xl bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)] text-white p-4 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3">
                <Clock className="w-5 h-5 text-[var(--cadence-accent-text)]" />
                <div>
                  <div className="text-xs text-[var(--cadence-ink-soft)]">
                    {activeRestTimer?.label || 'Rest Timer'} ·{' '}
                    {wakeLockEnabled ? 'Wake Lock requested' : 'Wake Lock off'} · Sound cue on finish
                  </div>
                  <div className="font-mono text-2xl font-bold tabular-nums">
                    {String(Math.floor(restRemainingSec / 60)).padStart(2, '0')}:
                    {String(restRemainingSec % 60).padStart(2, '0')}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => triggerRestTimer(restRemainingSec + 30, activeRestTimer?.label)}
                  className="min-h-[44px] px-3 rounded-xl bg-white/10 text-xs font-medium hover:bg-white/20"
                >
                  +30s
                </button>
                <button
                  type="button"
                  onClick={() => clearRestTimer()}
                  className="min-h-[44px] px-3 rounded-xl bg-[#B91C1C] text-xs font-medium"
                >
                  Stop
                </button>
              </div>
            </div>
          )}

          {/* Active Workout Session Logger */}
          {activeWorkout && (
            <section
              data-testid="active-workout-panel"
              className="rounded-2xl bg-[var(--cadence-bg-soft)] border-2 border-[var(--cadence-accent)] p-5 space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wide text-[var(--cadence-accent-text)]">
                    Active Workout · {elapsedMinutes} min elapsed
                  </div>
                  <h2 className="text-display-sm">
                    {activeWorkout.focusTitle}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handlePrefillSameAsLastTime()}
                    className="min-h-[44px] px-3 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Same as last time</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowExercisePicker(true)}
                    className="min-h-[44px] px-3 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Exercise</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleFinishSession()}
                    className="min-h-[44px] px-4 rounded-xl bg-[#15803D] text-white text-xs font-semibold hover:bg-[#166534] inline-flex items-center gap-1.5"
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>Finish &amp; Save</span>
                  </button>
                </div>
              </div>

              <div className="space-y-4">
                {activeWorkout.exercises.map((exEntry, exIdx) => {
                  const curated = EXERCISE_BY_ID[exEntry.exerciseId];
                  const hist = computeExerciseProgressionAndPR(exEntry.exerciseId, workoutLogs, weightUnit);
                  const setRows: WorkoutSetEntry[] =
                    exEntry.setLogs && exEntry.setLogs.length > 0
                      ? exEntry.setLogs
                      : Array.from({ length: Math.max(1, exEntry.sets) }, () => ({
                          reps: exEntry.reps,
                          weightKg: exEntry.weightKg,
                          completed: false,
                        }));

                  return (
                    <div
                      key={`${exEntry.exerciseId}_${exIdx}`}
                      className="rounded-xl border-[var(--cadence-border)] p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="text-sm font-semibold text-[var(--cadence-ink)]">
                              {curated?.name ?? exEntry.exerciseId}
                            </h3>
                            {exEntry.prHit && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#B45309] dark:text-[#FBBF24]">
                                <Award className="w-3.5 h-3.5" />
                                <span>PR</span>
                              </span>
                            )}
                          </div>
                          {curated && (
                            <p className="text-xs text-[var(--cadence-ink-soft)]">{curated.formCue}</p>
                          )}
                          {hist.overloadHint && (
                            <p className="text-[11px] font-mono text-[#15803D] dark:text-[#34D399] mt-0.5">
                              {hist.overloadHint}
                            </p>
                          )}
                          {hist.bestWeightKg > 0 && (
                            <p className="text-[11px] font-mono text-[var(--cadence-ink-soft)]">
                              Best logged: {formatWeight(hist.bestWeightKg, weightUnit)} · est 1RM{' '}
                              {formatWeight(hist.bestE1rmKg, weightUnit)}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAddActiveSetRow(exIdx)}
                          className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-accent-text)]"
                        >
                          + Set
                        </button>
                      </div>

                      <div className="space-y-1.5">
                        {setRows.map((sRow, sIdx) => {
                          const displayWeight = displayWeightValue(sRow.weightKg, weightUnit);
                          return (
                            <div
                              key={sIdx}
                              className={`flex flex-wrap items-center gap-2 rounded-lg px-2.5 py-2 text-xs ${
                                sRow.completed
                                  ? 'bg-[#DCFCE7]/60 dark:bg-[#052E16]/50'
                                  : 'bg-[var(--cadence-bg-soft)]'
                              }`}
                            >
                              <span className="w-11 font-mono font-semibold text-[var(--cadence-ink-soft)]">
                                Set {sIdx + 1}
                              </span>
                              <label className="inline-flex items-center gap-1 text-[var(--cadence-ink-soft)]">
                                <span>Reps</span>
                                <input
                                  aria-label={`Set ${sIdx + 1} reps`}
                                  value={sRow.reps}
                                  onChange={(e) =>
                                    handleUpdateActiveSet(exIdx, sIdx, { reps: e.target.value })
                                  }
                                  className="w-16 min-h-[44px] rounded-md cadence-panel overflow-hidden px-2 font-mono text-[var(--cadence-ink)] md-compact"
                                />
                              </label>
                              <label className="inline-flex items-center gap-1 text-[var(--cadence-ink-soft)]">
                                <span>{weightUnit}</span>
                                <input
                                  aria-label={`Set ${sIdx + 1} weight (${weightUnit})`}
                                  type="number"
                                  min={0}
                                  max={1100}
                                  step={weightUnit === 'lb' ? 5 : 2.5}
                                  value={displayWeight}
                                  onChange={(e) => {
                                    const rawVal = Math.max(0, Number(e.target.value) || 0);
                                    const asKg = weightUnit === 'lb' ? lbToKg(rawVal) : rawVal;
                                    handleUpdateActiveSet(exIdx, sIdx, { weightKg: asKg });
                                  }}
                                  className="w-20 min-h-[44px] rounded-md cadence-panel overflow-hidden px-2 font-mono text-[var(--cadence-ink)] md-compact"
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateActiveSet(exIdx, sIdx, { completed: !sRow.completed })
                                }
                                className={`ml-auto min-h-[44px] px-3 rounded-lg font-medium inline-flex items-center gap-1 transition-colors ${
                                  sRow.completed
                                    ? 'bg-[#15803D] text-white'
                                    : 'cadence-accent-bg text-white hover:cadence-accent-bg'
                                }`}
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>{sRow.completed ? 'Done' : 'Log Set'}</span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2 pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)]">
                <label className="block text-xs font-medium text-[var(--cadence-ink-soft)]">
                  Session Notes (optional)
                </label>
                <input
                  value={workoutNotes}
                  onChange={(e) => setWorkoutNotes(e.target.value)}
                  placeholder="How did sets feel? Form cues for next session…"
                  className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 text-sm"
                />
              </div>
            </section>
          )}

          {/* Weekly Split Preset + Weight Unit Bar */}
          <section className="rounded-2xl cadence-panel overflow-hidden p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[var(--cadence-ink)]">
                Weekly Split Preset
              </div>
              <div className="inline-flex items-center gap-1 text-xs">
                <span className="text-[var(--cadence-ink-soft)] mr-1">Unit:</span>
                {(['kg', 'lb'] as const).map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => void updateProfile({ weightUnit: u })}
                    className={`min-h-[44px] min-w-[44px] px-2.5 rounded-lg font-mono font-semibold ${
                      weightUnit === u
                        ? 'cadence-accent-bg text-white'
                        : 'bg-[var(--cadence-bg-soft)] text-[var(--cadence-ink-soft)]'
                    }`}
                  >
                    {u}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {SPLIT_PRESET_LABELS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => void handleApplySplitPreset(p.id)}
                  className={`min-h-[44px] px-3 rounded-xl text-xs font-medium border transition-colors ${
                    profile.gymSplitPreset === p.id
                      ? 'bg-[var(--cadence-bg-soft)] dark:bg-[#172554] border-[var(--cadence-accent)] text-[var(--cadence-accent-text)] dark:text-[var(--cadence-accent-text)]'
                      : 'border-[var(--cadence-border)] dark:border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] hover:bg-[var(--cadence-bg-soft)] dark:hover:bg-[var(--cadence-bg-soft)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </section>

          {/* Workout Day Header, Deterministic Suggestions & Rest Timer Controls */}
          <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <input
                  value={currentGymDay.focusTitle}
                  onChange={(e) => void saveGymDay({ ...currentGymDay, focusTitle: e.target.value })}
                  className="text-base font-bold bg-transparent text-[var(--cadence-ink)] focus:outline-none border-b border-transparent focus:border-[var(--cadence-accent)]"
                  aria-label="Workout focus title"
                />
                <div className="flex items-center gap-2 text-xs text-[var(--cadence-ink-soft)]">
                  <span>Movable slot:</span>
                  <input
                    type="time"
                    aria-label="Gym slot start time"
                    value={currentGymDay.startLocal}
                    onChange={(e) => void saveGymDay({ ...currentGymDay, startLocal: e.target.value })}
                    className="rounded-md bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-1.5 py-0.5 text-xs md-compact"
                  />
                  <span>–</span>
                  <input
                    type="time"
                    aria-label="Gym slot end time"
                    value={currentGymDay.endLocal}
                    onChange={(e) => void saveGymDay({ ...currentGymDay, endLocal: e.target.value })}
                    className="rounded-md bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-1.5 py-0.5 text-xs md-compact"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!activeWorkout && (
                  <button
                    type="button"
                    onClick={() => void handleStartSession(true)}
                    className="min-h-[44px] px-4 rounded-xl bg-[#15803D] text-white text-xs font-semibold hover:bg-[#166534] inline-flex items-center gap-1.5"
                  >
                    <Play className="w-4 h-4" />
                    <span>Start Workout</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={tailoring}
                  onClick={() => void handleTailorWorkout()}
                  className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1.5"
                >
                  {tailoring ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4 text-[var(--cadence-accent-text)]" />
                  )}
                  <span>AI Order &amp; Tailor</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowExercisePicker(true)}
                  className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium hover:cadence-accent-bg inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Exercise</span>
                </button>
              </div>
            </div>

            {/* Deterministic Rule-Based Recovery & Rotation Callout */}
            {(selectedDayRecommendation.reasons.length > 0 || aiRecoveryNote) && (
              <div className="rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3.5 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--cadence-ink)]">
                    Smart Exercise Selection &amp; Recovery Notes
                  </span>
                  {selectedDayRecommendation.exercises.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleApplySuggestedPlan()}
                      className="min-h-[44px] text-xs font-medium text-[var(--cadence-accent-text)] hover:underline inline-flex items-center"
                    >
                      Apply suggested swaps to split
                    </button>
                  )}
                </div>
                {selectedDayRecommendation.reasons.map((r, i) => (
                  <p key={i} className="text-[var(--cadence-ink-soft)]">
                    • {r}
                  </p>
                ))}
                <p className="text-[var(--cadence-ink-soft)]">
                  • When: {freeSlotForDay ? `${freeSlotForDay.startLocal}–${freeSlotForDay.endLocal} (free period)` : `${currentGymDay.startLocal}–${currentGymDay.endLocal} (default)`}
                </p>
                <p className="text-[var(--cadence-ink-soft)]">
                  • Why: recovery-adjusted sets + eat after the nearest mess window ({nearestMessWindowLabel()})
                </p>
                {aiRecoveryNote && (
                  <p className="text-[var(--cadence-ink-soft)]">• {aiRecoveryNote}</p>
                )}
                <p className="text-[11px] text-[var(--cadence-ink-soft)] pt-1 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)]">
                  {FITNESS_DISCLAIMER}
                </p>
              </div>
            )}

            {/* Quick Rest Timer Presets + Custom Duration + S4 Fix (a) iOS Screen-Lock Note */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--cadence-ink-soft)]">
                <span>Rest timer:</span>
                {[45, 60, 90, 120].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => triggerRestTimer(sec)}
                    className="min-h-[44px] min-w-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] font-mono text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)]"
                  >
                    {sec}s
                  </button>
                ))}
                <div className="inline-flex items-center gap-1 ml-auto">
                  <input
                    type="number"
                    min={10}
                    max={600}
                    value={customRestInput}
                    onChange={(e) => setCustomRestInput(e.target.value)}
                    aria-label="Custom rest seconds"
                    className="w-16 min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 font-mono text-[var(--cadence-ink)] md-compact"
                  />
                  <button
                    type="button"
                    onClick={() => triggerRestTimer(Number(customRestInput) || defaultRestSec, 'Custom Rest')}
                    className="min-h-[44px] px-3 rounded-lg cadence-accent-bg text-white font-medium"
                  >
                    Start
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--cadence-bg-soft)] px-3 py-2 text-[11px] text-[var(--cadence-ink-soft)]">
                <label className="inline-flex items-center gap-2 font-medium text-[var(--cadence-ink)]">
                  <input
                    type="checkbox"
                    data-testid="gym-wakelock-toggle"
                    checked={wakeLockEnabled}
                    onChange={(e) => void updateProfile({ wakeLockEnabled: e.target.checked })}
                    className="h-4 w-4 rounded accent-[#2563EB]"
                  />
                  <span>Keep screen on during workouts</span>
                </label>
                <span>
                  On iOS, the rest-timer chime may not play while the screen is locked; keeping the screen on keeps the sound cue active.
                </span>
              </div>
            </div>
          </section>

          {/* Planned Split Exercise List */}
          <section className="rounded-2xl cadence-panel overflow-hidden divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
            {currentGymDay.exercises.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium text-[var(--cadence-ink)]">
                  Rest / Recovery Day
                </p>
                <p className="text-xs text-[var(--cadence-ink-soft)]">
                  Tap Add Exercise to pick from the 51 offline curated movements, or choose a weekly split preset above.
                </p>
              </div>
            ) : (
              currentGymDay.exercises.map((slot, idx) => {
                const ex = EXERCISE_BY_ID[slot.exerciseId];
                if (!ex) return null;
                const hist = computeExerciseProgressionAndPR(slot.exerciseId, workoutLogs, weightUnit);

                return (
                  <div key={`${slot.exerciseId}_${idx}`} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-[var(--cadence-ink)]">
                            {ex.name}
                          </h3>
                          <span className="text-xs text-[var(--cadence-ink-soft)]">
                            {ex.primaryMuscles.join(', ')} · {ex.equipment} · {ex.level}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--cadence-ink-soft)]">{ex.formCue}</p>
                        {hist.overloadHint && (
                          <p className="text-[11px] font-mono text-[#15803D] dark:text-[#34D399]">
                            {hist.overloadHint}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          void saveGymDay({
                            ...currentGymDay,
                            exercises: currentGymDay.exercises.filter((_, i) => i !== idx),
                          })
                        }
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-[var(--cadence-ink-soft)] hover:text-[#B91C1C]"
                        aria-label={`Remove ${ex.name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 text-xs">
                      <label className="inline-flex items-center gap-1 text-[var(--cadence-ink-soft)]">
                        <span>Sets</span>
                        <input
                          type="number"
                          min={1}
                          max={8}
                          value={slot.sets}
                          onChange={(e) =>
                            void handleUpdateSlot(idx, {
                              sets: Math.max(1, Math.min(8, Number(e.target.value) || 1)),
                            })
                          }
                          className="w-14 min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 font-mono text-[var(--cadence-ink)] md-compact"
                        />
                      </label>
                      <label className="inline-flex items-center gap-1 text-[var(--cadence-ink-soft)]">
                        <span>Reps</span>
                        <input
                          value={slot.reps}
                          onChange={(e) => void handleUpdateSlot(idx, { reps: e.target.value })}
                          className="w-20 min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 font-mono text-[var(--cadence-ink)] md-compact"
                        />
                      </label>
                      <label className="inline-flex items-center gap-1 text-[var(--cadence-ink-soft)]">
                        <span>{weightUnit}</span>
                        <input
                          type="number"
                          min={0}
                          max={1100}
                          step={weightUnit === 'lb' ? 5 : 2.5}
                          value={displayWeightValue(slot.weightKg, weightUnit)}
                          onChange={(e) => {
                            const rawVal = Math.max(0, Number(e.target.value) || 0);
                            const asKg = weightUnit === 'lb' ? lbToKg(rawVal) : rawVal;
                            void handleUpdateSlot(idx, { weightKg: asKg });
                          }}
                          className="w-20 min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 font-mono text-[var(--cadence-ink)] md-compact"
                        />
                      </label>
                      {ex.substitutions.length > 0 && (
                        <span className="text-[11px] text-[var(--cadence-ink-soft)] ml-auto">
                          Swaps:{' '}
                          {ex.substitutions
                            .slice(0, 2)
                            .map((id) => EXERCISE_BY_ID[id]?.name)
                            .filter(Boolean)
                            .join(', ')}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </section>

          {/* Recent Workout Logs (multi-session per day supported) */}
          <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--cadence-ink)] flex items-center gap-2">
                <History className="w-4 h-4 text-[var(--cadence-accent-text)]" />
                <span>Recent Workout Logs</span>
              </h2>
              <span className="text-xs text-[var(--cadence-ink-soft)]">
                {workoutLogs.length} total logged · Drives calendar check marks
              </span>
            </div>
            {recentWorkouts.length === 0 ? (
              <p className="text-xs text-[var(--cadence-ink-soft)]">
                No sessions logged yet. Tap Start Workout above to log sets, track PRs, and mark today’s calendar.
              </p>
            ) : (
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                {recentWorkouts.map((log) => {
                  const totalCompletedSets = log.exercises.reduce((sum, e) => sum + e.completedSets, 0);
                  const prCount = log.exercises.filter((e) => e.prHit).length;
                  return (
                    <div key={log.id} className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-xs">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[var(--cadence-ink)]">
                            {log.focusTitle}
                          </span>
                          <span className="font-mono text-[var(--cadence-ink-soft)]">
                            {log.dateLocal} (#{log.sessionIndex})
                          </span>
                          {prCount > 0 && (
                            <span className="font-semibold text-[#B45309] dark:text-[#FBBF24]">
                              {prCount} PR{prCount === 1 ? '' : 's'}
                            </span>
                          )}
                        </div>
                        <div className="text-[var(--cadence-ink-soft)]">
                          {log.exercises.length} exercises · {totalCompletedSets} sets completed
                          {log.durationMinutes ? ` · ${log.durationMinutes} min` : ''}
                        </div>
                        {log.notes && (
                          <div className="text-[var(--cadence-ink-soft)]">{log.notes}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void deleteWorkoutLog(log.id)}
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-[var(--cadence-ink-soft)] hover:text-[#B91C1C]"
                        aria-label={`Delete workout ${log.id}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ---------------- HOSTEL MESS TAB ---------------- */}
      {subtab === 'mess' && (
        <div className="space-y-4">
          {/* Mess Controls: 1–4 Week Rotation, Dietary Filter, Photo/PDF Import, Hydration/Protein Bar */}
          <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="inline-flex items-center gap-1.5 text-[var(--cadence-ink-soft)]">
                  <span>Rotation:</span>
                  <select
                    aria-label="Mess menu rotation weeks"
                    value={Math.max(1, Math.min(4, messSchedule.cycleWeeks || 1))}
                    onChange={(e) => {
                      const cw = Number(e.target.value);
                      setMessWeekIdx(0);
                      void saveMessSchedule({ ...messSchedule, cycleWeeks: cw });
                    }}
                    className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 md-compact"
                  >
                    <option value={1}>1-week menu</option>
                    <option value={2}>2-week rotating</option>
                    <option value={3}>3-week rotating</option>
                    <option value={4}>4-week rotating</option>
                  </select>
                </label>

                <label className="inline-flex items-center gap-1.5 text-[var(--cadence-ink-soft)]">
                  <span>Cycle start:</span>
                  <input
                    type="date"
                    value={messSchedule.cycleStartDate}
                    onChange={(e) => {
                      if (e.target.value) {
                        void saveMessSchedule({ ...messSchedule, cycleStartDate: e.target.value });
                      }
                    }}
                    className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 font-mono text-xs md-compact"
                  />
                </label>

                <label className="inline-flex items-center gap-1.5 text-[var(--cadence-ink-soft)]">
                  <span>Diet:</span>
                  <select
                    aria-label="Dietary filter"
                    value={messDietaryFilter}
                    onChange={(e) =>
                      void updateProfile({ messDietaryFilter: e.target.value as MessDietaryFilter })
                    }
                    className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 md-compact"
                  >
                    <option value="all">All dishes</option>
                    <option value="veg">Veg only</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="non_veg">Non-veg</option>
                  </select>
                </label>

                {messSchedule.cycleWeeks > 1 && (
                  <div className="inline-flex gap-1 p-0.5 rounded-lg bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)]">
                    {Array.from({ length: Math.max(1, Math.min(4, messSchedule.cycleWeeks)) }, (_, w) => (
                      <button
                        key={w}
                        type="button"
                        onClick={() => setMessWeekIdx(w)}
                        className={`min-h-[44px] px-2.5 rounded-md font-medium ${
                          messWeekIdx === w
                            ? 'bg-white dark:bg-[var(--cadence-bg-soft)] text-[var(--cadence-ink)]'
                            : 'text-[var(--cadence-ink-soft)]'
                        }`}
                      >
                        Week {w + 1}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <label className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1.5 cursor-pointer">
                {messImporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileUp className="w-4 h-4 text-[#15803D]" />}
                <span>Import Mess Photo / PDF</span>
                <input
                  data-testid="mess-photo-import-input"
                  type="file"
                  accept="image/*,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleMessPhotoImport(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {/* Favorite Dishes Quick Bar */}
            <div className="pt-3 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)] space-y-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-[var(--cadence-ink-soft)]">Favorite dishes (★ highlighted):</span>
                <input
                  value={favoriteDishInput}
                  onChange={(e) => setFavoriteDishInput(e.target.value)}
                  placeholder="e.g. Paneer, Dosa, Biryani"
                  className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5 text-xs md-compact"
                />
                <button
                  type="button"
                  onClick={() => {
                    const clean = favoriteDishInput.trim();
                    if (!clean) return;
                    if (!messFavoriteDishes.some((d) => d.toLowerCase() === clean.toLowerCase())) {
                      void updateProfile({ messFavoriteDishes: [...messFavoriteDishes, clean] });
                    }
                    setFavoriteDishInput('');
                  }}
                  className="min-h-[44px] px-3 rounded-lg cadence-accent-bg text-white font-medium"
                >
                  Add Favorite
                </button>
              </div>
              {messFavoriteDishes.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {messFavoriteDishes.map((fav) => (
                    <span
                      key={fav}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#F59E0B]/40 bg-[#FEF3C7]/60 dark:bg-[#451A03]/50 px-2 py-0.5 text-[#B45309] dark:text-[#FBBF24]"
                    >
                      <span>★ {fav}</span>
                      <button
                        type="button"
                        aria-label={`Remove favorite ${fav}`}
                        onClick={() =>
                          void updateProfile({
                            messFavoriteDishes: messFavoriteDishes.filter((x) => x !== fav),
                          })
                        }
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Today's Hydration & Protein Quick Bar */}
            <div className="pt-3 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="font-mono text-[var(--cadence-ink)]">
                Today: <span className="font-bold">{(todayMetric?.waterLiters ?? 0).toFixed(2)} L</span> water ·{' '}
                <span className="font-bold">{todayMetric?.proteinGrams ?? 0} g</span> protein
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const next = Math.round(((todayMetric?.waterLiters ?? 0) + 0.25) * 100) / 100;
                    await saveDailyMetric({ dateLocal: todayParts.dateLocal, waterLiters: next, source: 'manual' });
                  }}
                  className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] font-medium inline-flex items-center gap-1"
                >
                  <Droplets className="w-3.5 h-3.5 text-[var(--cadence-accent-text)]" />
                  <span>+250ml</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const next = (todayMetric?.proteinGrams ?? 0) + 20;
                    await saveDailyMetric({ dateLocal: todayParts.dateLocal, proteinGrams: next, source: 'manual' });
                  }}
                  className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] font-medium"
                >
                  +20g Protein
                </button>
              </div>
            </div>
          </section>

          {/* Mess Photo/PDF Import Review Sheet (S5b: Never auto-saves, flags low-confidence rows) */}
          {messImportDraft && (
            <section
              data-testid="mess-import-review-sheet"
              className="rounded-2xl bg-[var(--cadence-bg-soft)] border-2 border-[var(--cadence-accent)] p-5 space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-eyebrow">MESS IMPORT</div>
                  <h2 className="text-display-sm">
                    Review Imported Mess Menu ({messImportDraft.rows.length} meal{messImportDraft.rows.length === 1 ? '' : 's'})
                  </h2>
                  <p className="text-xs text-[var(--cadence-ink-soft)]">
                    Nothing has been saved yet. Check any flagged low-confidence rows and confirm to merge into your menu.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMessImportDraft(null)}
                    className="min-h-[44px] px-3 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink-soft)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="mess-import-confirm-btn"
                    onClick={() => void handleConfirmMessImport()}
                    className="min-h-[44px] px-4 rounded-xl bg-[#15803D] text-white text-xs font-semibold hover:bg-[#166534]"
                  >
                    Save Confirmed Menu
                  </button>
                </div>
              </div>
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] max-h-[420px] overflow-y-auto">
                {messImportDraft.rows.map((row, rIdx) => (
                  <div key={`${row.weekIndex}_${row.dayOfWeek}_${row.type}_${rIdx}`} className="py-3 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[var(--cadence-ink)]">
                          Week {row.weekIndex + 1} · {DAY_LABELS[row.dayOfWeek]} · {row.type}
                        </span>
                        <span className="font-mono text-[var(--cadence-ink-soft)]">
                          {row.startLocal}–{row.endLocal}
                        </span>
                        {row.confidence === 'low' && (
                          <span
                            data-testid="mess-import-low-confidence"
                            className="font-semibold text-[#B45309] dark:text-[#FBBF24]"
                          >
                            Low confidence · Check
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setMessImportDraft((prev) =>
                            prev ? { ...prev, rows: prev.rows.filter((_, idx) => idx !== rIdx) } : null
                          )
                        }
                        className="min-h-[44px] px-2 inline-flex items-center text-[#B91C1C] hover:underline"
                      >
                        Remove
                      </button>
                    </div>
                    <input
                      value={row.items.join(', ')}
                      onChange={(e) => {
                        const nextItems = e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean);
                        setMessImportDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                rows: prev.rows.map((item, idx) =>
                                  idx === rIdx ? { ...item, items: nextItems, confidence: 'high' } : item
                                ),
                              }
                            : null
                        );
                      }}
                      className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 text-xs md-compact"
                    />
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 4 Meal Cards for Selected Day */}
          <section className="rounded-2xl cadence-panel overflow-hidden divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
            {dayMeals.map((meal) => {
              const isSkippedToday = selectedDow === todayParts.weekday && todaySkippedMeals.includes(meal.type);
              const filteredItems = meal.items.filter((d) => dishMatchesDietaryFilter(d, messDietaryFilter));
              const hiddenDietCount = meal.items.length - filteredItems.length;

              return (
                <div key={meal.type} className={`p-4 space-y-2.5 ${isSkippedToday ? 'opacity-65' : ''}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h3 className={`text-sm font-semibold text-[var(--cadence-ink)] ${isSkippedToday ? 'line-through' : ''}`}>
                        {meal.type}
                      </h3>
                      <span className="font-mono text-xs text-[var(--cadence-ink-soft)]">
                        {formatTimeDisplay(meal.startLocal)} – {formatTimeDisplay(meal.endLocal)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedDow === todayParts.weekday && (
                        <button
                          type="button"
                          data-testid={`mess-skip-toggle-${meal.type}`}
                          onClick={() => void skipMeal(todayParts.dateLocal, meal.type)}
                          className={`min-h-[44px] px-2.5 rounded-lg border text-xs font-medium ${
                            isSkippedToday
                              ? 'bg-[#FEF3C7] dark:bg-[#451A03] border-[#F59E0B]/40 text-[#B45309] dark:text-[#FBBF24]'
                              : 'border-[var(--cadence-border)] dark:border-[var(--cadence-border)] text-[var(--cadence-ink-soft)]'
                          }`}
                        >
                          {isSkippedToday ? 'Skipped Today (Undo)' : 'Skip Today'}
                        </button>
                      )}
                      <input
                        type="time"
                        aria-label={`${meal.type} start time`}
                        value={meal.startLocal}
                        onChange={(e) => void updateMeal(meal.type, { startLocal: e.target.value })}
                        className="rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 py-1 text-xs md-compact"
                      />
                      <input
                        type="time"
                        aria-label={`${meal.type} end time`}
                        value={meal.endLocal}
                        onChange={(e) => void updateMeal(meal.type, { endLocal: e.target.value })}
                        className="rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 py-1 text-xs md-compact"
                      />
                      {hasGoogleToken && (
                        <button
                          type="button"
                          onClick={() => handleScheduleMealAlert(meal)}
                          className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-1"
                          title="Create recurring native alert on Cadence Google Calendar"
                        >
                          <Bell className="w-3.5 h-3.5 text-[#15803D]" />
                          <span>Cal Alert</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    value={meal.items.join(', ')}
                    onChange={(e) =>
                      void updateMeal(meal.type, {
                        items: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="Comma-separated dishes (e.g. Poha, Boiled Eggs, Chai)"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 text-sm md-compact"
                  />
                  {meal.items.length > 0 && (
                    <>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--cadence-ink-soft)]">
                        {filteredItems.map((dish, dIdx) => {
                          const fav = isFavoriteDish(dish, messFavoriteDishes);
                          return (
                            <span
                              key={`${dish}_${dIdx}`}
                              className={fav ? 'font-semibold text-[#B45309] dark:text-[#FBBF24]' : ''}
                            >
                              {fav ? `★ ${dish}` : dish}
                              {dIdx < filteredItems.length - 1 ? ',' : ''}
                            </span>
                          );
                        })}
                        {hiddenDietCount > 0 && (
                          <span className="text-[11px] text-[var(--cadence-ink-soft)]">
                            ({hiddenDietCount} hidden by {messDietaryFilter} filter)
                          </span>
                        )}
                      </div>
                      <MessNutritionBadge dish={filteredItems[0]} />
                    </>
                  )}
                </div>
              );
            })}
          </section>

          {/* Mess Off-Dates Manager (W4) */}
          <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
              Mess Closed / Off-Dates (vacation or maintenance days)
            </h2>
            <div className="flex flex-wrap gap-2">
              <input
                type="date"
                value={offDateInput}
                onChange={(e) => setOffDateInput(e.target.value)}
                className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
              />
              <button
                type="button"
                onClick={() => {
                  if (!offDateInput) return;
                  if (!messSchedule.offDates.includes(offDateInput)) {
                    void saveMessSchedule({
                      ...messSchedule,
                      offDates: [...messSchedule.offDates, offDateInput].sort(),
                    });
                  }
                  setOffDateInput('');
                }}
                className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium"
              >
                Add Off-Date
              </button>
            </div>
            {messSchedule.offDates.length > 0 && (
              <div className="flex flex-wrap gap-2 text-xs">
                {messSchedule.offDates.map((d) => (
                  <span
                    key={d}
                    className="inline-flex items-center gap-1.5 font-mono text-[var(--cadence-ink-soft)] border-[var(--cadence-border)] rounded-lg px-2.5 py-1"
                  >
                    <span>{d}</span>
                    <button
                      type="button"
                      onClick={() =>
                        void saveMessSchedule({
                          ...messSchedule,
                          offDates: messSchedule.offDates.filter((x) => x !== d),
                        })
                      }
                      className="text-[#B91C1C]"
                      aria-label={`Remove ${d}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* My Week: Mon–Sun, gym + mess + supplements per day, editable focus */}
      {subtab === 'week' && (
        <div className="space-y-3">
          <div className="text-eyebrow">MY WEEK</div>
          <div className="grid grid-cols-2 gap-1.5 md:grid-cols-4 xl:grid-cols-7">
            {DAY_LABELS.map((dl, dayOfWeek) => {
              const dayGym = gymDays.find((g) => g.dayOfWeek === dayOfWeek);
              const messKey = `w0_d${dayOfWeek}`;
              const dayMealsW: MessMeal[] = messSchedule.days[messKey] ?? [];
              const daySups = supplements.filter((s) => s.reminderEnabled && s.daysOfWeek.includes(dayOfWeek));
              const isToday = dayOfWeek === todayParts.weekday;
              return (
                <MyWeekDayCard
                  key={dl}
                  dayLabel={dl}
                  dayOfWeek={dayOfWeek}
                  isToday={isToday}
                  dayGym={dayGym}
                  meals={dayMealsW}
                  supplements={daySups}
                  onSaveFocus={saveDayFocus}
                />
              );
            })}
          </div>
          <p className="text-[10px] text-[var(--cadence-ink-soft)] text-center">
            Tap a day to edit its gym focus. Meals/supplements are view-only here; edit them on the Gym / Mess tabs.
          </p>
        </div>
      )}

      {/* Curated Exercise Picker Modal (51 hand-written offline exercises, W8) */}
      {showExercisePicker && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full sm:max-w-lg max-h-[90dvh] flex flex-col rounded-t-2xl sm:rounded-2xl cadence-panel overflow-hidden overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex items-center justify-between">
              <div>
                <div className="text-eyebrow">EXERCISE LIBRARY</div>
                <h2 className="text-display-sm">Curated Exercise Library (50 Offline)</h2>
                <p className="text-xs text-[var(--cadence-ink-soft)]">
                  Tap any movement to add to {activeWorkout ? 'your active workout' : `${DAY_LABELS[selectedDow]}’s split`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowExercisePicker(false)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[var(--cadence-ink-soft)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-5 py-2.5 border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex gap-1.5 overflow-x-auto">
              {['All', 'Chest', 'Back', 'Shoulders', 'Legs', 'Arms', 'Core', 'Conditioning'].map((mg) => (
                <button
                  key={mg}
                  type="button"
                  onClick={() => setMuscleFilter(mg)}
                  className={`min-h-[44px] px-3 rounded-lg text-xs font-medium shrink-0 ${
                    muscleFilter === mg
                      ? 'cadence-accent-bg text-white'
                      : 'bg-[var(--cadence-bg-soft)] text-[var(--cadence-ink-soft)]'
                  }`}
                >
                  {mg}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#E4E7EF] dark:divide-[#262B38] pb-safe">
              {CURATED_EXERCISES.filter((e) => muscleFilter === 'All' || e.muscleGroup === muscleFilter).map((ex) => (
                <button
                  key={ex.id}
                  type="button"
                  onClick={() => void handleAddExercise(ex.id)}
                  className="w-full text-left px-5 py-3 hover:bg-[var(--cadence-bg-soft)] dark:hover:bg-[var(--cadence-bg-soft)] flex items-start justify-between gap-3"
                >
                  <div className="space-y-0.5">
                    <div className="text-sm font-semibold text-[var(--cadence-ink)]">{ex.name}</div>
                    <div className="text-xs text-[var(--cadence-ink-soft)]">
                      {ex.primaryMuscles.join(', ')} · {ex.equipment} · {ex.defaultSets}×{ex.defaultReps} · {ex.level}
                    </div>
                    <div className="text-[11px] text-[var(--cadence-ink-soft)]">{ex.formCue}</div>
                  </div>
                  <Plus className="w-4 h-4 text-[var(--cadence-accent-text)] shrink-0 mt-1" />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
