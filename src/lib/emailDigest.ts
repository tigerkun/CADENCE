import { z } from 'zod';
import {
  DEFAULT_TIMEZONE,
  getLocalDateParts,
  isValidCalendarDate,
  localWallClockToUtcIso,
} from './dates';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type CollegeEmailDigestItem,
  type Course,
  type EmailDigestCategory,
  type EmailReviewItem,
  type TaskItem,
} from '../types/cadence';

export const MAX_EMAIL_BATCH_SIZE = 10;
export const GMAIL_DIGEST_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

export type GmailErrorReason =
  | 'token_expired'
  | 'scope_denied'
  | 'workspace_blocked'
  | 'network'
  | 'unknown';

export interface EmailReviewEdits {
  title?: string;
  category?: EmailDigestCategory;
  dateLocal?: string | null;
  timeLocal?: string | null;
  endTimeLocal?: string | null;
  location?: string | null;
  linkedCourseId?: string;
}

const EmailDigestExtractedItemSchema = z.object({
  messageId: z.string().min(1),
  actionable: z.boolean(),
  category: z.enum(['assignment', 'exam', 'schedule_change', 'fee', 'event', 'general']),
  title: z.string().min(1),
  summary: z.string().default(''),
  dateLocal: z.string().nullable().optional(),
  timeLocal: z.string().nullable().optional(),
  endTimeLocal: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  courseHint: z.string().nullable().optional(),
  confidence: z.enum(['high', 'low']).default('low'),
});

export type EmailDigestExtractedItem = z.infer<typeof EmailDigestExtractedItemSchema>;

export const EmailDigestBatchResponseSchema = z.object({
  items: z.array(EmailDigestExtractedItemSchema).default([]),
});

export type EmailDigestBatchResponse = z.infer<typeof EmailDigestBatchResponseSchema>;

/**
 * Strips HTML tags, scripts, style blocks, markdown syntax, and control characters
 * so email text is strictly plain text before AI extraction or UI display.
 */
