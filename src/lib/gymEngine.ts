import { CURATED_EXERCISES, EXERCISE_BY_ID } from '../data/exercises';
import { addDaysToLocalDate, dayOfWeekForLocalDate } from './dates';
import { getNextWorkoutSessionIndex } from './semesterCalendar';
import {
  DEFAULT_GYM_EQUIPMENT,
  type CuratedExercise,
  type CuratedMuscleGroup,
  type DailyMetric,
  type GymDay,
  type GymEquipmentType,
  type WeightUnit,
  type WorkoutLog,
  type WorkoutLogExercise,
  type WorkoutSetEntry,
} from '../types/cadence';

export const FITNESS_DISCLAIMER = 'Informational only — not medical advice.';
export const KG_TO_LB_FACTOR = 2.20462262185;

// ---------------- Unit Conversion (kg <-> lb) ----------------

export function kgToLb(kg: number): number {
  if (!Number.isFinite(kg) || kg <= 0) return 0;
  return Math.round(kg * KG_TO_LB_FACTOR * 100) / 100;
}

export function lbToKg(lb: number): number {
  if (!Number.isFinite(lb) || lb <= 0) return 0;
  return Math.round((lb / KG_TO_LB_FACTOR) * 100) / 100;
}

export function displayWeightValue(weightKg: number, unit: WeightUnit): number {
  if (!Number.isFinite(weightKg) || weightKg <= 0) return 0;
  if (unit === 'lb') {
    return Math.round(weightKg * KG_TO_LB_FACTOR * 10) / 10;
  }
  return Math.round(weightKg * 100) / 100;
}

export function formatWeight(weightKg: number, unit: WeightUnit): string {
  if (!Number.isFinite(weightKg) || weightKg <= 0) return 'BW';
  const val = displayWeightValue(weightKg, unit);
  return `${val} ${unit}`;
}

// ---------------- Rest Timer End-Timestamp Math ----------------

export function createRestTimerEndMs(durationSeconds: number, nowMs: number = Date.now()): number {
  const clamped = Math.max(1, Math.min(3600, Math.round(durationSeconds)));
  return nowMs + clamped * 1000;
}

export function computeRestRemainingSeconds(endsAtMs: number | null, nowMs: number = Date.now()): number {
  if (endsAtMs === null || !Number.isFinite(endsAtMs)) return 0;
  const diffMs = endsAtMs - nowMs;
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / 1000);
}

// ---------------- Multi-Session Log ID Helper ----------------

export function buildWorkoutLogId(
  dateLocal: string,
  existingLogs: WorkoutLog[]
): { id: string; sessionIndex: number } {
  const sessionIndex = getNextWorkoutSessionIndex(existingLogs, dateLocal);
  return {
    id: `${dateLocal}_${sessionIndex}`,
    sessionIndex,
  };
}

// ---------------- Recovery Summary (14-Day Personal Baseline) ----------------

export interface MetricVsBaseline {
  today: number | null;
  avg14d: number | null;
  delta: number | null;
  sampleDays: number;
  summary: string;
}

export interface RecoverySummary {
  dateLocal: string;
  historyDays: number;
  hasFull14DayBaseline: boolean;
  baselineProgressLabel: string;
  sleep: MetricVsBaseline;
  steps: MetricVsBaseline;
  restingHr: MetricVsBaseline;
  lowSleep: boolean; // sleepHours < 6
  elevatedRhr: boolean; // today RHR >= baseline + 5 bpm
  status: 'good' | 'moderate' | 'take_it_easy' | 'no_data';
  headline: string;
  guidance: string;
  disclaimer: string;
}

function computeAvg(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  return Math.round((sum / values.length) * 10) / 10;
}

