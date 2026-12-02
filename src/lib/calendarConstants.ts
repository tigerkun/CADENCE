/**
 * A7, A4 & C7: Tunable Semester Calendar Constants.
 * Kept in one file so intensity thresholds, crunch-week rules, and sync limits
 * can be tuned cleanly against real semester data.
 */

export type WorkloadIntensityBand = 'none' | 'low' | 'medium' | 'high';

export const CALENDAR_INTENSITY_CONFIG = {
  /** C7: Hard upper clamp (0..100) for combined day workload intensity (tasks + exam bonus) */
  maxIntensity: 100,
  /** Multiplier applied to non-top task scores on the same day (top + 0.25 * sum(rest)) */
  secondaryTaskMultiplier: 0.25,
  /** Added per scheduled exam (`academicEvent.type === 'exam'`) BEFORE clamping to 0..100 */
  examIntensityBonus: 35,
  /** C7: Inclusive upper bounds for intensity bands on the 0..100 scale */
  thresholds: {
    lowMax: 33, // 1..33 -> low
    mediumMax: 66, // 34..66 -> medium; 67..100 -> high
  },
} as const;

export const CRUNCH_WEEK_CONFIG = {
  /** Sliding window size in calendar days */
  windowDays: 3,
  /** Minimum graded deadlines + exams inside any windowDays span to flag a crunch range */
  minGradedItems: 3,
} as const;

export const CALENDAR_SYNC_CONFIG = {
  /** Max concurrent Google Calendar API writes (A4) */
  maxConcurrency: 5,
  /** Exponential backoff base delay (ms) on HTTP 429 / rate-limit 403 */
  baseBackoffMs: 400,
  /** Max retry attempts for rate-limited / transient 5xx writes */
  maxRetries: 4,
} as const;

/**
 * C7: Classify clamped 0..100 workload intensity into explicit bands:
 * - <= 0   -> 'none'
 * - 1..33  -> 'low'
 * - 34..66 -> 'medium'
 * - 67..100 -> 'high'
 */
export function classifyIntensityBand(score: number): WorkloadIntensityBand {
  const clamped = Math.max(0, Math.min(CALENDAR_INTENSITY_CONFIG.maxIntensity, score));
  if (clamped <= 0) return 'none';
  if (clamped <= CALENDAR_INTENSITY_CONFIG.thresholds.lowMax) return 'low';
  if (clamped <= CALENDAR_INTENSITY_CONFIG.thresholds.mediumMax) return 'medium';
  return 'high';
}
