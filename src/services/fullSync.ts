import {
  WorkspaceApiError,
  WorkspaceAuthError,
  fetchClassroomPosts,
  fetchGmailHistoryPage,
  fetchGmailMessageListPage,
  fetchGmailMessageMetadata,
  fetchGmailProfile,
  type ClassroomPostRaw,
} from './googleWorkspace';
import {
  classifyEmailSenderCategory,
  isNewsletterOrBulkEmail,
  matchesSenderWhitelist,
  parseEmailHeaderAddress,
  sanitizePlainText,
  buildGmailDigestQuery,
  type EmailDigestDaysWindow,
} from '../lib/emailDigest';
import {
  SYNC_MAX_PAGES_PER_RUN,
  SYNC_SOFT_CAP_DOCS,
  cursorKey,
  isHistoryExpiredError,
  maxWatermark,
  planSyncRun,
  recordSyncFailure,
  recordSyncSuccess,
  sliceForBudget,
} from '../lib/syncEngine';
import {
  getMailDoc,
  markDocsRemoved,
  readSyncState,
  writeDocsBatch,
  writeSyncState,
} from './syncFirestore';
import { isOtpOrSecurityCodeMail, mergeUsageEstimate } from '../lib/mailSyncExtras';
import { SCHEMA_VERSION } from '../types/cadence';
import type {
  ClassroomPostDoc,
  Course,
  MailMessageDoc,
  SyncCursor,
  SyncRunStats,
  SyncStateDoc,
  SyncUsageDaily,
} from '../types/cadence';

/**
 * Phase B orchestrator: bounded, resumable, incremental Google → Firestore sync.
 * Google calls are metadata-first; Firestore writes are batched and soft-capped.
 * All persistence is injectable so the whole flow is unit-testable with a mocked
 * fetchFn and in-memory store.
 */

export interface FullSyncStore {
  readState(uid: string): Promise<SyncStateDoc | null>;
  writeState(uid: string, cursors: Record<string, SyncCursor>, usage?: SyncUsageDaily): Promise<void>;
  writeMail(uid: string, docs: MailMessageDoc[]): Promise<number>;
  writePosts(uid: string, docs: ClassroomPostDoc[]): Promise<number>;
  markMailRemoved(uid: string, ids: string[], removedAtIso: string): Promise<void>;
  getMail(uid: string, id: string): Promise<MailMessageDoc | null>;
}

export const defaultFullSyncStore: FullSyncStore = {
  readState: readSyncState,
  writeState: writeSyncState,
  writeMail: (uid, docs) => writeDocsBatch(uid, 'mail', docs),
  writePosts: (uid, docs) => writeDocsBatch(uid, 'classroomPosts', docs),
  markMailRemoved: (uid, ids, removedAtIso) => markDocsRemoved(uid, 'mail', ids, removedAtIso),
  getMail: getMailDoc,
};

export interface FullSyncParams {
  accessToken: string;
  ownerId: string;
  whitelist: string[];
  courses?: Course[];
  daysWindow?: EmailDigestDaysWindow;
  includeBankAlerts?: boolean;
  bankSenders?: string[];
  includeUpdates?: boolean;
  includePromotions?: boolean;
  includeSocial?: boolean;
  includeSent?: boolean;
  classroom?: {
    selectedCourseIds?: string[];
    hiddenCourseIds?: string[];
    /** Skip classroom leg entirely when false. */
    enabled?: boolean;
  };
  gmail?: { enabled?: boolean };
  maxDocsPerRun?: number;
  /** Min ms between completions per cursor; 0 = unrestricted (manual sync). */
  minIntervalMs?: number;
  /** Cooperative cancel — checked between pages/batches; cursor stays resumable. */
  isCancelled?: () => boolean;
  /** Progress callback for the UI progress bar (best-effort, per page/batch). */
  onProgress?: (p: { source: 'gmail' | 'classroom'; phase: string; processed: number; written: number }) => void;
  fetchFn?: typeof fetch;
  nowMs?: number;
  /** IANA timezone for the daily usage bucket (defaults to Asia/Kolkata). */
  timeZone?: string;
  store?: Partial<FullSyncStore>;
}