export function sanitizePlainText(input: string, maxLen = 2000): string {
  if (!input) return '';
  let out = String(input)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    // Second pass after entity decoding prevents &lt;script&gt; / &lt;img&gt; injection
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/[*_`~#]{2,}/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (maxLen > 0 && out.length > maxLen) {
    out = out.slice(0, maxLen).trim();
  }
  return out;
}

export function buildGmailMessageUrl(messageId: string): string {
  const clean = encodeURIComponent((messageId || '').trim());
  return clean ? `https://mail.google.com/mail/u/0/#all/${clean}` : 'https://mail.google.com/mail/u/0/#inbox';
}

export function parseEmailHeaderAddress(rawFrom: string): {
  displayName: string;
  email: string;
  domain: string;
} {
  const cleaned = sanitizePlainText(rawFrom || '', 240);
  const angleMatch = cleaned.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>/);
  let displayName = '';
  let email = '';

  if (angleMatch) {
    displayName = angleMatch[1].replace(/^["'\s]+|["'\s]+$/g, '').trim();
    email = angleMatch[2].trim().toLowerCase();
  } else {
    const bareMatch = cleaned.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
    if (bareMatch) {
      email = bareMatch[1].toLowerCase();
      displayName = cleaned.replace(bareMatch[0], '').replace(/^["'\s]+|["'\s]+$/g, '').trim();
    } else {
      displayName = cleaned;
    }
  }

  const domain = email.includes('@') ? email.split('@')[1].toLowerCase() : '';
  return { displayName, email, domain };
}

export function classifyGmailError(
  status: number,
  bodyText: string
): { reason: GmailErrorReason; message: string } {
  const lower = (bodyText || '').toLowerCase();
  if (status === 401 || lower.includes('invalid credentials') || lower.includes('token') && lower.includes('expired')) {
    return {
      reason: 'token_expired',
      message:
        'Your Google session expired. Tap Reconnect Google to refresh read-only Gmail access, or use Paste Email Text below.',
    };
  }
  if (
    lower.includes('admin_policy_enforced') ||
    lower.includes('access_denied') ||
    lower.includes('org_internal') ||
    lower.includes('blocked by') ||
    lower.includes('disabled by your administrator')
  ) {
    return {
      reason: 'workspace_blocked',
      message:
        'Your college Google Workspace admin restricts Gmail API access. Use Paste Email Text or iPhone Share Sheet instead.',
    };
  }
  if (
    status === 403 ||
    lower.includes('insufficient') ||
    lower.includes('permission') ||
    lower.includes('scope')
  ) {
    return {
      reason: 'scope_denied',
      message:
        'Read-only Gmail permission was not granted. Reconnect Google and allow read-only Gmail access, or paste emails manually.',
    };
  }
  return {
    reason: 'unknown',
    message: `Gmail read error (${status}). You can still paste email text directly below.`,
  };
}

const NEWSLETTER_SUBJECT_PATTERNS = [
  /\bnewsletter\b/i,
  /\bweekly digest\b/i,
  /\bdaily digest\b/i,
  /\bpromotional\b/i,
  /\bunsubscribe\b/i,
  /\bflash sale\b/i,
  /\b\d+%\s*off\b/i,
  /\bspecial offer\b/i,
  /\bmarketing\b/i,
];

const NEWSLETTER_SENDER_PATTERNS = [
  /^newsletter@/i,
  /^marketing@/i,
  /^promo(tions)?@/i,
  /^offers?@/i,
  /^digest@/i,
  /mailchimp\.com$/i,
  /sendgrid\.net$/i,
  /substack\.com$/i,
  /beehiiv\.com$/i,
  /constantcontact\.com$/i,
];

const CRITICAL_COLLEGE_OVERRIDE_RE =
  /\b(exam|mid[- ]?sem|end[- ]?sem|quiz|assignment|deadline|submission|viva|lab|timetable|reschedul|cancel|fee|hostel|mess|placement|shortlist|interview|grade|attendance|hall ticket|admit card)\b/i;

export function isNewsletterOrBulkEmail(headers: {
  from: string;
  subject: string;
  listUnsubscribe?: string;
  precedence?: string;
  autoSubmitted?: string;
}): { skip: boolean; reason?: string } {
  const { email, domain } = parseEmailHeaderAddress(headers.from);
  const subject = headers.subject || '';
  const precedence = (headers.precedence || '').trim().toLowerCase();
  const listUnsub = (headers.listUnsubscribe || '').trim();
  const autoSubmitted = (headers.autoSubmitted || '').trim().toLowerCase();

  // Never skip urgent academic/exam/fee/placement notices even if sent via college mailing list
  const looksAcademicCritical = CRITICAL_COLLEGE_OVERRIDE_RE.test(subject);

  if (NEWSLETTER_SENDER_PATTERNS.some((re) => re.test(email) || re.test(domain))) {
    return { skip: true, reason: 'bulk_sender' };
  }
  if (NEWSLETTER_SUBJECT_PATTERNS.some((re) => re.test(subject)) && !looksAcademicCritical) {
    return { skip: true, reason: 'newsletter_subject' };
  }
  if (listUnsub && !looksAcademicCritical) {
    return { skip: true, reason: 'list_unsubscribe' };
  }
  if ((precedence === 'bulk' || precedence === 'junk' || precedence === 'list') && !looksAcademicCritical) {
    return { skip: true, reason: 'bulk_precedence' };
  }
  if (autoSubmitted && autoSubmitted !== 'no' && !looksAcademicCritical) {
    return { skip: true, reason: 'auto_submitted' };
  }
  return { skip: false };
}

export function matchesSenderWhitelist(
  rawFrom: string,
  whitelist: string[],
  courses: Course[] = []
): boolean {
  const { email, domain } = parseEmailHeaderAddress(rawFrom);
  const fullLower = (rawFrom || '').toLowerCase();

  const entries = [
    ...(whitelist || []),
    ...courses.map((c) => c.professorEmail || '').filter(Boolean),
  ]
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  if (entries.length === 0) return true;

  for (const entry of entries) {
    if (entry.startsWith('@')) {
      const dom = entry.slice(1);
      if (domain === dom || domain.endsWith(`.${dom}`)) return true;
    } else if (entry.includes('@')) {
      if (email === entry || fullLower.includes(entry)) return true;
    } else {
      // Bare domain or keyword
      if (domain === entry || domain.endsWith(`.${entry}`) || email.includes(entry) || fullLower.includes(entry)) {
        return true;
      }
    }
  }
  return false;
}

export function buildGmailDigestQuery(params: {
  whitelist: string[];
  courses?: Course[];
  daysWindow?: 7 | 14 | 30;
  includeBankAlerts?: boolean;
  bankSenders?: string[];
}): string {
  const days = params.daysWindow === 7 || params.daysWindow === 30 ? params.daysWindow : 14;
  const senderTerms = new Set<string>();

  for (const raw of params.whitelist || []) {
    const clean = raw.trim().replace(/^@/, '');
    if (clean) senderTerms.add(`from:${clean}`);
  }
  for (const c of params.courses || []) {
    const prof = c.professorEmail?.trim();
    if (prof) senderTerms.add(`from:${prof}`);
  }
  if (params.includeBankAlerts) {
    for (const raw of params.bankSenders || []) {
      const clean = raw.trim().replace(/^@/, '');
      if (clean) senderTerms.add(`from:${clean}`);
    }
  }

  const base = `newer_than:${days}d -in:spam -in:trash -category:promotions -category:social`;
  if (senderTerms.size === 0) {
    return base;
  }
  const fromClause = `(${Array.from(senderTerms).slice(0, 25).join(' OR ')})`;
  return `${base} ${fromClause}`;
}

export function classifyEmailSenderCategory(
  rawFrom: string,
  subject: string
): CollegeEmailDigestItem['senderCategory'] {
  const combined = `${rawFrom} ${subject}`.toLowerCase();
  if (/\b(hdfc|icici|sbi|axis|kotak|upi|paytm|gpay|phonepe|debited|credited|transaction|card\s+ending|a\/c)\b/i.test(combined)) {
    return 'Bank/UPI';
  }
  if (/\b(exam|controller|coe|hall\s*ticket|mid[- ]?sem|end[- ]?sem|invigilation|grade)\b/i.test(combined)) {
    return 'Exam Cell';
  }
  if (/\b(placement|tpo|intern|recruit|campus\s+drive|shortlist|offer\s+letter|cdc)\b/i.test(combined)) {
    return 'Placement';
  }
  if (/\b(prof\.?|dr\.?|faculty|ta\b|assignment|lecture|tutorial|lab\b|course)\b/i.test(combined)) {
    return 'Professor';
  }
  return 'College';
}

export function chunkEmailsForBatch<T>(items: T[], batchSize = MAX_EMAIL_BATCH_SIZE): T[][] {
  const safeSize = Math.max(1, Math.min(MAX_EMAIL_BATCH_SIZE, Math.floor(batchSize)));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
}

function normalizeTitleTokens(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchCourseForEmail(
  from: string,
  subject: string,
  courseHint: string | null | undefined,
  courses: Course[]
): string | undefined {
  const { email } = parseEmailHeaderAddress(from);
  if (email) {
    const byProf = courses.find((c) => c.professorEmail && c.professorEmail.trim().toLowerCase() === email);
    if (byProf) return byProf.id;
  }
  const haystack = `${courseHint || ''} ${subject}`.toLowerCase();
  for (const c of courses) {
    if (c.code && haystack.includes(c.code.toLowerCase())) return c.id;
    if (c.name && c.name.length >= 4 && haystack.includes(c.name.toLowerCase())) return c.id;
  }
  return undefined;
}

export function buildEmailReviewItemFromExtraction(params: {
  extracted: EmailDigestExtractedItem;
  from: string;
  subject: string;
  receivedAtUtc: string;
  courses: Course[];
  tasks: TaskItem[];
  academicEvents: AcademicEvent[];
  emailReviewQueue: EmailReviewItem[];
  processedEmailIds: string[];
}): EmailReviewItem & { duplicateOf?: string } {
  const { extracted, from, subject, receivedAtUtc, courses, tasks, academicEvents, emailReviewQueue } =
    params;

  const cleanTitle = sanitizePlainText(extracted.title || subject, 160);
  const cleanSummary = sanitizePlainText(extracted.summary || subject, 320);
  const dateLocal =
    extracted.dateLocal && isValidCalendarDate(extracted.dateLocal) ? extracted.dateLocal : null;
  const timeLocal =
    extracted.timeLocal && /^\d{2}:\d{2}$/.test(extracted.timeLocal) ? extracted.timeLocal : null;
  const endTimeLocal =
    extracted.endTimeLocal && /^\d{2}:\d{2}$/.test(extracted.endTimeLocal)
      ? extracted.endTimeLocal
      : null;

  const linkedCourseId = matchCourseForEmail(from, subject, extracted.courseHint, courses);

  // Deduplication checks: exact messageId already queued or already converted
  let duplicateOf: string | undefined;
  let possibleDuplicateReason: string | undefined;

  const existingQueued = emailReviewQueue.find((q) => q.messageId === extracted.messageId);
  if (existingQueued) {
    duplicateOf = existingQueued.id;
    possibleDuplicateReason = 'Already in Email Review Queue';
  }

  const existingTaskByMsg = tasks.find((t) => t.sourceMessageId === extracted.messageId);
  if (!duplicateOf && existingTaskByMsg) {
    duplicateOf = existingTaskByMsg.id;
    possibleDuplicateReason = `Already added as task "${existingTaskByMsg.title}"`;
  }

  const existingEventByMsg = academicEvents.find((e) => e.sourceMessageId === extracted.messageId);
  if (!duplicateOf && existingEventByMsg) {
    duplicateOf = existingEventByMsg.id;
    possibleDuplicateReason = `Already added as event "${existingEventByMsg.title}"`;
  }

  // Fuzzy duplicate warning (still surfaceable, just flagged)
  if (!possibleDuplicateReason) {
    const normTitle = normalizeTitleTokens(cleanTitle);
    const matchingTask = tasks.find(
      (t) => !t.archived && normalizeTitleTokens(t.title) === normTitle
    );
    if (matchingTask) {
      possibleDuplicateReason = `Similar task exists: "${matchingTask.title}"`;
    } else if (dateLocal) {
      const matchingEv = academicEvents.find(
        (e) => e.startDate === dateLocal && normalizeTitleTokens(e.title) === normTitle
      );
      if (matchingEv) {
        possibleDuplicateReason = `Similar event on ${dateLocal}: "${matchingEv.title}"`;
      }
    }
  }

  const safeIdSuffix = extracted.messageId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28) || 'msg';
  return {
    id: `emrev_${safeIdSuffix}_${Date.now().toString(36)}`,
    messageId: extracted.messageId,
    from: sanitizePlainText(from, 160),
    subject: sanitizePlainText(subject, 200),
    receivedAtUtc,
    firstSeenAt: new Date().toISOString(),
    opened: false,
    category: extracted.category,
    title: cleanTitle,
    summary: cleanSummary,
    dateLocal,
    timeLocal,
    endTimeLocal,
    location: extracted.location ? sanitizePlainText(extracted.location, 100) : null,
    courseHint: extracted.courseHint ? sanitizePlainText(extracted.courseHint, 100) : null,
    linkedCourseId,
    confidence: extracted.confidence,
    status: 'pending',
    ...(possibleDuplicateReason ? { possibleDuplicateReason } : {}),
    ...(duplicateOf ? { duplicateOf } : {}),
  };
}

export function buildAcceptedEntityFromEmail(params: {
  item: EmailReviewItem;
  edits?: EmailReviewEdits;
  ownerId: string;
  courses: Course[];
  timeZone?: string;
  nowIso?: string;
}): { kind: 'academicEvent'; event: AcademicEvent } | { kind: 'task'; task: TaskItem } {
  const { item, edits, ownerId, courses } = params;
  const tz = params.timeZone || DEFAULT_TIMEZONE;
  const nowIso = params.nowIso || new Date().toISOString();

  const title = sanitizePlainText(edits?.title?.trim() || item.title, 160);
  const category = edits?.category ?? item.category;
  const dateLocal =
    edits?.dateLocal !== undefined
      ? edits.dateLocal && isValidCalendarDate(edits.dateLocal)
        ? edits.dateLocal
        : null
      : item.dateLocal && isValidCalendarDate(item.dateLocal)
      ? item.dateLocal
      : null;
  const timeLocal =
    edits?.timeLocal !== undefined
      ? edits.timeLocal && /^\d{2}:\d{2}$/.test(edits.timeLocal)
        ? edits.timeLocal
        : null
      : item.timeLocal && /^\d{2}:\d{2}$/.test(item.timeLocal)
      ? item.timeLocal
      : null;
  const endTimeLocal =
    edits?.endTimeLocal !== undefined
      ? edits.endTimeLocal && /^\d{2}:\d{2}$/.test(edits.endTimeLocal)
        ? edits.endTimeLocal
        : null
      : item.endTimeLocal && /^\d{2}:\d{2}$/.test(item.endTimeLocal)
      ? item.endTimeLocal
      : null;
  const location =
    edits?.location !== undefined
      ? edits.location
        ? sanitizePlainText(edits.location, 100)
        : undefined
      : item.location
      ? sanitizePlainText(item.location, 100)
      : undefined;
  const courseId = edits?.linkedCourseId !== undefined ? edits.linkedCourseId || undefined : item.linkedCourseId;
  const course = courseId ? courses.find((c) => c.id === courseId) : undefined;

  const isEventCategory = category === 'exam' || category === 'event' || category === 'schedule_change';

  if (isEventCategory && dateLocal) {
    const eventType: AcademicEvent['type'] = category === 'exam' ? 'exam' : 'event';
    const event: AcademicEvent = {
      ownerId,
      id: `ev_email_${item.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)}`,
      type: eventType,
      title,
      startDate: dateLocal,
      endDate: dateLocal,
      allDay: !timeLocal,
      ...(courseId ? { courseId } : {}),
      ...(timeLocal ? { startTimeLocal: timeLocal } : {}),
      ...(endTimeLocal ? { endTimeLocal } : {}),
      ...(location ? { room: location, mapsQuery: location } : {}),
      notes: `${item.summary}\nFrom: ${item.from} (${item.subject})`.trim(),
      source: 'email',
      confidence: item.confidence,
      confirmed: true,
      sourceMessageId: item.messageId,
      isSample: false,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    };
    return { kind: 'academicEvent', event };
  }

  let dueAtUtc: string | null = null;
  let hasDueTime = false;
  if (dateLocal) {
    const wallTime = timeLocal ?? '23:59';
    dueAtUtc = localWallClockToUtcIso(dateLocal, wallTime, tz);
    hasDueTime = Boolean(timeLocal);
  } else {
    const todayLocal = getLocalDateParts(new Date(nowIso), tz).dateLocal;
    if (category === 'fee') {
      dueAtUtc = localWallClockToUtcIso(todayLocal, '23:59', tz);
    }
  }

  const task: TaskItem = {
    ownerId,
    id: `task_email_${item.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)}`,
    title,
    notes: `${item.summary}${location ? `\nLocation: ${location}` : ''}\nFrom: ${item.from}`.trim(),
    source: 'email',
    ...(courseId ? { courseId } : {}),
    subjectLabel: course ? `${course.code} · ${course.name}` : item.courseHint || undefined,
    dueAtUtc,
    hasDueTime,
    effort: category === 'exam' ? 'high' : 'medium',
    completed: false,
    archived: false,
    subtasksById: {},
    firstSeenAt: item.firstSeenAt || nowIso,
    openedAt: nowIso,
    sourceMessageId: item.messageId,
    updatedAtUtc: nowIso,
    isSample: false,
    schemaVersion: SCHEMA_VERSION,
  };
  return { kind: 'task', task };
}
