import { dayOfWeekForLocalDate } from './dates';
import { generateText } from './modelRouter';
import type { CuratedExercise, CuratedMuscleGroup, GymDay, GymExerciseSlot } from '../types/cadence';
import { SCHEMA_VERSION } from '../types/cadence';
import { CURATED_EXERCISES } from '../data/exercises';

const DEFAULT_START_LOCAL = '17:30';
const DEFAULT_END_LOCAL = '18:30';
const MAX_EXERCISES_PER_DAY = 3;

/** Split a routine blob into deduped, lowercased terms (commas / "and" / newlines). */
export function parseBlobTerms(blob: string): string[] {
  const raw = blob
    .split(/[,;\n]+/)
    .flatMap((part) => part.split(/\s+and\s+/i))
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw) {
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

/** Case-insensitive substring match on exercise name or id; prefer shorter match. */
export function matchExercise(term: string, library: readonly CuratedExercise[]): CuratedExercise | null {
  const hits = library.filter((ex) =>
    ex.name.toLowerCase().includes(term) || ex.id.toLowerCase().includes(term)
  );
  if (hits.length === 0) return null;
  hits.sort((a, b) => a.name.length - b.name.length || a.id.length - b.id.length);
  return hits[0];
}

export interface ParserOpts {
  ownerId: string;
  weekStartDateLocal: string; // YYYY-MM-DD (a Monday)
  availableEquipment: string[];
  defaultRestSeconds: number;
  library?: readonly CuratedExercise[];
  // Optional precomputed free slots per dayOfWeek, e.g. from timetable ScheduleBlocks.
  timetableFreeSlots?: Record<number, { startLocal: string; endLocal: string }[]>;
}

/** Build one GymExerciseSlot from a matched CuratedExercise. */
function buildSlot(ex: CuratedExercise, opts: ParserOpts): GymExerciseSlot {
  return {
    exerciseId: ex.id,
    sets: ex.defaultSets,
    reps: ex.defaultReps,
    weightKg: 0,
    restSeconds: opts.defaultRestSeconds ?? ex.defaultRestSeconds,
    completedSets: 0,
  };
}

/** Local date of the day at `offset` days from weekStart. */
function dayLocalAt(weekStart: string, offset: number): string {
  const [y, m, d] = weekStart.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  base.setUTCDate(base.getUTCDate() + offset);
  const Y = base.getUTCFullYear();
  const M = String(base.getUTCMonth() + 1).padStart(2, '0');
  const D = String(base.getUTCDate()).padStart(2, '0');
  return `${Y}-${M}-${D}`;
}

function dayOfWeekOf(dateLocal: string): number {
  const [y, m, d] = dateLocal.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Pick a free slot for dayOfWeek; fall back to default 17:30–18:30. */
function pickSlot(dayOfWeek: number, opts: ParserOpts): { startLocal: string; endLocal: string } {
  const slots = opts.timetableFreeSlots?.[dayOfWeek];
  if (slots && slots.length > 0) return slots[0];
  return { startLocal: DEFAULT_START_LOCAL, endLocal: DEFAULT_END_LOCAL };
}

export interface PlanWeekResult {
  days: GymDay[];
  unmatched: string[];
}

/**
 * Distribute matched exercises across the week, avoiding the same muscle group
 * on consecutive days and keeping each day focused (max 3 exercises).
 */
export function planWeek(terms: string[], opts: ParserOpts): PlanWeekResult {
  const library = opts.library ?? CURATED_EXERCISES;
  const days: GymDay[] = [];
  let lastMuscleGroup: CuratedMuscleGroup | null = null;
  let dayIndex = 0;
  const unmatched: string[] = [];

  const ensureDay = (dayOfWeek: number): GymDay => {
    let day = days[dayIndex];
    if (!day || day.dayOfWeek !== dayOfWeek) {
      const slot = pickSlot(dayOfWeek, opts);
      day = {
        ownerId: opts.ownerId,
        dayOfWeek,
        focusTitle: 'Workout',
        startLocal: slot.startLocal,
        endLocal: slot.endLocal,
        exercises: [],
        schemaVersion: SCHEMA_VERSION,
      };
      days[dayIndex] = day;
    }
    return day;
  };

  for (const term of terms) {
    const ex = matchExercise(term, library);
    if (!ex) {
      unmatched.push(term);
      continue;
    }

    const curDay = days[dayIndex];
    const dayFull = curDay && curDay.exercises.length >= MAX_EXERCISES_PER_DAY;
    const muscleRepeat =
      curDay && lastMuscleGroup !== null && ex.muscleGroup === lastMuscleGroup;

    if (dayFull || muscleRepeat) {
      dayIndex += 1;
      lastMuscleGroup = null;
    }

    const dateLocal = dayLocalAt(opts.weekStartDateLocal, dayIndex);
    const dayOfWeek = dayOfWeekOf(dateLocal);
    const day = ensureDay(dayOfWeek);
    day.focusTitle = `${ex.muscleGroup} day`;
    day.exercises.push(buildSlot(ex, opts));
    lastMuscleGroup = ex.muscleGroup;
  }

  return { days, unmatched };
}

/** Resolve a free-text exercise term to a curated exercise id. */
export function resolveExerciseId(term: string, library: readonly CuratedExercise[]): string | null {
  const ex = matchExercise(term, library);
  return ex ? ex.id : null;
}

/**
 * Parse a free-text routine blob into per-day GymDay slots (deterministic,
 * no AI). Never crashes on empty/unknown input; unknown terms are reported
 * as unmatched.
 */
export function parseRoutineBlob(blob: string, opts: ParserOpts): PlanWeekResult {
  const terms = parseBlobTerms(blob);
  if (terms.length === 0) return { days: [], unmatched: [] };
  return planWeek(terms, opts);
}

export interface GrokPlanDay {
  dayOfWeek: number;
  focusTitle: string;
  startLocal: string;
  endLocal: string;
  exercises: Array<{ name: string; sets?: number; reps?: string; restSeconds?: number }>;
}

export interface GrokPlanResult {
  days: GrokPlanDay[];
  unmatched: string[];
}

/**
 * Parse a routine blob via the Grok consultant (cached once/day per input).
 * Falls back to an empty plan on any error — never crashes. Unresolvable
 * exercise names are reported as unmatched.
 */
export async function parseRoutineBlobViaGrok(
  blob: string,
  opts: ParserOpts,
): Promise<PlanWeekResult> {
  const trimmed = blob.trim();
  if (!trimmed) return { days: [], unmatched: [] };

  const result = await generateText({
    task: 'consultant',
    systemPrompt:
      'You are a fitness consultant. Convert a free-text routine blob into a weekly gym plan. ' +
      'Return ONLY JSON with keys: days (array), unmatched (array of unrecognized terms). ' +
      'Each day: { dayOfWeek: 0..6 (0=Sun), focusTitle, startLocal "HH:MM", endLocal "HH:MM", ' +
      'exercises: [{ name, sets, reps, restSeconds }] }. ' +
      'Distribute exercises across the week; avoid the same muscle group on consecutive days. ' +
      'Max 3 exercises per day. Default slot 17:30-18:30. Use English exercise names. ' +
      'No markdown fences, no extra text.',
    userPrompt: trimmed,
    cacheKey: trimmed, // cached once/day per unique blob
    temperature: 0.2,
    maxTokens: 700,
  });

  let parsed: GrokPlanResult;
  try {
    parsed = JSON.parse(result.text) as GrokPlanResult;
    if (!Array.isArray(parsed.days)) parsed.days = [];
    if (!Array.isArray(parsed.unmatched)) parsed.unmatched = [];
  } catch {
    return { days: [], unmatched: [trimmed] };
  }

  const days: GymDay[] = [];
  for (const d of parsed.days) {
    const dayOfWeek = Number.isFinite(d.dayOfWeek) ? d.dayOfWeek : 0;
    const dateLocal = dayLocalAt(opts.weekStartDateLocal, dayOfWeek - dayOfWeekForLocalDate(opts.weekStartDateLocal));
    const slot = { startLocal: d.startLocal || '17:30', endLocal: d.endLocal || '18:30' };
    const exercises: GymExerciseSlot[] = [];
    for (const e of d.exercises ?? []) {
      const exerciseId = resolveExerciseId(e.name, CURATED_EXERCISES);
      if (!exerciseId) {
        parsed.unmatched.push(e.name);
        continue;
      }
      exercises.push({
        exerciseId,
        sets: e.sets ?? 3,
        reps: typeof e.reps === 'string' && e.reps.length > 0 ? e.reps : '8-12',
        weightKg: 0,
        restSeconds: e.restSeconds ?? 90,
        completedSets: 0,
      });
    }
    days.push({
      ownerId: opts.ownerId,
      dayOfWeek,
      focusTitle: d.focusTitle || 'Workout',
      startLocal: slot.startLocal,
      endLocal: slot.endLocal,
      exercises,
      schemaVersion: SCHEMA_VERSION,
    });
  }

  return { days, unmatched: parsed.unmatched };
}