export interface FullSyncResult {
  ok: boolean;
  gmail?: {
    mode: string;
    added: number;
    deleted: number;
    written: number;
    skippedBulk: number;
    skippedNonWhitelist: number;
    skippedOtp: number;
    metaFailed?: number;
    capped: boolean;
    cancelled?: boolean;
    error?: string;
  };
  classroom?: {
    mode: string;
    fetched: number;
    written: number;
    coursesSynced: number;
    coursesFailed: number;
    capped: boolean;
    cancelled?: boolean;
    error?: string;
  };
  /** True when the run stopped early via isCancelled (cursor is resumable). */
  cancelled?: boolean;
  cursors: Record<string, SyncCursor>;
  durationMs: number;
}

const META_CONCURRENCY = 15;

interface GmailDocBuild {
  doc: MailMessageDoc;
  whitelisted: boolean;
  bulkSkippedReason?: string;
}

function buildMailDocFromMeta(
  meta: Awaited<ReturnType<typeof fetchGmailMessageMetadata>>,
  params: {
    ownerId: string;
    nowIso: string;
    whitelist: string[];
    courses?: Course[];
    includeBankAlerts?: boolean;
    bankSenders?: string[];
    previous?: MailMessageDoc | null;
  }
): GmailDocBuild {
  const rawFrom = meta.headers['from'] ?? '';
  const subject = sanitizePlainText(meta.headers['subject'] ?? '', 220) || '(No subject)';
  const parsed = parseEmailHeaderAddress(rawFrom);
  const from =
    parsed.displayName && parsed.email && parsed.displayName !== parsed.email
      ? `${parsed.displayName} <${parsed.email}>`
      : parsed.email || parsed.displayName || sanitizePlainText(rawFrom, 180);

  const bulk = isNewsletterOrBulkEmail(
    {
      from: rawFrom,
      subject,
      listUnsubscribe: meta.headers['list-unsubscribe'],
      precedence: meta.headers['precedence'],
      autoSubmitted: meta.headers['auto-submitted'],
    },
    { whitelist: params.whitelist, courses: params.courses }
  );

  const senderCategory = classifyEmailSenderCategory(rawFrom, subject);
  const bankMatch =
    Boolean(params.includeBankAlerts) &&
    (senderCategory === 'Bank/UPI' ||
      matchesSenderWhitelist(rawFrom, params.bankSenders ?? [], []));
  const enforceWhitelist =
    params.whitelist.length > 0 || (params.courses ?? []).some((c) => Boolean(c.professorEmail));
  const whitelisted =
    !bulk.skip &&
    (!enforceWhitelist ||
      bankMatch ||
      matchesSenderWhitelist(rawFrom, params.whitelist, params.courses ?? []));

  const receivedAtUtc = meta.internalDateMs
    ? new Date(meta.internalDateMs).toISOString()
    : params.nowIso;
  const prev = params.previous;

  const doc: MailMessageDoc = {
    ownerId: params.ownerId,
    id: meta.id,
    threadId: meta.threadId,
    from,
    fromEmail: parsed.email || undefined,
    fromDomain: parsed.domain || undefined,
    subject,
    snippet: sanitizePlainText(meta.snippet || '', 260),
    receivedAtUtc,
    labelIds: meta.labelIds,
    whitelisted,
    senderCategory,
    bulkSkippedReason: bulk.skip ? bulk.reason : whitelisted ? undefined : 'non_whitelisted',
    classification: prev?.aiClassifiedAtUtc
      ? 'ai'
      : whitelisted
        ? 'rule'
        : 'skipped',
    classificationReason: whitelisted ? 'whitelist_match' : bulk.skip ? bulk.reason : 'non_whitelisted',
    openedAtUtc: prev?.openedAtUtc,
    // Carry AI verdicts forward: a re-fetched message must not lose its
    // classification or re-enter the AI queue.
    aiCategory: prev?.aiCategory,
    aiActionable: prev?.aiActionable,
    aiConfidence: prev?.aiConfidence,
    aiClassifiedAtUtc: prev?.aiClassifiedAtUtc,
    firstSeenAtUtc: prev?.firstSeenAtUtc ?? params.nowIso,
    updatedAtUtc: params.nowIso,
    schemaVersion: SCHEMA_VERSION,
  };
  return { doc, whitelisted, bulkSkippedReason: doc.bulkSkippedReason };
}