export function computeRecoverySummary(
  dailyMetrics: DailyMetric[],
  todayLocal: string
): RecoverySummary {
  const todayMetric = dailyMetrics.find((m) => m.dateLocal === todayLocal);
  const windowStart = addDaysToLocalDate(todayLocal, -14);
  const windowEnd = addDaysToLocalDate(todayLocal, -1);

  const baselineRows = dailyMetrics.filter(
    (m) => m.dateLocal >= windowStart && m.dateLocal <= windowEnd
  );

  const sleepVals = baselineRows
    .map((m) => m.sleepHours)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  const stepsVals = baselineRows
    .map((m) => m.steps)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const rhrVals = baselineRows
    .map((m) => m.restingHeartRateBpm)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

  const sleepAvg = computeAvg(sleepVals);
  const stepsAvg = stepsVals.length > 0 ? Math.round(stepsVals.reduce((a, b) => a + b, 0) / stepsVals.length) : null;
  const rhrAvg = computeAvg(rhrVals);

  const todaySleep = typeof todayMetric?.sleepHours === 'number' ? todayMetric.sleepHours : null;
  const todaySteps = typeof todayMetric?.steps === 'number' ? todayMetric.steps : null;
  const todayRhr = typeof todayMetric?.restingHeartRateBpm === 'number' ? todayMetric.restingHeartRateBpm : null;

  const sleepDelta = todaySleep !== null && sleepAvg !== null ? Math.round((todaySleep - sleepAvg) * 10) / 10 : null;
  const stepsDelta = todaySteps !== null && stepsAvg !== null ? Math.round(todaySteps - stepsAvg) : null;
  const rhrDelta = todayRhr !== null && rhrAvg !== null ? Math.round((todayRhr - rhrAvg) * 10) / 10 : null;

  const sleepSummary =
    todaySleep === null
      ? sleepAvg !== null
        ? `No sleep logged today · 14d avg ${sleepAvg}h`
        : 'No sleep logged yet'
      : sleepDelta !== null
        ? `${todaySleep}h (${sleepDelta >= 0 ? '+' : ''}${sleepDelta}h vs 14d avg ${sleepAvg}h)`
        : `${todaySleep}h logged`;

  const stepsSummary =
    todaySteps === null
      ? stepsAvg !== null
        ? `No steps today · 14d avg ${stepsAvg.toLocaleString('en-IN')}`
        : 'No steps logged yet'
      : stepsDelta !== null
        ? `${todaySteps.toLocaleString('en-IN')} (${stepsDelta >= 0 ? '+' : ''}${stepsDelta.toLocaleString('en-IN')} vs 14d avg)`
        : `${todaySteps.toLocaleString('en-IN')} steps`;

  const rhrSummary =
    todayRhr === null
      ? rhrAvg !== null
        ? `No RHR today · 14d avg ${rhrAvg} bpm`
        : 'No resting HR yet'
      : rhrDelta !== null
        ? `${todayRhr} bpm (${rhrDelta >= 0 ? '+' : ''}${rhrDelta} vs 14d avg ${rhrAvg})`
        : `${todayRhr} bpm`;

  const lowSleep = todaySleep !== null && todaySleep < 6;
  const elevatedRhr = rhrDelta !== null && rhrDelta >= 5;
  const hasAnyToday = todaySleep !== null || todaySteps !== null || todayRhr !== null;

  let status: RecoverySummary['status'] = 'no_data';
  let headline = 'Log sleep or sync Apple Health for recovery trends';
  let guidance = 'Once sleep, steps, and resting heart rate arrive, Cadence compares today to your 14-day personal average.';

  if (hasAnyToday) {
    if (lowSleep && elevatedRhr) {
      status = 'take_it_easy';
      headline = 'Lighter day suggested';
      guidance = `Sleep (${todaySleep}h) is under 6h and resting HR is +${rhrDelta} bpm above your 14-day average — consider lighter sets or mobility.`;
    } else if (lowSleep) {
      status = 'take_it_easy';
      headline = 'Short sleep last night';
      guidance = `You logged ${todaySleep}h sleep (<6h). Trimming 1 set per movement keeps effort manageable today.`;
    } else if (elevatedRhr) {
      status = 'moderate';
      headline = 'Resting HR slightly higher than usual';
      guidance = `Resting HR is ${rhrDelta} bpm above your 14-day average — warm up well and pace rest intervals.`;
    } else {
      status = 'good';
      headline = 'Steady recovery vs 14-day baseline';
      guidance =
        todaySleep !== null && todaySleep >= 7
          ? `Solid ${todaySleep}h sleep — you are set for normal planned training volume.`
          : 'Metrics are near your 14-day baseline — proceed with your usual plan.';
    }
  }

  const uniqueHistoryDates = new Set(
    dailyMetrics
      .filter(
        (m) =>
          m.dateLocal >= windowStart &&
          m.dateLocal <= todayLocal &&
          (typeof m.sleepHours === 'number' ||
            typeof m.steps === 'number' ||
            typeof m.restingHeartRateBpm === 'number')
      )
      .map((m) => m.dateLocal)
  );
  const historyDays = Math.min(14, uniqueHistoryDates.size);
  const hasFull14DayBaseline = historyDays >= 14;
  const baselineProgressLabel = hasFull14DayBaseline
    ? '14-day baseline active'
    : `Collecting data (${historyDays} of 14 days)`;

  return {
    dateLocal: todayLocal,
    historyDays,
    hasFull14DayBaseline,
    baselineProgressLabel,
    sleep: { today: todaySleep, avg14d: sleepAvg, delta: sleepDelta, sampleDays: sleepVals.length, summary: sleepSummary },
    steps: { today: todaySteps, avg14d: stepsAvg, delta: stepsDelta, sampleDays: stepsVals.length, summary: stepsSummary },
    restingHr: { today: todayRhr, avg14d: rhrAvg, delta: rhrDelta, sampleDays: rhrVals.length, summary: rhrSummary },
    lowSleep,
    elevatedRhr,
    status,
    headline,
    guidance,
    disclaimer: FITNESS_DISCLAIMER,
  };
}

