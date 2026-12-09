import {
  chunkEmailsForBatch,
  EmailDigestBatchResponseSchema,
  MAX_EMAIL_BATCH_SIZE,
  sanitizePlainText,
} from '../lib/emailDigest';
import { writeDocsBatch } from './syncFirestore';
import { readRecentMail } from './syncFirestore';
import type { Course, MailMessageDoc } from '../types/cadence';

/**
 * Phase B3: rules → AI-batch classification for persisted mail.
 *
 * Whitelisted docs start as classification 'rule'. This pass sends a bounded
 * number of them (newest first) through /api/ai/email-digest-batch — the same
 * endpoint and schema the digest review queue uses — and stamps the verdict
 * back onto the doc. Snippet-only bodies keep Gmail body fetches at zero;
 * the AI still gets enough signal for category/actionable classification.
 */

export const MAIL_AI_MAX_DOCS_PER_RUN = 50;
export const MAIL_AI_MAX_BATCHES_PER_RUN = 5;
export const MAIL_AI_BATCH_SIZE = MAX_EMAIL_BATCH_SIZE;

/**
 * Rules-first gate: AI only sees whitelisted mail that looks important or
 * ambiguous. High-signal sender categories, course-professor senders and
 * action-keyword subjects/snippets qualify; everything else is stamped
 * low-signal so it never re-enters the queue.
 */
const HIGH_SIGNAL_CATEGORIES = new Set(['Professor', 'Exam Cell', 'Placement', 'Bank/UPI']);
const ACTIONABLE_SUBJECT_RE =
  /\b(deadline|due|submit|submission|last date|exam|test|quiz|mid[- ]?sem|end[- ]?sem|viva|grade|result|marks|fee|payment|scholarship|placement|internship|shortlist|offer letter|urgent|action required|assignment|homework|project|lab (submission|report|file)|attendance|counseling|admission|hall ticket)\b/i;

export function looksImportantOrAmbiguous(d: MailMessageDoc, courses: Course[] = []): boolean {
  if (HIGH_SIGNAL_CATEGORIES.has(d.senderCategory)) return true;
  const fromEmail = (d.fromEmail ?? '').trim().toLowerCase();
  if (
    fromEmail &&
    courses.some((c) => c.professorEmail?.trim().toLowerCase() === fromEmail)
  ) {
    return true;
  }
  return ACTIONABLE_SUBJECT_RE.test(`${d.subject} ${d.snippet}`);
}

export interface MailClassifierDeps {
  getAuthHeaders: () => Promise<Record<string, string>>;
  writeDocs?: (uid: string, docs: MailMessageDoc[]) => Promise<number>;
  loadDocs?: (uid: string) => Promise<MailMessageDoc[]>;
  fetchFn?: typeof fetch;
  nowIso?: string;
}

export interface MailClassifyResult {
  classified: number;
  actionable: number;
  batches: number;
  /** Whitelisted docs stamped low-signal without an AI call. */
  skippedLowSignal?: number;
  error?: string;
}

export function selectDocsForAiClassification(
  docs: MailMessageDoc[],
  opts: { maxDocs?: number; courses?: Course[] } | number = {}
): MailMessageDoc[] {
  const maxDocs = typeof opts === 'number' ? opts : (opts.maxDocs ?? MAIL_AI_MAX_DOCS_PER_RUN);
  const courses = typeof opts === 'number' ? [] : (opts.courses ?? []);
  return docs
    .filter(
      (d) =>
        !d.removedAtUtc &&
        d.whitelisted &&
        d.classification === 'rule' &&
        !d.aiClassifiedAtUtc &&
        looksImportantOrAmbiguous(d, courses)
    )
    .sort((a, b) => Date.parse(b.receivedAtUtc) - Date.parse(a.receivedAtUtc))
    .slice(0, maxDocs);
}