/** Stable stringify for change detection (sorted keys, undefined dropped). */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/**
 * True when the rebuilt doc differs from the stored one in any field except
 * the volatile updatedAtUtc stamp. Used to skip rewriting unchanged docs.
 */
export function mailDocContentChanged(prev: MailMessageDoc, next: MailMessageDoc): boolean {
  const strip = (d: MailMessageDoc) => {
    const { updatedAtUtc: _u, ...rest } = d;
    return stableStringify(rest);
  };
  return strip(prev) !== strip(next);
}

interface MetaBatchResult {
  metas: Array<Awaited<ReturnType<typeof fetchGmailMessageMetadata>> | null>;
  /** Non-fatal metadata failures (deleted/invalid messages) — counted for coverage. */
  failed: number;
}

/**
 * Fetch message metadata in batches. Fatal errors (auth, rate-limit, 5xx)
 * abort the run so the cursor is NOT advanced past unfetched messages —
 * previously every rejection became `null` and a backfill could mark itself
 * complete while silently dropping most of the window.
 */
async function fetchMetasBatched(
  accessToken: string,
  ids: string[],
  fetchFn: typeof fetch
): Promise<MetaBatchResult> {
  const metas: MetaBatchResult['metas'] = [];
  let failed = 0;
  for (let i = 0; i < ids.length; i += META_CONCURRENCY) {
    const batch = ids.slice(i, i + META_CONCURRENCY);
    const settled = await Promise.allSettled(
      batch.map((id) => fetchGmailMessageMetadata(accessToken, id, { fetchFn }))
    );
    let fatal: unknown = null;
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        metas.push(s.value);
        continue;
      }
      const reason: unknown = s.reason;
      const isFatal =
        reason instanceof WorkspaceAuthError ||
        (reason instanceof WorkspaceApiError && (reason.status === 429 || reason.status >= 500));
      if (isFatal) {
        fatal = fatal ?? reason;
      } else {
        metas.push(null);
        failed += 1;
      }
    }
    if (fatal) throw fatal;
  }
  return { metas, failed };
}

