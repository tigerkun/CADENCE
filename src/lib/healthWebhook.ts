import { z } from 'zod';
import { isValidCalendarDate } from './dates';
import { SCHEMA_VERSION, type DailyMetric } from '../types/cadence';

/**
 * Strict range validation for iOS Shortcuts Apple Health webhook payloads
 * (steps, active calories, sleep hours, resting HR, water liters, protein grams).
 */
export const HealthPayloadSchema = z
  .object({
    dateLocal: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'dateLocal must be YYYY-MM-DD')
      .refine((v) => isValidCalendarDate(v), 'dateLocal must be a valid calendar date')
      .optional(),
    steps: z.number().int().min(0, 'steps must be >= 0').max(100_000, 'steps must be <= 100,000').optional(),
    activeCaloriesKcal: z
      .number()
      .min(0, 'activeCaloriesKcal must be >= 0')
      .max(10_000, 'activeCaloriesKcal must be <= 10,000')
      .optional(),
    sleepHours: z
      .number()
      .min(0, 'sleepHours must be >= 0')
      .max(24, 'sleepHours must be <= 24')
      .optional(),
    restingHeartRateBpm: z
      .number()
      .min(30, 'restingHeartRateBpm must be >= 30')
      .max(220, 'restingHeartRateBpm must be <= 220')
      .optional(),
    waterLiters: z
      .number()
      .min(0, 'waterLiters must be >= 0')
      .max(20, 'waterLiters must be <= 20')
      .optional(),
    proteinGrams: z
      .number()
      .min(0, 'proteinGrams must be >= 0')
      .max(500, 'proteinGrams must be <= 500')
      .optional(),
  })
  .refine(
    (d) =>
      d.steps !== undefined ||
      d.activeCaloriesKcal !== undefined ||
      d.sleepHours !== undefined ||
      d.restingHeartRateBpm !== undefined ||
      d.waterLiters !== undefined ||
      d.proteinGrams !== undefined,
    {
      message:
        'Provide at least one health metric (steps, activeCaloriesKcal, sleepHours, restingHeartRateBpm, waterLiters, or proteinGrams).',
    }
  );

export type HealthWebhookPayload = z.infer<typeof HealthPayloadSchema>;

export interface ShortcutHealthEntry {
  id: string;
  dateLocal: string;
  steps?: number;
  activeCaloriesKcal?: number;
  sleepHours?: number;
  restingHeartRateBpm?: number;
  waterLiters?: number;
  proteinGrams?: number;
  receivedAtUtc: string;
}

/**
 * Constant-time string comparison suitable for verifying X-Shortcut-Secret
 * against SHORTCUT_SECRET (requires configured secret >= 16 chars).
 */
export function verifyHealthSecret(headerSecret: string | undefined | null, configuredSecret: string): boolean {
  if (!configuredSecret || configuredSecret.length < 16) return false;
  if (!headerSecret || typeof headerSecret !== 'string') return false;
  const encoder = new TextEncoder();
  const a = encoder.encode(headerSecret.trim());
  const b = encoder.encode(configuredSecret);
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Idempotent per-field merge for server Shortcut inbox entries keyed by dateLocal
 * (last write wins per field; previously received fields for the same date are preserved).
 */
export function mergeShortcutHealthEntry(
  existing: ShortcutHealthEntry | undefined,
  incoming: HealthWebhookPayload,
  opts: { dateLocal: string; nowIso: string; id: string }
): ShortcutHealthEntry {
  return {
    id: opts.id,
    dateLocal: opts.dateLocal,
    steps: incoming.steps !== undefined ? incoming.steps : existing?.steps,
    activeCaloriesKcal:
      incoming.activeCaloriesKcal !== undefined
        ? incoming.activeCaloriesKcal
        : existing?.activeCaloriesKcal,
    sleepHours: incoming.sleepHours !== undefined ? incoming.sleepHours : existing?.sleepHours,
    restingHeartRateBpm:
      incoming.restingHeartRateBpm !== undefined
        ? incoming.restingHeartRateBpm
        : existing?.restingHeartRateBpm,
    waterLiters: incoming.waterLiters !== undefined ? incoming.waterLiters : existing?.waterLiters,
    proteinGrams:
      incoming.proteinGrams !== undefined ? incoming.proteinGrams : existing?.proteinGrams,
    receivedAtUtc: opts.nowIso,
  };
}

/**
 * Idempotent per-field merge into Cadence's DailyMetric record keyed by dateLocal.
 * Preserves unrelated fields (e.g. screenTimeMinutes, topApps, waterLiters, proteinGrams)
 * and updates lastWebhookReceivedAtUtc when source === 'ios_shortcut'.
 */
export function mergeDailyMetricPayload(
  existing: DailyMetric | undefined,
  incoming: Partial<HealthWebhookPayload> & {
    screenTimeMinutes?: number;
    topApps?: DailyMetric['topApps'];
  },
  opts: {
    ownerId: string;
    dateLocal: string;
    nowIso: string;
    source: DailyMetric['source'];
  }
): DailyMetric {
  const base: DailyMetric = existing
    ? { ...existing }
    : {
        ownerId: opts.ownerId,
        dateLocal: opts.dateLocal,
        source: opts.source,
        updatedAtUtc: opts.nowIso,
        schemaVersion: SCHEMA_VERSION,
      };

  return {
    ...base,
    ownerId: opts.ownerId,
    dateLocal: opts.dateLocal,
    ...(incoming.steps !== undefined ? { steps: incoming.steps } : {}),
    ...(incoming.activeCaloriesKcal !== undefined
      ? { activeCaloriesKcal: incoming.activeCaloriesKcal }
      : {}),
    ...(incoming.sleepHours !== undefined ? { sleepHours: incoming.sleepHours } : {}),
    ...(incoming.restingHeartRateBpm !== undefined
      ? { restingHeartRateBpm: incoming.restingHeartRateBpm }
      : {}),
    ...(incoming.waterLiters !== undefined ? { waterLiters: incoming.waterLiters } : {}),
    ...(incoming.proteinGrams !== undefined ? { proteinGrams: incoming.proteinGrams } : {}),
    ...(incoming.screenTimeMinutes !== undefined
      ? { screenTimeMinutes: incoming.screenTimeMinutes }
      : {}),
    ...(incoming.topApps !== undefined ? { topApps: incoming.topApps } : {}),
    source: opts.source,
    updatedAtUtc: opts.nowIso,
    ...(opts.source === 'ios_shortcut'
      ? { lastWebhookReceivedAtUtc: opts.nowIso }
      : base.lastWebhookReceivedAtUtc
        ? { lastWebhookReceivedAtUtc: base.lastWebhookReceivedAtUtc }
        : {}),
    schemaVersion: SCHEMA_VERSION,
  };
}

export function getLatestHealthWebhookTimestamp(dailyMetrics: DailyMetric[]): string | null {
  let latest: string | null = null;
  for (const m of dailyMetrics) {
    const ts =
      m.lastWebhookReceivedAtUtc ?? (m.source === 'ios_shortcut' ? m.updatedAtUtc : undefined);
    if (ts && (!latest || ts > latest)) {
      latest = ts;
    }
  }
  return latest;
}