// ---------------- Deterministic Exercise Selection (Equipment + Rotation + 48h/Sleep Recovery) ----------------

export interface RecentlyTrainedMuscleInfo {
  muscleGroup: CuratedMuscleGroup;
  lastDateLocal: string;
  focusTitle: string;
}

export function getRecentlyTrainedMuscleGroups(
  workoutLogs: WorkoutLog[],
  todayLocal: string
): Map<CuratedMuscleGroup, RecentlyTrainedMuscleInfo> {
  const twoDaysAgo = addDaysToLocalDate(todayLocal, -2);
  const yesterday = addDaysToLocalDate(todayLocal, -1);
  const recent = new Map<CuratedMuscleGroup, RecentlyTrainedMuscleInfo>();

  const sorted = [...workoutLogs]
    .filter((log) => log.dateLocal >= twoDaysAgo && log.dateLocal <= yesterday)
    .sort((a, b) => b.dateLocal.localeCompare(a.dateLocal));

  for (const log of sorted) {
    const setsByGroup = new Map<CuratedMuscleGroup, number>();
    for (const exEntry of log.exercises) {
      const curated = EXERCISE_BY_ID[exEntry.exerciseId];
      if (!curated) continue;
      if (curated.muscleGroup === 'Conditioning' || curated.muscleGroup === 'Core') continue;
      const done = exEntry.completedSets > 0 ? exEntry.completedSets : exEntry.sets;
      setsByGroup.set(curated.muscleGroup, (setsByGroup.get(curated.muscleGroup) ?? 0) + done);
    }
    for (const [mg, totalSets] of setsByGroup.entries()) {
      if (totalSets >= 2 && !recent.has(mg)) {
        recent.set(mg, {
          muscleGroup: mg,
          lastDateLocal: log.dateLocal,
          focusTitle: log.focusTitle,
        });
      }
    }
  }
  return recent;
}

