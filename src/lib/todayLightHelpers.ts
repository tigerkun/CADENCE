import {
  DEFAULT_TIMEZONE,
  dayOfWeekForLocalDate,
  getLocalDateParts,
  timeLocalToMinutes,
} from './dates';
import type {
  MealType,
  MessDietaryFilter,
  MessMeal,
  MessSchedule,
  RecurringDue,
} from '../types/cadence';

export const MEAL_TYPE_ORDER: MealType[] = ['Breakfast', 'Lunch', 'Snacks', 'Dinner'];

export type DishDietaryTag = 'veg' | 'egg' | 'non_veg';

const NON_VEG_RE =
  /\b(chicken|mutton|fish|prawn|shrimp|meat|beef|pork|keema|biryani\s*\(?(?:chicken|mutton|non[- ]?veg)\)?|tandoori\s+chicken|butter\s+chicken|non[- ]?veg)\b/i;

const EGG_RE =
  /\b(egg|eggs|omelette|omelet|bhurji|boiled\s+egg|scrambled\s+egg|anda|frittata)\b/i;

const VEG_OVERRIDE_RE = /\b(paneer|veg\s+biryani|soya|tofu|eggless|mushroom|aloo|dal|rajma|chole)\b/i;

export function daysBetweenLocalDates(fromLocal: string, toLocal: string): number {
  const [fy, fm, fd] = fromLocal.split('-').map(Number);
  const [ty, tm, td] = toLocal.split('-').map(Number);
  if (!Number.isFinite(fy) || !Number.isFinite(ty)) return 0;
  const fromMs = Date.UTC(fy, (fm || 1) - 1, fd || 1);
  const toMs = Date.UTC(ty, (tm || 1) - 1, td || 1);
  return Math.round((toMs - fromMs) / 86_400_000);
}

export function buildGmailMessageUrl(messageId: string, authUserEmail?: string | null): string {
  const clean = encodeURIComponent((messageId || '').trim());
  const cleanEmail = (authUserEmail || '').trim();
  if (cleanEmail) {
    return clean
      ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(cleanEmail)}#all/${clean}`
      : `https://mail.google.com/mail/?authuser=${encodeURIComponent(cleanEmail)}#inbox`;
  }
  return clean ? `https://mail.google.com/mail/u/0/#all/${clean}` : 'https://mail.google.com/mail/u/0/#inbox';
}

export function getDueSoonRecurringDues(
  recurringDues: RecurringDue[],
  todayLocal: string,
  withinDays = 7
): Array<{ due: RecurringDue; daysUntilDue: number }> {
  return recurringDues
    .filter((d) => !d.paid)
    .map((due) => ({
      due,
      daysUntilDue: daysBetweenLocalDates(todayLocal, due.dueDateLocal),
    }))
    .filter((x) => x.daysUntilDue <= withinDays)
    .sort((a, b) => a.daysUntilDue - b.daysUntilDue);
}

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
