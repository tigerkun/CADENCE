import { z } from 'zod';
import { addDaysToLocalDate, isValidCalendarDate } from './dates';
import { mergeDailyMetricPayload } from './healthWebhook';
import type { DailyMetric, ScreenTimeAppEntry } from '../types/cadence';

export const ScreenTimeAppSchema = z.object({
  name: z.string().trim().min(1, 'App name required').max(60, 'App name too long'),
  minutes: z.number().int().min(0, 'Minutes must be >= 0').max(1440, 'Minutes must be <= 1440'),
});

export const ScreenTimeResponseSchema = z.object({
  dateLocal: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((v) => isValidCalendarDate(v))
    .nullable()
    .optional(),
  totalMinutes: z.number().int().min(0).max(1440),
  topApps: z.array(ScreenTimeAppSchema).max(10).optional().default([]),
  confidence: z.enum(['high', 'low']),
  summary: z.string().max(240),
});

export type ScreenTimeExtractionResult = z.infer<typeof ScreenTimeResponseSchema>;

export interface EditableScreenTimeDraft {
  dateLocal: string;
  totalMinutes: number;
  topApps: ScreenTimeAppEntry[];
  confidence: 'high' | 'low';
  summary: string;
}

/**
 * Strictly validates model JSON output for Screen Time screenshots and returns
 * an editable draft for explicit user confirmation before any state/Firestore write.
 */
export function parseScreenTimeModelOutput(
  raw: unknown,
  fallbackDateLocal: string
): { ok: true; draft: EditableScreenTimeDraft } | { ok: false; error: string } {
  const parsed = ScreenTimeResponseSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues.map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`).join('; '),
    };
  }
  const dateLocal =
    parsed.data.dateLocal && isValidCalendarDate(parsed.data.dateLocal)
      ? parsed.data.dateLocal
      : fallbackDateLocal;

  const topApps = [...parsed.data.topApps]
    .filter((a) => a.name.trim().length > 0 && a.minutes >= 0)
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 10);

  return {
    ok: true,
    draft: {
      dateLocal,
      totalMinutes: parsed.data.totalMinutes,
      topApps,
      confidence: parsed.data.confidence,
      summary: parsed.data.summary.trim() || 'Extracted from Screen Time screenshot.',
    },
  };
}

/**
 * Applies an explicitly confirmed Screen Time draft into dailyMetrics without
 * clobbering existing sleep, steps, RHR, water, or protein fields.
 */
export function applyConfirmedScreenTime(
  dailyMetrics: DailyMetric[],
  draft: { dateLocal: string; totalMinutes: number; topApps: ScreenTimeAppEntry[] },
  ownerId: string,
  nowIso: string
): { updatedMetric: DailyMetric; nextMetrics: DailyMetric[] } {
  const clampedTotal = Math.max(0, Math.min(1440, Math.round(draft.totalMinutes)));
  const cleanApps = draft.topApps
    .map((a) => ({
      name: a.name.trim().slice(0, 60),
      minutes: Math.max(0, Math.min(1440, Math.round(a.minutes))),
    }))
    .filter((a) => a.name.length > 0)
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 10);

  const existing = dailyMetrics.find((m) => m.dateLocal === draft.dateLocal);
  const updatedMetric = mergeDailyMetricPayload(
    existing,
    { screenTimeMinutes: clampedTotal, topApps: cleanApps },
    { ownerId, dateLocal: draft.dateLocal, nowIso, source: 'screenshot' }
  );
  const nextMetrics = [
    ...dailyMetrics.filter((m) => m.dateLocal !== draft.dateLocal),
    updatedMetric,
  ];
  return { updatedMetric, nextMetrics };
}

export interface ScreenTimeTrendDay {
  dateLocal: string;
  minutes: number | null;
  overGoal: boolean;
  topApps: ScreenTimeAppEntry[];
}

export interface WeeklyScreenTimeTrend {
  days: ScreenTimeTrendDay[];
  goalMinutes: number;
  loggedDays: number;
  avgMinutes: number | null;
  daysOverGoal: number;
}

export function buildWeeklyScreenTimeTrend(
  dailyMetrics: DailyMetric[],
  todayLocal: string,
  goalMinutes: number = 240
): WeeklyScreenTimeTrend {
  const safeGoal = Math.max(30, Math.min(960, Math.round(goalMinutes || 240)));
  const byDate = new Map<string, DailyMetric>();
  for (const m of dailyMetrics) {
    byDate.set(m.dateLocal, m);
  }

  const days: ScreenTimeTrendDay[] = [];
  let sum = 0;
  let loggedDays = 0;
  let daysOverGoal = 0;

  for (let offset = -6; offset <= 0; offset++) {
    const dateLocal = addDaysToLocalDate(todayLocal, offset);
    const m = byDate.get(dateLocal);
    const minutes =
      typeof m?.screenTimeMinutes === 'number' && Number.isFinite(m.screenTimeMinutes)
        ? m.screenTimeMinutes
        : null;
    const overGoal = minutes !== null && minutes > safeGoal;
    if (minutes !== null) {
      sum += minutes;
      loggedDays += 1;
      if (overGoal) daysOverGoal += 1;
    }
    days.push({
      dateLocal,
      minutes,
      overGoal,
      topApps: m?.topApps ?? [],
    });
  }

  return {
    days,
    goalMinutes: safeGoal,
    loggedDays,
    avgMinutes: loggedDays > 0 ? Math.round(sum / loggedDays) : null,
    daysOverGoal,
  };
}

export function formatMinutesAsHoursMinutes(totalMinutes: number): string {
  const clamped = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}
