import { z } from 'zod';
import {
  DEFAULT_TIMEZONE,
  addDaysToLocalDate,
  getLocalDateParts,
  localWallClockToUtcIso,
} from './dates';

function compareLocalDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function daysBetweenLocalDates(fromLocal: string, toLocal: string): number {
  const [fy, fm, fd] = fromLocal.split('-').map(Number);
  const [ty, tm, td] = toLocal.split('-').map(Number);
  if (!Number.isFinite(fy) || !Number.isFinite(ty)) return 0;
  const fromMs = Date.UTC(fy, (fm || 1) - 1, fd || 1);
  const toMs = Date.UTC(ty, (tm || 1) - 1, td || 1);
  return Math.round((toMs - fromMs) / 86_400_000);
}
import {
  SCHEMA_VERSION,
  type PaymentItem,
  type PaymentMethod,
  type PaymentReviewItem,
  type RecurringDue,
  type RecurringDueFrequency,
} from '../types/cadence';

export const DEFAULT_BANK_SENDER_WHITELIST: string[] = [
  'alerts@hdfcbank.net',
  'alerts@icicibank.com',
  'cbsalerts.sbi@alerts.sbi.co.in',
  'alerts@axisbank.com',
  'alerts@kotak.com',
  'noreply@paytm.com',
  'noreply@phonepe.com',
];

export const BankAlertAiResponseSchema = z.object({
  isTransaction: z.boolean(),
  amount: z.number().positive().nullable(),
  merchant: z.string().nullable(),
  category: z.string().nullable(),
  paymentMethod: z.enum(['UPI', 'Card', 'Cash', 'Apple Pay']).nullable().optional(),
  direction: z.enum(['debit', 'credit']).default('debit'),
  confidence: z.enum(['high', 'low']).default('low'),
});

export type BankAlertAiResponse = z.infer<typeof BankAlertAiResponseSchema>;

export interface ParsedBankAlert {
  amount: number;
  merchant: string;
  category: string;
  paymentMethod: PaymentMethod;
  direction: 'debit' | 'credit';
  confidence: 'high' | 'low';
}

export function formatInrRs(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `₹${safe.toLocaleString('en-IN')}`;
}

export function isConfiguredBankAlertSender(
  from: string,
  subject: string,
  whitelist: string[] = DEFAULT_BANK_SENDER_WHITELIST
): boolean {
  const fromLower = (from || '').toLowerCase();
  const subjectLower = (subject || '').toLowerCase();
  const list = whitelist.length > 0 ? whitelist : DEFAULT_BANK_SENDER_WHITELIST;

  const senderMatch = list.some((entry) => {
    const clean = entry.trim().toLowerCase().replace(/^@/, '');
    return clean.length > 0 && fromLower.includes(clean);
  });
  if (senderMatch) return true;

  return /\b(upi|debited|credited|transaction\s+alert|spent\s+on\s+.*card|inr|rs\.?)\b/i.test(
    `${fromLower} ${subjectLower}`
  );
}

const DEFAULT_MERCHANT_CATEGORY_RULES: Array<{ pattern: RegExp; category: string }> = [
  { pattern: /\b(swiggy|zomato|canteen|cafe|chai|coffee|bakery|dominos|mcdonald|kfc|subway|blinkit|zepto|instamart|mess|dhaba|juice|amul|nescafe)\b/i, category: 'Food & Canteen' },
  { pattern: /\b(uber|ola|rapido|metro|irctc|redbus|indigo|petrol|fuel|auto|rickshaw)\b/i, category: 'Transport' },
  { pattern: /\b(print|xerox|stationery|book|amazon|flipkart|notes)\b/i, category: 'Stationery' },
  { pattern: /\b(laundry|dhobi|wash|dry\s*clean)\b/i, category: 'Laundry' },
  { pattern: /\b(gym|protein|whey|creatine|decathlon|cult\.?fit|muscleblaze|myprotein|healthkart)\b/i, category: 'Gym & Supplements' },
  { pattern: /\b(netflix|spotify|youtube|apple|icloud|google\s+one|prime|jio|airtel|vi\b|wifi|broadband|chatgpt|claude)\b/i, category: 'Subscriptions' },
  { pattern: /\b(hostel|tuition|fee|mess\s+bill)\b/i, category: 'Mess' },
];