/** Deterministic ISO week index for rotation seed (independent of timezone) */
export function getIsoWeekIndex(dateLocal: string): number {
  const [y, m, d] = dateLocal.split('-').map(Number);
  if (!y || !m || !d) return 0;
  const utc = Date.UTC(y, m - 1, d);
  const jan4 = Date.UTC(y, 0, 4);
  const daysSince = Math.floor((utc - jan4) / 86400000);
  return Math.floor((daysSince + 7) / 7) + y * 53;
}

export interface SelectedExerciseRecommendation {
  exercise: CuratedExercise;
  plannedSets: number;
  recommendedSets: number;
  reps: string;
  restSeconds: number;
  weightKg: number;
  swappedFromId?: string;
  swapReason?: string;
  rotated?: boolean;
  volumeReduced?: boolean;
}

export interface DailyWorkoutSelection {
  dateLocal: string;
  dayOfWeek: number;
  focusTitle: string;
  isRestDay: boolean;
  exercises: SelectedExerciseRecommendation[];
  reasons: string[];
  recoveryAdjusted: boolean;
  lowSleepDetected: boolean;
  recentlyTrainedMuscles: CuratedMuscleGroup[];
  disclaimer: string;
}

function findMatchingSubstitute(
  original: CuratedExercise,
  allowedSet: Set<GymEquipmentType>,
  usedIds: Set<string>
): CuratedExercise | null {
  for (const subId of original.substitutions) {
    const sub = EXERCISE_BY_ID[subId];
    if (sub && allowedSet.has(sub.equipmentCategory) && !usedIds.has(sub.id)) {
      return sub;
    }
  }
  const sameGroup = CURATED_EXERCISES.find(
    (c) =>
      c.id !== original.id &&
      c.muscleGroup === original.muscleGroup &&
      allowedSet.has(c.equipmentCategory) &&
      !usedIds.has(c.id)
  );
  if (sameGroup) return sameGroup;
  // Last-resort bodyweight fallback in any category if user only selected bodyweight
  return (
    CURATED_EXERCISES.find(
      (c) => c.muscleGroup === original.muscleGroup && !usedIds.has(c.id)
    ) ?? null
  );
}

