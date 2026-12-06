import { z } from 'zod';
import {
  DEFAULT_TIMEZONE,
  dayOfWeekForLocalDate,
  getLocalDateParts,
  timeLocalToMinutes,
} from './dates';

function daysBetweenLocalDates(fromLocal: string, toLocal: string): number {
  const [fy, fm, fd] = fromLocal.split('-').map(Number);
  const [ty, tm, td] = toLocal.split('-').map(Number);
  if (!Number.isFinite(fy) || !Number.isFinite(ty)) return 0;
  const fromMs = Date.UTC(fy, (fm || 1) - 1, fd || 1);
  const toMs = Date.UTC(ty, (tm || 1) - 1, td || 1);
  return Math.round((toMs - fromMs) / 86_400_000);
}
import type {
  MealType,
  MessDietaryFilter,
  MessMeal,
  MessSchedule,
} from '../types/cadence';

export const MEAL_TYPE_ORDER: MealType[] = ['Breakfast', 'Lunch', 'Snacks', 'Dinner'];

export type DishDietaryTag = 'veg' | 'egg' | 'non_veg';

const NON_VEG_RE =
  /\b(chicken|mutton|fish|prawn|shrimp|meat|beef|pork|keema|biryani\s*\(?(?:chicken|mutton|non[- ]?veg)\)?|tandoori\s+chicken|butter\s+chicken|non[- ]?veg)\b/i;

const EGG_RE =
  /\b(egg|eggs|omelette|omelet|bhurji|boiled\s+egg|scrambled\s+egg|anda|frittata)\b/i;

const VEG_OVERRIDE_RE = /\b(paneer|veg\s+biryani|soya|tofu|eggless|mushroom|aloo|dal|rajma|chole)\b/i;

export function classifyDishDietaryTag(dish: string): DishDietaryTag {
  const text = (dish || '').trim();
  if (!text) return 'veg';
  if (NON_VEG_RE.test(text) && !/\bveg\s+chicken\b/i.test(text)) {
    return 'non_veg';
  }
  if (EGG_RE.test(text) && !/\beggless\b/i.test(text)) {
    return 'egg';
  }
  if (VEG_OVERRIDE_RE.test(text)) return 'veg';
  return 'veg';
}

export function dishMatchesDietaryFilter(dish: string, filter: MessDietaryFilter): boolean {
  if (!filter || filter === 'all') return true;
  const tag = classifyDishDietaryTag(dish);
  if (filter === 'veg') return tag === 'veg';
  if (filter === 'eggetarian') return tag === 'veg' || tag === 'egg';
  if (filter === 'non_veg') return tag === 'non_veg' || tag === 'egg';
  return true;
}

export function isFavoriteDish(dish: string, favorites: string[]): boolean {
  const normDish = (dish || '').trim().toLowerCase();
  if (!normDish || !favorites || favorites.length === 0) return false;
  return favorites.some((fav) => {
    const clean = fav.trim().toLowerCase();
    return clean.length > 0 && (normDish === clean || normDish.includes(clean));
  });
}

export function computeMessCycleWeekIndex(
  dateLocal: string,
  cycleStartDate: string,
  cycleWeeksRaw: number
): number {
  const cycleWeeks = Math.max(1, Math.min(4, Math.round(cycleWeeksRaw || 1)));
  if (cycleWeeks === 1) return 0;
  const diffDays = daysBetweenLocalDates(cycleStartDate || dateLocal, dateLocal);
  const rawWeek = Math.floor(diffDays / 7);
  return ((rawWeek % cycleWeeks) + cycleWeeks) % cycleWeeks;
}

export interface ResolvedMessMeal {
  meal: MessMeal;
  visibleItems: string[];
  hiddenByDietCount: number;
  favoriteItems: string[];
  skipped: boolean;
  status: 'serving_now' | 'upcoming' | 'past' | 'skipped';
}

export interface TodayMessStatus {
  dateLocal: string;
  weekIndex: number;
  weekLabel: string;
  isMessOff: boolean;
  countdownLabel: string;
  nextMeal: MessMeal | null;
  meals: ResolvedMessMeal[];
}