export function normalizeMerchantKey(merchant: string): string {
  return (merchant || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function lookupMerchantCategory(
  merchant: string,
  memory?: Record<string, string>,
  direction: 'debit' | 'credit' = 'debit'
): string {
  const norm = normalizeMerchantKey(merchant);
  if (memory && norm) {
    for (const [key, cat] of Object.entries(memory)) {
      const normKey = normalizeMerchantKey(key);
      if (normKey && (norm === normKey || norm.includes(normKey) || normKey.includes(norm))) {
        return cat;
      }
    }
  }
  if (direction === 'credit') return 'Refund / Credit';
  for (const rule of DEFAULT_MERCHANT_CATEGORY_RULES) {
    if (rule.pattern.test(merchant)) return rule.category;
  }
  return 'Other';
}

export function learnMerchantCategory(
  memory: Record<string, string> | undefined,
  merchant: string,
  category: string
): Record<string, string> {
  const key = normalizeMerchantKey(merchant);
  const cleanCat = (category || '').trim();
  if (!key || !cleanCat) return { ...(memory ?? {}) };
  return {
    ...(memory ?? {}),
    [key]: cleanCat,
  };
}

/**
 * Deterministic Indian bank / UPI alert parser (HDFC, SBI, ICICI, Axis, Kotak, Paytm, GPay, PhonePe).
 * Runs locally BEFORE any AI call.
 */
export function parseBankAlertEmail(params: {
  from: string;
  subject: string;
  bodyText: string;
  merchantCategoryMemory?: Record<string, string>;
}): ParsedBankAlert | null {
  const combined = `${params.subject || ''}\n${params.bodyText || ''}`
    .replace(/\s+/g, ' ')
    .trim();
  if (combined.length < 6) return null;

  // Ignore OTP / login alerts / promotional offers
  if (/\b(otp|one\s+time\s+password|verification\s+code|login\s+alert)\b/i.test(combined)) {
    return null;
  }

  // Match INR / Rs. / ₹ amount
  const amountRegexes = [
    /(?:rs\.?|inr|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:rs\.?|inr)\b/i,
  ];
  let amount: number | null = null;
  for (const re of amountRegexes) {
    const m = combined.match(re);
    if (m && m[1]) {
      const parsed = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 10_000_000) {
        amount = Math.round(parsed * 100) / 100;
        break;
      }
    }
  }
  if (!amount) return null;

  const isDebit = /\b(debited|spent|paid|sent|deducted|withdrawn|purchase|txn|transferred\s+to|payment\s+of)\b/i.test(
    combined
  );
  const isCredit = /\b(credited|received|refund|cashback|deposited)\b/i.test(combined);
  if (!isDebit && !isCredit) return null;
  const direction: 'debit' | 'credit' = isDebit ? 'debit' : 'credit';

  // Detect payment method
  let paymentMethod: PaymentMethod = 'UPI';
  if (/\b(apple\s*pay)\b/i.test(combined)) {
    paymentMethod = 'Apple Pay';
  } else if (/\b(upi|vpa|gpay|google\s*pay|phonepe|paytm|bhim|@[a-z]{2,})\b/i.test(combined)) {
    paymentMethod = 'UPI';
  } else if (/\b(card|visa|mastercard|rupay|credit\s+card|debit\s+card|pos\b)\b/i.test(combined)) {
    paymentMethod = 'Card';
  } else if (/\b(atm|cash)\b/i.test(combined)) {
    paymentMethod = 'Cash';
  }

  // Extract merchant / payee
  let merchant = '';
  const merchantPatterns = [
    /\b(?:to\s+vpa|vpa)\s+([a-z0-9._-]+@[a-z0-9._-]+)/i,
    /\b(?:paid\s+to|sent\s+to|transferred\s+to|to)\s+([A-Za-z0-9&._\-\s]{2,42}?)(?:\s+(?:on|via|ref|utr|from|using|with|for|at|upi|dated|bearing|\.|,))/i,
    /\bat\s+([A-Za-z0-9&._\-\s]{2,42}?)(?:\s+(?:on|via|ref|utr|from|using|with|for|dated|avl|bal|\.|,))/i,
    /\binfo[:\s]+(?:upi\/[a-z0-9]+\/)?([A-Za-z0-9&._\-\s]{2,42}?)(?:\s*(?:\/|ref|utr|on|\.|,|$))/i,
    /\b(?:merchant|payee)[:\s]+([A-Za-z0-9&._\-\s]{2,42}?)(?:\s*(?:on|via|ref|\.|,|$))/i,
  ];
  for (const re of merchantPatterns) {
    const m = combined.match(re);
    if (m && m[1]) {
      const candidate = m[1].trim().replace(/\s+/g, ' ');
      if (candidate.length >= 2 && !/^(your|account|a\/c|bank|card|upi|inr|rs)$/i.test(candidate)) {
        merchant = candidate.slice(0, 50);
        break;
      }
    }
  }

  const confidence: 'high' | 'low' = merchant ? 'high' : 'low';
  if (!merchant) {
    merchant = paymentMethod === 'Card' ? 'Card Purchase' : 'UPI Transfer';
  }

  const category = lookupMerchantCategory(merchant, params.merchantCategoryMemory, direction);

  return {
    amount,
    merchant,
    category,
    paymentMethod,
    direction,
    confidence,
  };
}

export function findDuplicatePayment(params: {
  emailId: string;
  amount: number;
  merchant: string;
  timestampUtc: string;
  payments: PaymentItem[];
  paymentReviewQueue: PaymentReviewItem[];
  processedPaymentEmailIds: string[];
  timeZone?: string;
}): { hardSkip: boolean; duplicateOfId?: string } {
  const tz = params.timeZone || DEFAULT_TIMEZONE;

  if (
    params.processedPaymentEmailIds.includes(params.emailId) ||
    params.paymentReviewQueue.some((q) => q.emailId === params.emailId) ||
    params.payments.some((p) => p.externalEmailId === params.emailId)
  ) {
    return { hardSkip: true };
  }

  const targetDateLocal = getLocalDateParts(new Date(params.timestampUtc), tz).dateLocal;
  const targetMerchant = normalizeMerchantKey(params.merchant);

  const fuzzyMatch = params.payments.find((p) => {
    if (Math.abs(p.amount - params.amount) > 0.5) return false;
    const pDate = getLocalDateParts(new Date(p.timestampUtc), tz).dateLocal;
    if (Math.abs(daysBetweenLocalDates(pDate, targetDateLocal)) > 1) return false;
    const pMerch = normalizeMerchantKey(p.merchant);
    if (!pMerch || !targetMerchant) return true;
    return pMerch === targetMerchant || pMerch.includes(targetMerchant) || targetMerchant.includes(pMerch);
  });

  if (fuzzyMatch) {
    return { hardSkip: false, duplicateOfId: fuzzyMatch.id };
  }
  return { hardSkip: false };
}

export function buildPaymentFromReviewItem(params: {
  review: PaymentReviewItem;
  ownerId: string;
  edits?: {
    amount?: number;
    merchant?: string;
    category?: string;
    paymentMethod?: PaymentMethod;
  };
}): PaymentItem {
  const { review, ownerId, edits } = params;
  return {
    ownerId,
    id: `pay_bank_${review.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)}`,
    amount: edits?.amount && edits.amount > 0 ? edits.amount : review.amount,
    currency: 'INR',
    merchant: (edits?.merchant || review.merchant).trim(),
    category: (edits?.category || review.category || 'Other').trim(),
    paymentMethod: edits?.paymentMethod ?? review.paymentMethod,
    source: 'bank_email',
    timestampUtc: review.timestampUtc,
    notes: review.snippet ? `From bank alert: ${review.snippet.slice(0, 140)}` : undefined,
    externalEmailId: review.emailId,
    isSample: false,
    schemaVersion: SCHEMA_VERSION,
  };
}

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function makeLocalDate(year: number, month1To12: number, day: number): string {
  const clampedDay = Math.max(1, Math.min(daysInMonth(year, month1To12), day));
  return `${String(year).padStart(4, '0')}-${String(month1To12).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function computeNextDueDateLocal(
  dueDateLocal: string,
  frequency: RecurringDueFrequency = 'monthly',
  frequencyDays?: number
): string {
  if (frequency === 'custom') {
    const step = Math.max(1, Math.min(365, Math.round(frequencyDays || 30)));
    return addDaysToLocalDate(dueDateLocal, step);
  }
  const [yStr, mStr, dStr] = dueDateLocal.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return addDaysToLocalDate(dueDateLocal, 30);
  }
  const addMonths = frequency === 'semester' ? 6 : frequency === 'quarterly' ? 3 : 1;
  const totalMonths = (m - 1) + addMonths;
  const nextYear = y + Math.floor(totalMonths / 12);
  const nextMonth = (totalMonths % 12) + 1;
  return makeLocalDate(nextYear, nextMonth, d);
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

export interface CategoryBudgetBreakdownRow {
  category: string;
  spent: number;
  count: number;
  budget: number | null;
  percentUsed: number | null;
  isOverBudget: boolean;
  overBudget: boolean;
}

export interface BudgetStatusSummary {
  cycle: {
    startDateLocal: string;
    endDateLocal: string;
    cycleDay: number;
    daysRemaining: number;
  };
  cycleStartLocal: string;
  cycleEndLocal: string;
  totalSpent: number;
  spent: number;
  monthlyBudget: number;
  budget: number;
  remaining: number;
  isOverBudget: boolean;
  overBudgetAmount: number;
  overBy: number;
  percentUsed: number;
  transactionCount: number;
  topCategories: CategoryBudgetBreakdownRow[];
  categoryBreakdown: CategoryBudgetBreakdownRow[];
}

export function computeBudgetStatus(params: {
  payments: PaymentItem[];
  monthlyBudget?: number;
  monthlyBudgetInr?: number;
  budgetCycleDay?: number;
  budgetCycleStartDay?: number;
  categoryBudgets?: Record<string, number>;
  todayLocal?: string;
  now?: Date;
  timeZone?: string;
}): BudgetStatusSummary {
  const tz = params.timeZone || DEFAULT_TIMEZONE;
  const todayLocal =
    params.todayLocal || getLocalDateParts(params.now ?? new Date(), tz).dateLocal;
  const budget = Math.max(0, Number(params.monthlyBudget ?? params.monthlyBudgetInr ?? 0));
  const cycleDay = Math.max(
    1,
    Math.min(28, Math.round(params.budgetCycleDay ?? params.budgetCycleStartDay ?? 1))
  );

  const [yStr, mStr, dStr] = todayLocal.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);

  let startYear = y;
  let startMonth = m;
  if (d < cycleDay) {
    startMonth -= 1;
    if (startMonth < 1) {
      startMonth = 12;
      startYear -= 1;
    }
  }
  const cycleStartLocal = makeLocalDate(startYear, startMonth, cycleDay);

  let nextStartYear = startYear;
  let nextStartMonth = startMonth + 1;
  if (nextStartMonth > 12) {
    nextStartMonth = 1;
    nextStartYear += 1;
  }
  const nextCycleStartLocal = makeLocalDate(nextStartYear, nextStartMonth, cycleDay);
  const cycleEndLocal = addDaysToLocalDate(nextCycleStartLocal, -1);
  const daysRemaining = Math.max(0, daysBetweenLocalDates(todayLocal, cycleEndLocal));

  const cyclePayments = params.payments.filter((p) => {
    const pDate = getLocalDateParts(new Date(p.timestampUtc), tz).dateLocal;
    return compareLocalDates(pDate, cycleStartLocal) >= 0 && compareLocalDates(pDate, cycleEndLocal) <= 0;
  });

  const safeAmount = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  const spent = Math.round(cyclePayments.reduce((acc, p) => acc + safeAmount(p.amount), 0) * 100) / 100;
  const remaining = Math.round((budget - spent) * 100) / 100;
  const isOverBudget = budget > 0 && spent > budget;
  const overBy = isOverBudget ? Math.round((spent - budget) * 100) / 100 : 0;
  const percentUsed = budget > 0 ? Math.round((spent / budget) * 100) : 0;

  const byCat = new Map<string, { spent: number; count: number }>();
  for (const p of cyclePayments) {
    const amt = safeAmount(p.amount);
    if (amt <= 0) continue;
    const cat = p.category || 'Other';
    const prev = byCat.get(cat) ?? { spent: 0, count: 0 };
    byCat.set(cat, { spent: prev.spent + amt, count: prev.count + 1 });
  }
  // Also include budgeted categories that have 0 spend so users can track them
  for (const [cat, limit] of Object.entries(params.categoryBudgets ?? {})) {
    if (limit > 0 && !byCat.has(cat)) {
      byCat.set(cat, { spent: 0, count: 0 });
    }
  }

  const breakdown: CategoryBudgetBreakdownRow[] = Array.from(byCat.entries())
    .map(([category, info]) => {
      const roundedSpent = Math.round(info.spent * 100) / 100;
      const rawLimit = params.categoryBudgets?.[category];
      const catBudget = typeof rawLimit === 'number' && rawLimit > 0 ? rawLimit : null;
      const catPct = catBudget ? Math.round((roundedSpent / catBudget) * 100) : null;
      const isOver = catBudget !== null && roundedSpent > catBudget;
      return {
        category,
        spent: roundedSpent,
        count: info.count,
        budget: catBudget,
        percentUsed: catPct,
        isOverBudget: isOver,
        overBudget: isOver,
      };
    })
    .sort((a, b) => b.spent - a.spent);

  return {
    cycle: {
      startDateLocal: cycleStartLocal,
      endDateLocal: cycleEndLocal,
      cycleDay,
      daysRemaining,
    },
    cycleStartLocal,
    cycleEndLocal,
    totalSpent: spent,
    spent,
    monthlyBudget: budget,
    budget,
    remaining,
    isOverBudget,
    overBudgetAmount: overBy,
    overBy,
    percentUsed,
    transactionCount: cyclePayments.length,
    topCategories: breakdown,
    categoryBreakdown: breakdown,
  };
}

function escapeCsvCell(value: string | number | undefined): string {
  let str = value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildPaymentsCsv(
  payments: PaymentItem[],
  timeZone: string = DEFAULT_TIMEZONE
): string {
  const header = ['Date', 'Time', 'Merchant', 'Category', 'Method', 'Amount (INR)', 'Source', 'Notes'];
  const rows = [...payments]
    .sort((a, b) => Date.parse(b.timestampUtc) - Date.parse(a.timestampUtc))
    .map((p) => {
      const parts = getLocalDateParts(new Date(p.timestampUtc), timeZone);
      const timeStr = `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
      return [
        parts.dateLocal,
        timeStr,
        p.merchant,
        p.category,
        p.paymentMethod,
        p.amount,
        p.source,
        p.notes ?? '',
      ]
        .map(escapeCsvCell)
        .join(',');
    });
  return [header.join(','), ...rows].join('\r\n');
}