export function selectBestExercisesForDay(params: {
  gymDay: GymDay | undefined;
  dateLocal: string;
  availableEquipment?: GymEquipmentType[];
  workoutLogs: WorkoutLog[];
  dailyMetrics: DailyMetric[];
  recoverySuggestionsEnabled?: boolean;
  defaultRestSeconds?: number;
}): DailyWorkoutSelection {
  const {
    gymDay,
    dateLocal,
    workoutLogs,
    dailyMetrics,
    recoverySuggestionsEnabled = true,
    defaultRestSeconds = 90,
  } = params;

  const dow = gymDay?.dayOfWeek ?? dayOfWeekForLocalDate(dateLocal);
  const equipmentList =
    params.availableEquipment && params.availableEquipment.length > 0
      ? params.availableEquipment
      : DEFAULT_GYM_EQUIPMENT;
  const allowedSet = new Set<GymEquipmentType>(equipmentList);

  const focusTitle = gymDay?.focusTitle || 'Rest & Mobility';
  const rawSlots = gymDay?.exercises ?? [];
  const isRestDay =
    rawSlots.length === 0 ||
    rawSlots.every((s) => {
      const ex = EXERCISE_BY_ID[s.exerciseId];
      return !ex || ex.muscleGroup === 'Conditioning';
    });

  const recovery = computeRecoverySummary(dailyMetrics, dateLocal);
  const recentMuscles = getRecentlyTrainedMuscleGroups(workoutLogs, dateLocal);
  const weekSeed = getIsoWeekIndex(dateLocal);
  const reasons: string[] = [];
  const usedIds = new Set<string>();
  const recommendations: SelectedExerciseRecommendation[] = [];
  const overlappingMuscles = new Set<CuratedMuscleGroup>();

  let recoveryAdjusted = false;
  if (recoverySuggestionsEnabled && recovery.lowSleep) {
    recoveryAdjusted = true;
    reasons.push(
      `Last night’s sleep was ${recovery.sleep.today}h (<6h) — reduced volume by 1 set per exercise for recovery.`
    );
  }

  for (let idx = 0; idx < rawSlots.length; idx++) {
    const slot = rawSlots[idx];
    const baseEx = EXERCISE_BY_ID[slot.exerciseId];
    if (!baseEx) continue;

    let chosen: CuratedExercise = baseEx;
    let swappedFromId: string | undefined;
    let swapReason: string | undefined;
    let rotated = false;

    // 1. Equipment availability filter
    if (!allowedSet.has(chosen.equipmentCategory)) {
      const sub = findMatchingSubstitute(chosen, allowedSet, usedIds);
      if (sub) {
        swappedFromId = chosen.id;
        swapReason = `Swapped from ${chosen.name} (${chosen.equipmentCategory}) to match your equipment`;
        chosen = sub;
        reasons.push(`${swapReason} → ${sub.name}.`);
      }
    }

    // 2. Deterministic weekly rotation for accessory movements (idx >= 1, not Conditioning)
    if (!swappedFromId && idx >= 1 && chosen.muscleGroup !== 'Conditioning') {
      const eligibleSubs = chosen.substitutions
        .map((id) => EXERCISE_BY_ID[id])
        .filter(
          (ex): ex is CuratedExercise =>
            Boolean(ex) &&
            ex.muscleGroup === chosen.muscleGroup &&
            allowedSet.has(ex.equipmentCategory) &&
            !usedIds.has(ex.id)
        );
      // Rotate every odd week on alternating accessory slots so exercises stay fresh without thrashing main lifts
      if (eligibleSubs.length > 0 && (weekSeed + idx) % 2 === 1) {
        const pick = eligibleSubs[(weekSeed + idx) % eligibleSubs.length];
        swappedFromId = chosen.id;
        swapReason = `Weekly rotation variety swap (from ${chosen.name})`;
        chosen = pick;
        rotated = true;
      }
    }

    // 3. Recovery awareness (48h same muscle group + <6h sleep)
    let recommendedSets = slot.sets;
    let volumeReduced = false;

    if (recoverySuggestionsEnabled) {
      if (recovery.lowSleep && chosen.muscleGroup !== 'Conditioning' && recommendedSets > 2) {
        recommendedSets = Math.max(2, recommendedSets - 1);
        volumeReduced = true;
      }

      const recentInfo = recentMuscles.get(chosen.muscleGroup);
      if (recentInfo) {
        overlappingMuscles.add(chosen.muscleGroup);
        recoveryAdjusted = true;
        if (recommendedSets > 2) {
          recommendedSets = Math.max(2, recommendedSets - 1);
          volumeReduced = true;
        }
        // On high-fatigue barbell/intermediate exercises trained within 48h, prefer a gentler machine/cable/bodyweight swap if available
        if (chosen.equipmentCategory === 'barbell' && !swappedFromId) {
          const gentleSub = chosen.substitutions
            .map((id) => EXERCISE_BY_ID[id])
            .find(
              (ex): ex is CuratedExercise =>
                Boolean(ex) &&
                ex.equipmentCategory !== 'barbell' &&
                allowedSet.has(ex.equipmentCategory) &&
                !usedIds.has(ex.id)
            );
          if (gentleSub) {
            swappedFromId = chosen.id;
            swapReason = `${chosen.muscleGroup} trained in last 48h (${recentInfo.lastDateLocal}) — lighter swap from ${chosen.name}`;
            chosen = gentleSub;
          }
        }
      }
    }

    usedIds.add(chosen.id);
    recommendations.push({
      exercise: chosen,
      plannedSets: slot.sets,
      recommendedSets,
      reps: slot.reps || chosen.defaultReps,
      restSeconds: slot.restSeconds > 0 ? slot.restSeconds : chosen.defaultRestSeconds || defaultRestSeconds,
      weightKg: chosen.id === baseEx.id ? slot.weightKg : 0,
      swappedFromId,
      swapReason,
      rotated,
      volumeReduced,
    });
  }

  for (const mg of overlappingMuscles) {
    const info = recentMuscles.get(mg);
    if (info) {
      reasons.push(
        `${mg} was trained within the last 48h (${info.lastDateLocal} · ${info.focusTitle}) — suggested lighter volume or lower-fatigue swap.`
      );
    }
  }

  if (recommendations.some((r) => r.rotated)) {
    reasons.push('Rotated accessory movements for weekly variety while keeping your primary lift consistent.');
  }

  return {
    dateLocal,
    dayOfWeek: dow,
    focusTitle,
    isRestDay,
    exercises: recommendations,
    reasons,
    recoveryAdjusted,
    lowSleepDetected: recovery.lowSleep,
    recentlyTrainedMuscles: Array.from(overlappingMuscles),
    disclaimer: FITNESS_DISCLAIMER,
  };
}