function formatMinutesUntil(mins: number): string {
  if (mins <= 0) return 'now';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

export function getTodayMessStatus(params: {
  messSchedule: MessSchedule;
  dateLocal?: string;
  now?: Date;
  timeZone?: string;
  dietaryFilter?: MessDietaryFilter;
  favoriteDishes?: string[];
}): TodayMessStatus {
  const tz = params.timeZone || DEFAULT_TIMEZONE;
  const now = params.now ?? new Date();
  const nowParts = getLocalDateParts(now, tz);
  const dateLocal = params.dateLocal || nowParts.dateLocal;
  const isToday = dateLocal === nowParts.dateLocal;
  const nowMin = nowParts.hour * 60 + nowParts.minute;

  const cycleWeeks = Math.max(1, Math.min(4, Math.round(params.messSchedule.cycleWeeks || 1)));
  const weekIndex = computeMessCycleWeekIndex(
    dateLocal,
    params.messSchedule.cycleStartDate,
    cycleWeeks
  );
  const weekLabel = cycleWeeks > 1 ? `Week ${weekIndex + 1} of ${cycleWeeks}` : 'Weekly Menu';

  const isMessOff = (params.messSchedule.offDates ?? []).includes(dateLocal);
  if (isMessOff) {
    return {
      dateLocal,
      weekIndex,
      weekLabel,
      isMessOff: true,
      countdownLabel: 'Mess closed today',
      nextMeal: null,
      meals: [],
    };
  }

  const dow = dayOfWeekForLocalDate(dateLocal);
  const rawMeals =
    params.messSchedule.days[`w${weekIndex}_d${dow}`] ??
    params.messSchedule.days[`w0_d${dow}`] ??
    [];

  const sortedMeals = [...rawMeals].sort(
    (a, b) => MEAL_TYPE_ORDER.indexOf(a.type) - MEAL_TYPE_ORDER.indexOf(b.type)
  );

  const skippedTypes = new Set<MealType>(params.messSchedule.skippedMealsByDate?.[dateLocal] ?? []);
  const filter: MessDietaryFilter = params.dietaryFilter ?? 'all';
  const favorites = params.favoriteDishes ?? [];

  let activeServing: MessMeal | null = null;
  let nextUpcoming: { meal: MessMeal; minsUntil: number } | null = null;

  const resolvedMeals: ResolvedMessMeal[] = sortedMeals.map((meal) => {
    const skipped = skippedTypes.has(meal.type);
    const visibleItems = meal.items.filter((dish) => dishMatchesDietaryFilter(dish, filter));
    const hiddenByDietCount = Math.max(0, meal.items.length - visibleItems.length);
    const favoriteItems = visibleItems.filter((dish) => isFavoriteDish(dish, favorites));

    const startMin = timeLocalToMinutes(meal.startLocal);
    const endMin = timeLocalToMinutes(meal.endLocal);

    let status: ResolvedMessMeal['status'] = 'upcoming';
    if (skipped) {
      status = 'skipped';
    } else if (isToday) {
      if (nowMin >= startMin && nowMin < endMin) {
        status = 'serving_now';
        if (!activeServing) activeServing = meal;
      } else if (nowMin >= endMin) {
        status = 'past';
      } else {
        status = 'upcoming';
        if (!nextUpcoming) {
          nextUpcoming = { meal, minsUntil: startMin - nowMin };
        }
      }
    } else if (dateLocal < nowParts.dateLocal) {
      status = 'past';
    }

    return {
      meal,
      visibleItems,
      hiddenByDietCount,
      favoriteItems,
      skipped,
      status,
    };
  });

  let countdownLabel = 'All meals finished';
  let nextMeal: MessMeal | null = null;

  if (!isToday) {
    const firstActive = resolvedMeals.find((m) => !m.skipped)?.meal ?? null;
    nextMeal = firstActive;
    countdownLabel = firstActive ? `Starts with ${firstActive.type} at ${firstActive.startLocal}` : 'All meals skipped';
  } else if (activeServing) {
    const serving = activeServing as MessMeal;
    const minsLeft = Math.max(1, timeLocalToMinutes(serving.endLocal) - nowMin);
    countdownLabel = `${serving.type} serving now (${formatMinutesUntil(minsLeft)} left)`;
    nextMeal = serving;
  } else if (nextUpcoming) {
    const upcoming = nextUpcoming as { meal: MessMeal; minsUntil: number };
    countdownLabel = `${upcoming.meal.type} in ${formatMinutesUntil(upcoming.minsUntil)}`;
    nextMeal = upcoming.meal;
  }

  return {
    dateLocal,
    weekIndex,
    weekLabel,
    isMessOff: false,
    countdownLabel,
    nextMeal,
    meals: resolvedMeals,
  };
}

export const MessImportRowSchema = z.object({
  weekIndex: z.number().int().min(0).max(3).default(0),
  dayOfWeek: z.number().int().min(0).max(6),
  type: z.enum(['Breakfast', 'Lunch', 'Snacks', 'Dinner']),
  startLocal: z.string().regex(/^\d{2}:\d{2}$/).default('08:00'),
  endLocal: z.string().regex(/^\d{2}:\d{2}$/).default('09:30'),
  items: z.array(z.string()).default([]),
  confidence: z.enum(['high', 'low']).default('high'),
});

export type MessImportRow = z.infer<typeof MessImportRowSchema>;

export const MessImportResponseSchema = z.object({
  cycleWeeks: z.number().int().min(1).max(4).optional(),
  meals: z.array(z.record(z.string(), z.unknown())).optional(),
  rows: z.array(z.record(z.string(), z.unknown())).optional(),
});

export type MessImportResponse = z.infer<typeof MessImportResponseSchema>;

const DEFAULT_MEAL_TIMES: Record<MealType, { startLocal: string; endLocal: string }> = {
  Breakfast: { startLocal: '07:30', endLocal: '09:00' },
  Lunch: { startLocal: '12:30', endLocal: '14:15' },
  Snacks: { startLocal: '17:00', endLocal: '18:00' },
  Dinner: { startLocal: '19:45', endLocal: '21:15' },
};

function normalizeMealType(raw: unknown): MealType | null {
  const s = String(raw || '').trim().toLowerCase();
  if (s.startsWith('break')) return 'Breakfast';
  if (s.startsWith('lunch')) return 'Lunch';
  if (s.startsWith('snack') || s.includes('tea') || s.includes('tiffin')) return 'Snacks';
  if (s.startsWith('dinn') || s.includes('supper')) return 'Dinner';
  return null;
}

function normalizeTimeHHmm(raw: unknown, fallback: string): string {
  const s = String(raw || '').trim();
  const match = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallback;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function parseMessImportDraft(
  raw: unknown
): { ok: true; cycleWeeks: number; rows: MessImportRow[] } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Mess menu response was empty or invalid.' };
  }
  const obj = raw as Record<string, unknown>;
  const rawList = Array.isArray(obj.rows)
    ? obj.rows
    : Array.isArray(obj.meals)
    ? obj.meals
    : [];

  if (rawList.length === 0) {
    return { ok: false, error: 'No mess meals were detected in that photo or PDF.' };
  }

  const rows: MessImportRow[] = [];
  let maxWeekIndex = 0;

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const mealType = normalizeMealType(rec.type ?? rec.mealType);
    if (!mealType) continue;

    const dowNum = Number(rec.dayOfWeek);
    if (!Number.isInteger(dowNum) || dowNum < 0 || dowNum > 6) continue;

    const weekIdx = Number.isInteger(Number(rec.weekIndex))
      ? Math.max(0, Math.min(3, Number(rec.weekIndex)))
      : 0;
    if (weekIdx > maxWeekIndex) maxWeekIndex = weekIdx;

    const defaults = DEFAULT_MEAL_TIMES[mealType];
    const startLocal = normalizeTimeHHmm(rec.startLocal, defaults.startLocal);
    const endLocal = normalizeTimeHHmm(rec.endLocal, defaults.endLocal);

    const items = Array.isArray(rec.items)
      ? rec.items
          .map((x) => String(x || '').trim())
          .filter(Boolean)
          .slice(0, 20)
      : typeof rec.items === 'string'
      ? rec.items
          .split(/[,;\n]/)
          .map((x) => x.trim())
          .filter(Boolean)
          .slice(0, 20)
      : [];

    const rawConf = String(rec.confidence || '').toLowerCase();
    const confidence: 'high' | 'low' =
      rawConf === 'low' || items.length === 0 ? 'low' : 'high';

    rows.push({
      weekIndex: weekIdx,
      dayOfWeek: dowNum,
      type: mealType,
      startLocal,
      endLocal,
      items,
      confidence,
    });
  }

  if (rows.length === 0) {
    return { ok: false, error: 'Could not extract any valid day/meal rows from the uploaded menu.' };
  }

  const rawCycleWeeks = Number(obj.cycleWeeks);
  const cycleWeeks = Math.max(
    maxWeekIndex + 1,
    Number.isInteger(rawCycleWeeks) ? Math.max(1, Math.min(4, rawCycleWeeks)) : 1
  );

  return { ok: true, cycleWeeks, rows };
}