async function runGmailSync(
  params: FullSyncParams,
  store: FullSyncStore,
  cursors: Record<string, SyncCursor>,
  docBudget: number,
  fsUsage: { reads: number; writes: number }
): Promise<{ cursor?: SyncCursor; result?: FullSyncResult['gmail']; capped: boolean; cancelled?: boolean }> {
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const fetchFn = params.fetchFn ?? fetch;
  const key = cursorKey('gmail');
  const prev = cursors[key];
  const plan = planSyncRun(prev, { nowMs: params.nowMs, minIntervalMs: params.minIntervalMs });
  if (plan.mode === 'skip') {
    return { result: { mode: 'skip', added: 0, deleted: 0, written: 0, skippedBulk: 0, skippedNonWhitelist: 0, skippedOtp: 0, capped: false }, capped: false };
  }

  const stats = { added: 0, deleted: 0, written: 0, skippedBulk: 0, skippedNonWhitelist: 0, skippedOtp: 0, metaFailed: 0 };
  let budgetLeft = docBudget;
  let capped = false;
  let cancelled = false;
  let gmailEstimate: number | undefined;
  const isCancelled = () => params.isCancelled?.() === true;
  const progress = (phase: string) =>
    params.onProgress?.({ source: 'gmail', phase, processed: stats.added, written: stats.written });

  const profile = await fetchGmailProfile(params.accessToken, { fetchFn });
  const anchorHistoryId = profile.historyId;

  const writeChunk = async (docs: MailMessageDoc[]): Promise<void> => {
    if (docs.length === 0) return;
    const n = await store.writeMail(params.ownerId, docs);
    stats.written += n;
    fsUsage.writes += n;
    budgetLeft -= n;
  };

  const finishCursor = (patch: Partial<SyncCursor>): SyncCursor => {
    const base = recordSyncSuccess(prev, nowIso, patch);
    base.lastRunStats = {
      atUtc: nowIso,
      added: stats.added,
      deleted: stats.deleted,
      written: stats.written,
      skippedOtp: stats.skippedOtp,
      skippedBulk: stats.skippedBulk,
      skippedNonWhitelist: stats.skippedNonWhitelist,
      metaFailed: stats.metaFailed,
      ...(gmailEstimate !== undefined ? { gmailEstimate } : {}),
    };
    return base;
  };

  const buildDocsForIds = async (
    ids: string[],
    preserveExisting: boolean
  ): Promise<MailMessageDoc[]> => {
    const { metas, failed } = await fetchMetasBatched(params.accessToken, ids, fetchFn);
    stats.metaFailed += failed;
    const docs: MailMessageDoc[] = [];
    for (let j = 0; j < metas.length; j++) {
      const meta = metas[j];
      if (!meta) continue;
      // OTP / security-code mail is never stored — no doc, no snippet.
      if (
        isOtpOrSecurityCodeMail({
          from: meta.headers['from'],
          subject: meta.headers['subject'],
          snippet: meta.snippet,
        })
      ) {
        stats.skippedOtp += 1;
        continue;
      }
      let previous: MailMessageDoc | null = null;
      if (preserveExisting) {
        fsUsage.reads += 1;
        previous = await store.getMail(params.ownerId, meta.id).catch(() => null);
      }
      const built = buildMailDocFromMeta(meta, {
        ownerId: params.ownerId,
        nowIso,
        whitelist: params.whitelist,
        courses: params.courses,
        includeBankAlerts: params.includeBankAlerts,
        bankSenders: params.bankSenders,
        previous,
      });
      if (!built.whitelisted) {
        if (built.bulkSkippedReason && built.bulkSkippedReason !== 'non_whitelisted') stats.skippedBulk += 1;
        else stats.skippedNonWhitelist += 1;
      }
      // Skip rewriting docs whose content is unchanged (saves Firestore writes
      // on incremental re-fetches). Backfill passes preserveExisting=false so
      // every listed message is written once.
      if (previous && !mailDocContentChanged(previous, built.doc)) continue;
      docs.push(built.doc);
    }
    return docs;
  };

  const gmailQuery = buildGmailDigestQuery({
    whitelist: params.whitelist,
    courses: params.courses,
    daysWindow: params.daysWindow,
    includeBankAlerts: params.includeBankAlerts,
    bankSenders: params.bankSenders,
    includeUpdates: params.includeUpdates ?? true,
    includePromotions: params.includePromotions ?? false,
    includeSocial: params.includeSocial ?? false,
    includeSent: params.includeSent ?? false,
  });

  // Resume an in-progress backfill list first.
  if (prev?.pageToken && prev.phase === 'list') {
    const mode = 'backfill';
    let pageToken: string | undefined = prev.pageToken;
    let pages = 0;
    while (pageToken && pages < SYNC_MAX_PAGES_PER_RUN && budgetLeft > 0 && !isCancelled()) {
      const page = await fetchGmailMessageListPage(params.accessToken, {
        query: gmailQuery,
        pageToken,
        maxResults: 100,
        fetchFn,
      });
      pages += 1;
      gmailEstimate = page.resultSizeEstimate ?? gmailEstimate;
      stats.added += page.messageIds.length;
      progress('backfill-list');
      // Process ids in metadata batches so partial pages still make progress.
      for (let i = 0; i < page.messageIds.length && budgetLeft > 0 && !isCancelled(); i += META_CONCURRENCY * 2) {
        const sub = page.messageIds.slice(i, i + META_CONCURRENCY * 2);
        const docs = await buildDocsForIds(sub, false);
        const fit = sliceForBudget(docs, stats.written, SYNC_SOFT_CAP_DOCS);
        await writeChunk(fit.kept);
        if (fit.capped) {
          capped = true;
          // Resume granularity is the page token: persisting the INCOMING token
          // re-fetches this page next run. Docs are idempotent upserts, so
          // re-processing already-written ids is safe.
          cursors[key] = finishCursor({
            pageToken: pageToken ?? null,
            phase: 'list',
            backfillComplete: false,
          });
          return { cursor: cursors[key], result: { mode, ...stats, capped }, capped };
        }
      }
      if (isCancelled()) {
        cursors[key] = finishCursor({
          pageToken: pageToken ?? null,
          phase: 'list',
          backfillComplete: false,
        });
        return { cursor: cursors[key], result: { mode, ...stats, capped: false, cancelled: true }, capped: false, cancelled: true };
      }
      stats.added += page.messageIds.length;
      pageToken = page.nextPageToken;
      if (!pageToken) {
        cursors[key] = finishCursor({
          historyId: anchorHistoryId,
          pageToken: null,
          phase: undefined,
          backfillComplete: true,
        });
        return { cursor: cursors[key], result: { mode, ...stats, capped: false }, capped: false };
      }
      cursors[key] = finishCursor({
        pageToken,
        phase: 'list',
        backfillComplete: false,
      });
    }
    if (pageToken) {
      cursors[key] = finishCursor({
        pageToken,
        phase: 'list',
        backfillComplete: false,
      });
      return { cursor: cursors[key], result: { mode: 'backfill', ...stats, capped: !isCancelled(), cancelled: isCancelled() || undefined }, capped: !isCancelled() };
    }
  }

  const wantsIncremental = Boolean(prev?.historyId && prev.backfillComplete && !prev.pageToken);

  if (wantsIncremental && prev?.historyId) {
    // Incremental: walk history.list pages.
    let pageToken: string | undefined = prev.phase === 'history' ? prev.pageToken ?? undefined : undefined;
    let startHistoryId = prev.historyId;
    let latestHistoryId = prev.historyId;
    let pages = 0;
    let expired = false;
    const pendingAdds: string[] = [];
    const pendingDeletes: string[] = [];

    try {
      while (pages < SYNC_MAX_PAGES_PER_RUN) {
        const page = await fetchGmailHistoryPage(params.accessToken, {
          startHistoryId,
          pageToken,
          maxResults: 100,
          fetchFn,
        });
        pages += 1;
        pendingAdds.push(...page.addedMessageIds);
        pendingDeletes.push(...page.deletedMessageIds);
        if (page.historyId) latestHistoryId = page.historyId;
        pageToken = page.nextPageToken;
        if (!pageToken) break;
      }
    } catch (err) {
      if (err instanceof WorkspaceApiError && isHistoryExpiredError(err.status, err.message)) {
        expired = true;
      } else {
        throw err;
      }
    }

    if (!expired) {
      // Apply deletions first.
      const uniqDeletes = [...new Set(pendingDeletes)];
      for (let i = 0; i < uniqDeletes.length; i += META_CONCURRENCY) {
        const chunk = uniqDeletes.slice(i, i + META_CONCURRENCY);
        await store.markMailRemoved(params.ownerId, chunk, nowIso);
        fsUsage.writes += chunk.length;
      }
      stats.deleted += uniqDeletes.length;

      const uniqAdds = [...new Set(pendingAdds)].filter((id) => !uniqDeletes.includes(id));
      stats.added += uniqAdds.length;
      for (let i = 0; i < uniqAdds.length && budgetLeft > 0; i += META_CONCURRENCY * 2) {
        const sub = uniqAdds.slice(i, i + META_CONCURRENCY * 2);
        const docs = await buildDocsForIds(sub, true);
        const fit = sliceForBudget(docs, stats.written, SYNC_SOFT_CAP_DOCS);
        await writeChunk(fit.kept);
        if (fit.capped) {
          capped = true;
          break;
        }
      }
      if (capped) {
        cursors[key] = finishCursor({
          historyId: startHistoryId,
          pageToken: pageToken ?? null,
          phase: pageToken ? 'history' : undefined,
          backfillComplete: true,
        });
        return { cursor: cursors[key], result: { mode: 'incremental', ...stats, capped }, capped };
      }
      if (isCancelled()) {
        cursors[key] = finishCursor({
          historyId: latestHistoryId,
          pageToken: null,
          phase: undefined,
          backfillComplete: true,
        });
        return { cursor: cursors[key], result: { mode: 'incremental', ...stats, capped: false, cancelled: true }, capped: false, cancelled: true };
      }
      cursors[key] = finishCursor({
        historyId: latestHistoryId,
        pageToken: null,
        phase: undefined,
        backfillComplete: true,
      });
      return { cursor: cursors[key], result: { mode: 'incremental', ...stats, capped: false }, capped: false };
    }
    // Expired → apply pending deletes before backfill so deletions aren't lost.
    if (expired && pendingDeletes.length > 0) {
      const uniqDeletes = [...new Set(pendingDeletes)];
      for (let i = 0; i < uniqDeletes.length; i += META_CONCURRENCY) {
        const chunk = uniqDeletes.slice(i, i + META_CONCURRENCY);
        await store.markMailRemoved(params.ownerId, chunk, nowIso);
        fsUsage.writes += chunk.length;
      }
      stats.deleted += uniqDeletes.length;
    }
    // Fall through to backfill below.
  }

  // Backfill (fresh or expired history): resumable messages.list walk.
  let pageToken: string | undefined;
  let pages = 0;
  let done = false;
  try {
    while (!done && pages < SYNC_MAX_PAGES_PER_RUN && budgetLeft > 0 && !isCancelled()) {
      const page = await fetchGmailMessageListPage(params.accessToken, {
        query: gmailQuery,
        pageToken,
        maxResults: 100,
        fetchFn,
      });
      pages += 1;
      gmailEstimate = page.resultSizeEstimate ?? gmailEstimate;
      stats.added += page.messageIds.length;
      progress('backfill-list');
      for (let i = 0; i < page.messageIds.length && budgetLeft > 0 && !isCancelled(); i += META_CONCURRENCY * 2) {
        const sub = page.messageIds.slice(i, i + META_CONCURRENCY * 2);
        const docs = await buildDocsForIds(sub, false);
        const fit = sliceForBudget(docs, stats.written, SYNC_SOFT_CAP_DOCS);
        await writeChunk(fit.kept);
        if (fit.capped) {
          capped = true;
          break;
        }
      }
      if (capped) {
        // Persist the INCOMING page token so this page is re-fetched next run
        // (upserts are idempotent). null → restart from page 1.
        cursors[key] = finishCursor({
          pageToken: pageToken ?? null,
          phase: 'list',
          backfillComplete: false,
        });
        return { cursor: cursors[key], result: { mode: 'backfill', ...stats, capped }, capped };
      }
      if (isCancelled()) {
        cursors[key] = finishCursor({
          pageToken: pageToken ?? null,
          phase: 'list',
          backfillComplete: false,
        });
        return { cursor: cursors[key], result: { mode: 'backfill', ...stats, capped: false, cancelled: true }, capped: false, cancelled: true };
      }
      pageToken = page.nextPageToken;
      if (!pageToken) {
        done = true;
      } else {
        // Persist progress after every fully-processed page so an auth error,
        // crash or cancel mid-backfill resumes at the next page instead of
        // restarting the whole window.
        cursors[key] = finishCursor({
          pageToken,
          phase: 'list',
          backfillComplete: false,
        });
      }
    }
    if (!done) {
      // Page budget exhausted or cancelled mid-list — resume next run.
      const wasCancelled = isCancelled();
      cursors[key] = finishCursor({
        pageToken: pageToken ?? null,
        phase: 'list',
        backfillComplete: false,
      });
      return {
        cursor: cursors[key],
        result: { mode: 'backfill', ...stats, capped: !wasCancelled, cancelled: wasCancelled || undefined },
        capped: !wasCancelled,
        cancelled: wasCancelled || undefined,
      };
    }
  } catch (err) {
    // Persist failure against the LATEST cursor so in-run pageToken progress
    // is kept — the next run resumes instead of restarting the backfill.
    cursors[key] = recordSyncFailure(cursors[key] ?? prev, {
      error: sanitizeSyncError(err),
      nowIso,
    });
    return { cursor: cursors[key], result: { mode: 'backfill', ...stats, capped, error: cursors[key].lastError }, capped };
  }

  cursors[key] = finishCursor({
    historyId: anchorHistoryId,
    pageToken: null,
    phase: undefined,
    backfillComplete: true,
  });
  return { cursor: cursors[key], result: { mode: 'backfill', ...stats, capped: false }, capped: false };
}