// ---------------- Progression, "Same as Last Time" Prefill & PR Detection ----------------

export function parsePrimaryRepNumber(reps: string): number {
  const match = String(reps ?? '').match(/(\d+)/);
  return match ? Math.max(1, Number(match[1])) : 8;
}

export function estimate1RmKg(weightKg: number, reps: number): number {
  if (!Number.isFinite(weightKg) || weightKg <= 0) return 0;
  const r = Math.max(1, Math.min(30, reps));
  if (r === 1) return Math.round(weightKg * 100) / 100;
  return Math.round(weightKg * (1 + r / 30) * 100) / 100;
}

export interface ExerciseHistorySummary {
  exerciseId: string;
  lastLoggedDateLocal: string | null;
  lastSets: number;
  lastReps: string;
  lastWeightKg: number;
  lastCompletedAllSets: boolean;
  lastSetLogs: WorkoutSetEntry[];
  bestWeightKg: number;
  bestE1rmKg: number;
  overloadHint: string | null;
  suggestedNextWeightKg: number | null;
}

export function computeExerciseProgressionAndPR(
  exerciseId: string,
  workoutLogs: WorkoutLog[],
  weightUnit: WeightUnit = 'kg'
): ExerciseHistorySummary {
  const ex = EXERCISE_BY_ID[exerciseId];
  const matching: Array<{ dateLocal: string; loggedAtUtc: string; entry: WorkoutLogExercise }> = [];

  for (const log of workoutLogs) {
    for (const entry of log.exercises) {
      if (entry.exerciseId === exerciseId) {
        matching.push({ dateLocal: log.dateLocal, loggedAtUtc: log.loggedAtUtc, entry });
      }
    }
  }

  matching.sort((a, b) => {
    const byDate = b.dateLocal.localeCompare(a.dateLocal);
    if (byDate !== 0) return byDate;
    return b.loggedAtUtc.localeCompare(a.loggedAtUtc);
  });

  if (matching.length === 0) {
    return {
      exerciseId,
      lastLoggedDateLocal: null,
      lastSets: ex?.defaultSets ?? 3,
      lastReps: ex?.defaultReps ?? '8-10',
      lastWeightKg: 0,
      lastCompletedAllSets: false,
      lastSetLogs: [],
      bestWeightKg: 0,
      bestE1rmKg: 0,
      overloadHint: null,
      suggestedNextWeightKg: null,
    };
  }

  let bestWeightKg = 0;
  let bestE1rmKg = 0;

  for (const m of matching) {
    const setRows = m.entry.setLogs && m.entry.setLogs.length > 0 ? m.entry.setLogs : null;
    if (setRows) {
      for (const s of setRows) {
        if (!s.completed) continue;
        if (s.weightKg > bestWeightKg) bestWeightKg = s.weightKg;
        const e1rm = estimate1RmKg(s.weightKg, parsePrimaryRepNumber(s.reps));
        if (e1rm > bestE1rmKg) bestE1rmKg = e1rm;
      }
    } else if (m.entry.completedSets > 0) {
      if (m.entry.weightKg > bestWeightKg) bestWeightKg = m.entry.weightKg;
      const e1rm = estimate1RmKg(m.entry.weightKg, parsePrimaryRepNumber(m.entry.reps));
      if (e1rm > bestE1rmKg) bestE1rmKg = e1rm;
    }
  }

  const latest = matching[0];
  const latestEntry = latest.entry;
  const completedAll = latestEntry.sets > 0 && latestEntry.completedSets >= latestEntry.sets;
  const lastSetLogs: WorkoutSetEntry[] =
    latestEntry.setLogs && latestEntry.setLogs.length > 0
      ? latestEntry.setLogs.map((s) => ({ reps: s.reps, weightKg: s.weightKg, completed: false }))
      : Array.from({ length: Math.max(1, latestEntry.sets) }, () => ({
          reps: latestEntry.reps,
          weightKg: latestEntry.weightKg,
          completed: false,
        }));

  let overloadHint: string | null = null;
  let suggestedNextWeightKg: number | null = null;

  if (completedAll) {
    if (latestEntry.weightKg > 0) {
      const incrementKg =
        ex && (ex.equipmentCategory === 'barbell' || ex.muscleGroup === 'Legs') ? 2.5 : 1.25;
      suggestedNextWeightKg = Math.round((latestEntry.weightKg + incrementKg) * 100) / 100;
      const incLabel =
        weightUnit === 'lb'
          ? `+${incrementKg === 2.5 ? '5' : '2.5'} lb`
          : `+${incrementKg} kg`;
      overloadHint = `All ${latestEntry.sets} sets hit last time (${formatWeight(latestEntry.weightKg, weightUnit)}) — try ${incLabel} (${formatWeight(suggestedNextWeightKg, weightUnit)}).`;
    } else {
      overloadHint = `All ${latestEntry.sets} sets hit last time — try adding 1–2 reps per set.`;
    }
  } else {
    overloadHint = `Last time: ${latestEntry.completedSets}/${latestEntry.sets} sets @ ${formatWeight(latestEntry.weightKg, weightUnit)} — aim to finish all ${latestEntry.sets} sets before adding weight.`;
  }

  return {
    exerciseId,
    lastLoggedDateLocal: latest.dateLocal,
    lastSets: latestEntry.sets,
    lastReps: latestEntry.reps,
    lastWeightKg: latestEntry.weightKg,
    lastCompletedAllSets: completedAll,
    lastSetLogs,
    bestWeightKg,
    bestE1rmKg,
    overloadHint,
    suggestedNextWeightKg,
  };
}