export async function classifyPendingMailDocs(params: {
  ownerId: string;
  timeZone?: string;
  courses?: Course[];
  docs?: MailMessageDoc[];
  /** Cap on AI batch calls this run (each batch = 1 AI call). */
  maxBatches?: number;
  deps: MailClassifierDeps;
}): Promise<MailClassifyResult> {
  const { ownerId, deps } = params;
  const nowIso = deps.nowIso ?? new Date().toISOString();
  const loadDocs = deps.loadDocs ?? ((uid: string) => readRecentMail(uid, 100));
  const writeDocs = deps.writeDocs ?? ((uid: string, d: MailMessageDoc[]) => writeDocsBatch(uid, 'mail', d));
  const fetchFn = deps.fetchFn ?? fetch;

  const docs = params.docs ?? (await loadDocs(ownerId));
  const pending = selectDocsForAiClassification(docs, {
    maxDocs: MAIL_AI_MAX_DOCS_PER_RUN,
    courses: params.courses,
  });

  // Low-signal whitelisted docs are stamped once so they never re-enter the
  // AI queue; only important/ambiguous mail consumes AI calls.
  const lowSignal = docs.filter(
    (d) =>
      !d.removedAtUtc &&
      d.whitelisted &&
      d.classification === 'rule' &&
      !d.aiClassifiedAtUtc &&
      !looksImportantOrAmbiguous(d, params.courses ?? [])
  );
  const stampedLowSignal: MailMessageDoc[] = lowSignal.map((d) => ({
    ...d,
    classificationReason: 'low_signal_rules',
    aiClassifiedAtUtc: nowIso,
    updatedAtUtc: nowIso,
    aiCategory: 'general',
    aiActionable: false,
  }));

  if (pending.length === 0) {
    if (stampedLowSignal.length > 0) await writeDocs(ownerId, stampedLowSignal);
    return { classified: 0, actionable: 0, batches: 0, skippedLowSignal: stampedLowSignal.length };
  }

  const authHeaders = await deps.getAuthHeaders();
  const maxBatches = Math.max(
    0,
    Math.min(MAIL_AI_MAX_BATCHES_PER_RUN, params.maxBatches ?? MAIL_AI_MAX_BATCHES_PER_RUN)
  );
  const batches = chunkEmailsForBatch(pending, MAIL_AI_BATCH_SIZE).slice(0, maxBatches);
  const byId = new Map(pending.map((d) => [d.id, d]));
  const failedIds = new Set<string>();
  const updated: MailMessageDoc[] = [];
  let actionable = 0;
  let batchesDone = 0;

  for (const batch of batches) {
    try {
      const res = await fetchFn('/api/ai/email-digest-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          timeZone: params.timeZone,
          courses: (params.courses ?? []).map((c) => ({
            id: c.id,
            code: c.code,
            name: c.name,
            professorEmail: c.professorEmail,
          })),
          emails: batch.map((d) => ({
            messageId: d.id,
            from: d.from,
            subject: d.subject,
            dateUtc: d.receivedAtUtc,
            receivedAtUtc: d.receivedAtUtc,
            bodyText: sanitizePlainText(d.snippet || d.subject, 2400),
          })),
        }),
      });
      batchesDone += 1;
      if (!res.ok) {
        for (const d of batch) failedIds.add(d.id);
        continue;
      }
      const rawJson = await res.json();
      const parsed = EmailDigestBatchResponseSchema.safeParse(rawJson);
      const verdicts = new Map(
        parsed.success ? parsed.data.items.map((i) => [i.messageId, i]) : []
      );
      for (const d of batch) {
        const v = verdicts.get(d.id);
        const next: MailMessageDoc = {
          ...d,
          classification: 'ai',
          aiClassifiedAtUtc: nowIso,
          updatedAtUtc: nowIso,
          aiCategory: v?.category ?? 'general',
          aiActionable: v?.actionable ?? false,
          aiConfidence: v?.confidence,
        };
        if (next.aiActionable) actionable += 1;
        updated.push(next);
        byId.delete(d.id);
      }
    } catch {
      for (const d of batch) failedIds.add(d.id);
    }
  }

  // Docs the AI never returned a verdict for still get stamped so they don't
  // loop forever — recorded as non-actionable 'general'. Failed batches stay
  // pending for the next run.
  for (const d of byId.values()) {
    if (failedIds.has(d.id)) continue;
    updated.push({
      ...d,
      classification: 'ai',
      aiClassifiedAtUtc: nowIso,
      updatedAtUtc: nowIso,
      aiCategory: 'general',
      aiActionable: false,
    });
  }

  const allWrites = [...updated, ...stampedLowSignal];
  if (allWrites.length > 0) {
    await writeDocs(ownerId, allWrites);
  }
  return {
    classified: updated.length,
    actionable,
    batches: batchesDone,
    skippedLowSignal: stampedLowSignal.length,
  };
}