function escapeIcsText(text: string): string {
  return (text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatUtcIcsStamp(iso: string): string {
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export function buildRecurringDueIcs(
  due: RecurringDue,
  timeZone: string = DEFAULT_TIMEZONE
): string {
  const dtStamp = formatUtcIcsStamp(new Date().toISOString());
  const startUtc = localWallClockToUtcIso(due.dueDateLocal, '09:00', timeZone);
  const endUtc = localWallClockToUtcIso(due.dueDateLocal, '09:30', timeZone);
  const rrule =
    due.frequency === 'quarterly'
      ? 'RRULE:FREQ=MONTHLY;INTERVAL=3'
      : due.frequency === 'semester'
      ? 'RRULE:FREQ=MONTHLY;INTERVAL=6'
      : due.frequency === 'custom' && due.frequencyDays
      ? `RRULE:FREQ=DAILY;INTERVAL=${Math.max(1, Math.round(due.frequencyDays))}`
      : 'RRULE:FREQ=MONTHLY';

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Cadence//Recurring Dues//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:cadence-due-${due.id}@cadence.local`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${formatUtcIcsStamp(startUtc)}`,
    `DTEND:${formatUtcIcsStamp(endUtc)}`,
    `SUMMARY:${escapeIcsText(`Due: ${due.title} (${formatInrRs(due.amount)})`)}`,
    `DESCRIPTION:${escapeIcsText(due.notes || `Recurring payment reminder for ${due.title}`)}`,
    rrule,
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`Reminder: ${due.title} due tomorrow`)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.join('\r\n');
}