export function mergeMessImportRowsIntoSchedule(
  base: MessSchedule,
  rows: MessImportRow[],
  cycleWeeks: number
): MessSchedule {
  const nextDays: Record<string, MessMeal[]> = { ...base.days };

  for (const row of rows) {
    const key = `w${row.weekIndex}_d${row.dayOfWeek}`;
    const existingList = [...(nextDays[key] ?? [])];
    const existingIdx = existingList.findIndex((m) => m.type === row.type);
    const prevMeal = existingIdx >= 0 ? existingList[existingIdx] : undefined;

    const mergedMeal: MessMeal = {
      type: row.type,
      startLocal: row.startLocal,
      endLocal: row.endLocal,
      items: row.items,
      proteinGrams: prevMeal?.proteinGrams,
      reminderEnabled: prevMeal?.reminderEnabled ?? false,
      reminderMinutesBefore: prevMeal?.reminderMinutesBefore ?? 15,
      calendarEventId: prevMeal?.calendarEventId,
    };

    if (existingIdx >= 0) {
      existingList[existingIdx] = mergedMeal;
    } else {
      existingList.push(mergedMeal);
    }

    existingList.sort((a, b) => MEAL_TYPE_ORDER.indexOf(a.type) - MEAL_TYPE_ORDER.indexOf(b.type));
    nextDays[key] = existingList;
  }

  return {
    ...base,
    cycleWeeks: Math.max(1, Math.min(4, Math.max(base.cycleWeeks || 1, cycleWeeks || 1))),
    days: nextDays,
    isSample: false,
    updatedAtUtc: new Date().toISOString(),
  };
}
