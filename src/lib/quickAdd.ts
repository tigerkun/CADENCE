import type { Course, RelativeDateExpression, TaskEffort } from '../types/cadence';
import { DEFAULT_TIMEZONE, resolveRelativeDateExpression, type ResolvedRelativeDate } from './dates';

export type QuickAddParsedResult =
  | {
      kind: 'task';
      title: string;
      courseId?: string;
      courseLabel?: string;
      relativeDateExpr: RelativeDateExpression;
      resolvedDate: ResolvedRelativeDate;
      weightPct: number | null;
      effort: TaskEffort;
    }
  | {
      kind: 'payment';
      amount: number;
      merchant: string;
      category: string;
      paymentMethod: 'UPI' | 'Card' | 'Cash' | 'Apple Pay';
    };

const WEEKDAY_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

function parseTimePhrase(text: string): { timeLocal: string | null; isMidnight: boolean; stripped: string } {
  let working = text;
  if (/\bmidnight\b/i.test(working)) {
    working = working.replace(/\b(?:at|by)?\s*midnight\b/gi, ' ').trim();
    return { timeLocal: '23:59', isMidnight: true, stripped: working };
  }

  // Match 12h like "at 5pm", "by 5:30 pm", "11:59pm"
  const m12 = working.match(/\b(?:at|by)?\s*(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)\b/i);
  if (m12) {
    let h = Number(m12[1]);
    const min = m12[2] ? Number(m12[2]) : 0;
    const period = m12[3].toLowerCase();
    if (period === 'pm' && h < 12) h += 12;
    if (period === 'am' && h === 12) h = 0;
    working = working.replace(m12[0], ' ').trim();
    return {
      timeLocal: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`,
      isMidnight: false,
      stripped: working,
    };
  }

  // Match 24h like "at 17:30", "by 09:00"
  const m24 = working.match(/\b(?:at|by)\s*([01]?\d|2[0-3]):([0-5]\d)\b/i);
  if (m24) {
    working = working.replace(m24[0], ' ').trim();
    return {
      timeLocal: `${String(Number(m24[1])).padStart(2, '0')}:${m24[2]}`,
      isMidnight: false,
      stripped: working,
    };
  }

  return { timeLocal: null, isMidnight: false, stripped: working };
}

function inferPaymentCategory(merchant: string): string {
  const lower = merchant.toLowerCase();
  if (/canteen|mess|chai|coffee|cafe|zomato|swiggy|food|pizza|burger|dinner|lunch|snack/.test(lower)) {
    return 'Food';
  }
  if (/uber|ola|auto|metro|cab|bus|train|rapido|petrol/.test(lower)) {
    return 'Transport';
  }
  if (/book|print|xerox|notebook|stationery|pen|lab/.test(lower)) {
    return 'Books & Print';
  }
  if (/gym|protein|whey|creatine|pharmacy|med/.test(lower)) {
    return 'Health & Gym';
  }
  if (/fee|hostel|tuition|exam|rent|wifi|recharge/.test(lower)) {
    return 'Fees & Bills';
  }
  return 'Other';
}

/**
 * Pure local deterministic quick-add parser.
 * - Expense syntax: "paid 150 canteen lunch", "spent ₹320 zepto cash"
 * - Task syntax: "CS201 Lab 4 tomorrow 5pm 15% high effort", "Submit OS report next Friday"
 * Uses `resolveRelativeDateExpression` directly for all deadline math.
 */
export function parseQuickAddInput(
  rawInput: string,
  courses: Course[],
  now: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE
): QuickAddParsedResult | null {
  const input = rawInput.trim().replace(/\s+/g, ' ');
  if (!input) return null;

  // 1. Check expense / payment shorthand
  const payMatch = input.match(/^(?:paid|spent|expense|pay)\s+(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(.*)$/i);
  if (payMatch) {
    const amount = Math.round(Number(payMatch[1]) * 100) / 100;
    if (amount > 0) {
      let rest = (payMatch[2] || '').trim();
      let paymentMethod: 'UPI' | 'Card' | 'Cash' | 'Apple Pay' = 'UPI';
      if (/\bcash\b/i.test(rest)) {
        paymentMethod = 'Cash';
        rest = rest.replace(/\b(?:in|by|via)?\s*cash\b/gi, '').trim();
      } else if (/\bcard\b/i.test(rest)) {
        paymentMethod = 'Card';
        rest = rest.replace(/\b(?:by|via)?\s*card\b/gi, '').trim();
      } else if (/\bapple\s*pay\b/i.test(rest)) {
        paymentMethod = 'Apple Pay';
        rest = rest.replace(/\b(?:by|via)?\s*apple\s*pay\b/gi, '').trim();
      } else if (/\bupi\b/i.test(rest)) {
        rest = rest.replace(/\b(?:by|via)?\s*upi\b/gi, '').trim();
      }
      rest = rest.replace(/^(?:at|for|to|on)\s+/i, '').trim();
      const merchant = rest || 'Quick Expense';
      return {
        kind: 'payment',
        amount,
        merchant: merchant.slice(0, 100),
        category: inferPaymentCategory(merchant),
        paymentMethod,
      };
    }
  }

  // 2. Parse task with course, weight, effort, and relative date expression
  let working = input;

  // Match course code or full name
  let matchedCourse: Course | null = null;
  for (const course of courses) {
    const codeEsc = course.code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const codeRe = new RegExp(`\\b${codeEsc}\\b`, 'i');
    if (course.code && codeRe.test(working)) {
      matchedCourse = course;
      break;
    }
  }
  if (!matchedCourse) {
    for (const course of courses) {
      const nameEsc = course.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (course.name.length >= 4 && new RegExp(`\\b${nameEsc}\\b`, 'i').test(working)) {
        matchedCourse = course;
        break;
      }
    }
  }

  // Weight percentage e.g. "20%", "weight 15%"
  let weightPct: number | null = null;
  const wtMatch = working.match(/\b(?:weight\s*)?(\d{1,2}|100)\s*%/i);
  if (wtMatch) {
    weightPct = Number(wtMatch[1]);
    working = working.replace(wtMatch[0], ' ').trim();
  }

  // Effort tag
  let effort: TaskEffort = 'medium';
  const effortMatch = working.match(/\b(low|medium|med|high)\s*(?:effort|priority)?\b/i);
  if (effortMatch) {
    const token = effortMatch[1].toLowerCase();
    effort = token === 'low' ? 'low' : token === 'high' ? 'high' : 'medium';
    if (/effort/i.test(effortMatch[0])) {
      working = working.replace(effortMatch[0], ' ').trim();
    }
  }

  // Extract time phrase first
  const { timeLocal, isMidnight, stripped } = parseTimePhrase(working);
  working = stripped;

  // Build RelativeDateExpression
  let expr: RelativeDateExpression = { kind: 'none' };

  const isoMatch = working.match(/\b(?:due|on|by)?\s*(\d{4}-\d{2}-\d{2})\b/i);
  const inDaysMatch = working.match(/\b(?:due|in)\s+(\d{1,2})\s+days?\b/i);
  const beforeClassMatch = working.match(/\bbefore\s+next\s+class\b/i);
  const tomorrowMatch = working.match(/\b(?:due|by)?\s*(tomorrow|tmrw|tmr)\b/i);
  const todayMatch = working.match(/\b(?:due|by)?\s*today\b/i);
  const weekdayMatch = working.match(
    /\b(?:due|by|on)?\s*(next|this)?\s*(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/i
  );

  if (isoMatch) {
    expr = { kind: 'absolute', isoDate: isoMatch[1], timeLocal, isMidnightPhrase: isMidnight };
    working = working.replace(isoMatch[0], ' ').trim();
  } else if (beforeClassMatch) {
    expr = { kind: 'beforeNextClass', timeLocal, isMidnightPhrase: isMidnight };
    working = working.replace(beforeClassMatch[0], ' ').trim();
  } else if (inDaysMatch) {
    expr = { kind: 'offsetDays', daysOffset: Number(inDaysMatch[1]), timeLocal, isMidnightPhrase: isMidnight };
    working = working.replace(inDaysMatch[0], ' ').trim();
  } else if (tomorrowMatch) {
    expr = { kind: 'offsetDays', daysOffset: 1, timeLocal, isMidnightPhrase: isMidnight };
    working = working.replace(tomorrowMatch[0], ' ').trim();
  } else if (todayMatch) {
    expr = { kind: 'offsetDays', daysOffset: 0, timeLocal, isMidnightPhrase: isMidnight };
    working = working.replace(todayMatch[0], ' ').trim();
  } else if (weekdayMatch) {
    const modifier = (weekdayMatch[1] || '').toLowerCase();
    const dayKey = weekdayMatch[2].toLowerCase();
    const weekday = WEEKDAY_MAP[dayKey];
    if (typeof weekday === 'number') {
      expr = {
        kind: 'weekday',
        weekday,
        weekOffset: modifier === 'next' ? 1 : 0,
        timeLocal,
        isMidnightPhrase: isMidnight,
      };
      working = working.replace(weekdayMatch[0], ' ').trim();
    }
  } else if (timeLocal) {
    expr = { kind: 'offsetDays', daysOffset: 0, timeLocal, isMidnightPhrase: isMidnight };
  }

  const resolvedDate = resolveRelativeDateExpression(expr, now, timeZone, matchedCourse);
  const cleanedTitle = working
    .replace(/\b(?:due|by|on|at)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    kind: 'task',
    title: (cleanedTitle || input).slice(0, 160),
    courseId: matchedCourse?.id,
    courseLabel: matchedCourse ? `${matchedCourse.code} · ${matchedCourse.name}` : undefined,
    relativeDateExpr: expr,
    resolvedDate,
    weightPct,
    effort,
  };
}