export interface ExercisePRResult {
  isPR: boolean;
  isWeightPR: boolean;
  isE1rmPR: boolean;
  previousBestWeightKg: number;
  previousBestE1rmKg: number;
  currentWeightKg: number;
  currentE1rmKg: number;
}

export function detectExercisePR(
  exerciseId: string,
  candidateWeightKg: number,
  candidateReps: string | number,
  historicalLogs: WorkoutLog[]
): ExercisePRResult {
  const history = computeExerciseProgressionAndPR(exerciseId, historicalLogs);
  const repCount = typeof candidateReps === 'number' ? candidateReps : parsePrimaryRepNumber(candidateReps);
  const currentE1rmKg = estimate1RmKg(candidateWeightKg, repCount);
  const isWeightPR = candidateWeightKg > 0 && history.bestWeightKg > 0 && candidateWeightKg > history.bestWeightKg;
  const isE1rmPR = currentE1rmKg > 0 && history.bestE1rmKg > 0 && currentE1rmKg > history.bestE1rmKg;
  return {
    isPR: isWeightPR || isE1rmPR,
    isWeightPR,
    isE1rmPR,
    previousBestWeightKg: history.bestWeightKg,
    previousBestE1rmKg: history.bestE1rmKg,
    currentWeightKg: candidateWeightKg,
    currentE1rmKg,
  };
}