function toPostDoc(raw: ClassroomPostRaw, ownerId: string, nowIso: string, firstSeen: string): ClassroomPostDoc {
  return {
    ownerId,
    id: raw.id,
    courseId: raw.courseId,
    courseName: raw.courseName,
    kind: raw.kind,
    text: raw.text,
    title: raw.title,
    dueDate: raw.dueDate,
    maxPoints: raw.maxPoints,
    creationTime: raw.creationTime,
    updateTime: raw.updateTime,
    alternateLink: raw.alternateLink,
    topicId: raw.topicId,
    materials: raw.materials,
    submissionState: raw.submissionState,
    firstSeenAtUtc: firstSeen,
    updatedAtUtc: nowIso,
    schemaVersion: SCHEMA_VERSION,
  };
}

async function runClassroomSync(
  params: FullSyncParams,
  store: FullSyncStore,
  cursors: Record<string, SyncCursor>,
  docBudgetLeft: number,
  fsUsage: { reads: number; writes: number }
): Promise<{ cursor?: SyncCursor; result?: FullSyncResult['classroom']; capped: boolean; cancelled?: boolean }> {
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const fetchFn = params.fetchFn ?? fetch;
  const key = cursorKey('classroom');
  const prev = cursors[key];
  const plan = planSyncRun(prev, { nowMs: params.nowMs, minIntervalMs: params.minIntervalMs });
  if (plan.mode === 'skip') {
    return { result: { mode: 'skip', fetched: 0, written: 0, coursesSynced: 0, coursesFailed: 0, capped: false }, capped: false };
  }
  if (params.isCancelled?.()) {
    return { result: { mode: plan.mode === 'incremental' ? 'incremental' : 'backfill', fetched: 0, written: 0, coursesSynced: 0, coursesFailed: 0, capped: false, cancelled: true }, capped: false, cancelled: true };
  }

  // Per-course watermarks drive actual filtering inside fetchClassroomPosts.
  const watermarks = prev?.watermarks ?? {};

  const res = await fetchClassroomPosts(params.accessToken, {
    selectedCourseIds: params.classroom?.selectedCourseIds,
    hiddenCourseIds: params.classroom?.hiddenCourseIds,
    sinceIsoByCourse: watermarks,
    maxPagesPerEndpoint: 5,
    maxCourses: 40,
    fetchFn,
    nowMs: params.nowMs,
  });

  if (params.isCancelled?.()) {
    // Watermarks only advance on a completed pass; cancelling before writes
    // leaves the cursor untouched so the next run re-fetches idempotently.
    return { result: { mode: plan.mode === 'incremental' ? 'incremental' : 'backfill', fetched: res.posts.length, written: 0, coursesSynced: res.coursesSynced, coursesFailed: res.coursesFailed, capped: false, cancelled: true }, capped: false, cancelled: true };
  }

  const docs = res.posts.map((p) => toPostDoc(p, params.ownerId, nowIso, nowIso));
  const fit = sliceForBudget(docs, 0, docBudgetLeft);
  const written = await store.writePosts(params.ownerId, fit.kept);
  fsUsage.writes += written;

  const mergedWatermarks = { ...watermarks, ...res.courseWatermarks };
  const newWatermark = maxWatermark(
    Object.values(mergedWatermarks).map((w) => ({ updateTime: w }))
  );
  const capped = fit.capped || written < fit.kept.length;
  const next: SyncCursor = recordSyncSuccess(prev, nowIso, {
    watermarkIso: newWatermark,
    watermarks: mergedWatermarks,
    pageToken: capped ? 'cap' : null,
    phase: capped ? 'posts' : undefined,
    backfillComplete: !capped,
  });
  next.lastRunStats = {
    atUtc: nowIso,
    fetched: res.posts.length,
    written,
    coursesSynced: res.coursesSynced,
    coursesFailed: res.coursesFailed,
    ...(res.perCourseFetched ? { perCourseFetched: res.perCourseFetched } : {}),
    ...(res.excludedCourses?.length ? { excludedCourses: res.excludedCourses } : {}),
    ...(res.coursesSeen?.length ? { coursesSeen: res.coursesSeen } : {}),
  } satisfies SyncRunStats;
  cursors[key] = next;
  return {
    cursor: cursors[key],
    result: {
      mode: plan.mode === 'incremental' ? 'incremental' : 'backfill',
      fetched: res.posts.length,
      written,
      coursesSynced: res.coursesSynced,
      coursesFailed: res.coursesFailed,
      capped,
    },
    capped,
  };
}

/** Strip anything token-like before an error message is persisted to Firestore. */
function sanitizeSyncError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 300);
}

export async function runFullSync(params: FullSyncParams): Promise<FullSyncResult> {
  const started = params.nowMs ?? Date.now();
  const store: FullSyncStore = { ...defaultFullSyncStore, ...(params.store ?? {}) };
  const state = await store.readState(params.ownerId);
  const cursors: Record<string, SyncCursor> = { ...(state?.cursors ?? {}) };

  const result: FullSyncResult = { ok: true, cursors, durationMs: 0 };
  const cap = params.maxDocsPerRun ?? SYNC_SOFT_CAP_DOCS;
  let budgetLeft = cap;
  // Estimated Firestore usage this run: 1 read for the state doc up front,
  // +1 write for the state doc at the end; legs add their own doc ops.
  const fsUsage = { reads: 1, writes: 0 };

  if (params.gmail?.enabled !== false) {
    try {
      const g = await runGmailSync(params, store, cursors, budgetLeft, fsUsage);
      if (g.result) result.gmail = g.result;
      if (g.cancelled) result.cancelled = true;
      if (g.cursor) cursors[cursorKey('gmail')] = g.cursor;
      if (g.capped) budgetLeft = Math.max(0, budgetLeft - (g.result?.written ?? 0));
    } catch (err) {
      // Auth and other failures are recorded on the cursor and syncState is
      // still written below — an aborted run must never lose partial progress
      // or leave the Coverage Report blank.
      const nowIso = new Date(started).toISOString();
      cursors[cursorKey('gmail')] = recordSyncFailure(cursors[cursorKey('gmail')], {
        error: sanitizeSyncError(err),
        nowIso,
      });
      result.gmail = { mode: 'error', added: 0, deleted: 0, written: 0, skippedBulk: 0, skippedNonWhitelist: 0, skippedOtp: 0, capped: false, error: cursors[cursorKey('gmail')].lastError };
    }
  }

  if (params.classroom?.enabled !== false && budgetLeft > 0 && !result.cancelled) {
    try {
      const c = await runClassroomSync(params, store, cursors, budgetLeft, fsUsage);
      if (c.result) result.classroom = c.result;
      if (c.cancelled) result.cancelled = true;
      if (c.cursor) cursors[cursorKey('classroom')] = c.cursor;
    } catch (err) {
      const nowIso = new Date(started).toISOString();
      cursors[cursorKey('classroom')] = recordSyncFailure(cursors[cursorKey('classroom')], {
        error: sanitizeSyncError(err),
        nowIso,
      });
      result.classroom = { mode: 'error', fetched: 0, written: 0, coursesSynced: 0, coursesFailed: 0, capped: false, error: cursors[cursorKey('classroom')].lastError };
    }
  }

  fsUsage.writes += 1; // writeState
  const usageDate = new Date(started).toLocaleDateString('en-CA', {
    timeZone: params.timeZone ?? 'Asia/Kolkata',
  });
  const usage = mergeUsageEstimate(state?.usage, fsUsage, usageDate);
  // syncState must be written even when a leg failed — it carries the cursors,
  // lastError and run stats the Coverage Report renders. Best-effort: a
  // failed state write must not lose the in-memory result.
  try {
    await store.writeState(params.ownerId, cursors, usage);
  } catch {
    // Cursor progress is lost for this run but doc writes already landed.
  }
  result.cursors = cursors;
  result.durationMs = (params.nowMs ?? Date.now()) - started;
  result.ok = !result.gmail?.error && !result.classroom?.error;
  return result;
}
