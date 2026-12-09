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
import { SCHEMA_VERSION } from '../types/cadence';
import type {
  ClassroomPostDoc,
  Course,
  MailMessageDoc,
  SyncCursor,
  SyncStateDoc,
} from '../types/cadence';

/**
 * Phase B orchestrator: bounded, resumable, incremental Google → Firestore sync.
 * Google calls are metadata-first; Firestore writes are batched and soft-capped.
 * All persistence is injectable so the whole flow is unit-testable with a mocked
 * fetchFn and in-memory store.
 */

export interface FullSyncStore {
  readState(uid: string): Promise<SyncStateDoc | null>;
  writeState(uid: string, cursors: Record<string, SyncCursor>): Promise<void>;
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
  fetchFn?: typeof fetch;
  nowMs?: number;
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
    capped: boolean;
    error?: string;
  };
  classroom?: {
    mode: string;
    fetched: number;
    written: number;
    coursesSynced: number;
    coursesFailed: number;
    capped: boolean;
    error?: string;
  };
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

async function fetchMetasBatched(
  accessToken: string,
  ids: string[],
  fetchFn: typeof fetch
): Promise<Array<Awaited<ReturnType<typeof fetchGmailMessageMetadata>> | null>> {
  const out: Array<Awaited<ReturnType<typeof fetchGmailMessageMetadata>> | null> = [];
  for (let i = 0; i < ids.length; i += META_CONCURRENCY) {
    const batch = ids.slice(i, i + META_CONCURRENCY);
    const settled = await Promise.allSettled(
      batch.map((id) => fetchGmailMessageMetadata(accessToken, id, { fetchFn }))
    );
    for (const s of settled) {
      out.push(s.status === 'fulfilled' ? s.value : null);
    }
  }
  return out;
}

async function runGmailSync(
  params: FullSyncParams,
  store: FullSyncStore,
  cursors: Record<string, SyncCursor>,
  docBudget: number
): Promise<{ cursor?: SyncCursor; result?: FullSyncResult['gmail']; capped: boolean }> {
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const fetchFn = params.fetchFn ?? fetch;
  const key = cursorKey('gmail');
  const prev = cursors[key];
  const plan = planSyncRun(prev, { nowMs: params.nowMs, minIntervalMs: params.minIntervalMs });
  if (plan.mode === 'skip') {
    return { result: { mode: 'skip', added: 0, deleted: 0, written: 0, skippedBulk: 0, skippedNonWhitelist: 0, capped: false }, capped: false };
  }

  const stats = { added: 0, deleted: 0, written: 0, skippedBulk: 0, skippedNonWhitelist: 0 };
  let budgetLeft = docBudget;
  let capped = false;

  const profile = await fetchGmailProfile(params.accessToken, { fetchFn });
  const anchorHistoryId = profile.historyId;

  const writeChunk = async (docs: MailMessageDoc[]): Promise<void> => {
    if (docs.length === 0) return;
    const n = await store.writeMail(params.ownerId, docs);
    stats.written += n;
    budgetLeft -= n;
  };

  const buildDocsForIds = async (
    ids: string[],
    preserveExisting: boolean
  ): Promise<MailMessageDoc[]> => {
    const metas = await fetchMetasBatched(params.accessToken, ids, fetchFn);
    const docs: MailMessageDoc[] = [];
    for (let j = 0; j < metas.length; j++) {
      const meta = metas[j];
      if (!meta) continue;
      let previous: MailMessageDoc | null = null;
      if (preserveExisting) {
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
    while (pageToken && pages < SYNC_MAX_PAGES_PER_RUN && budgetLeft > 0) {
      const page = await fetchGmailMessageListPage(params.accessToken, {
        query: gmailQuery,
        pageToken,
        maxResults: 100,
        fetchFn,
      });
      pages += 1;
      stats.added += page.messageIds.length;
      // Process ids in metadata batches so partial pages still make progress.
      for (let i = 0; i < page.messageIds.length && budgetLeft > 0; i += META_CONCURRENCY * 2) {
        const sub = page.messageIds.slice(i, i + META_CONCURRENCY * 2);
        const docs = await buildDocsForIds(sub, false);
        const fit = sliceForBudget(docs, stats.written, SYNC_SOFT_CAP_DOCS);
        await writeChunk(fit.kept);
        if (fit.capped) {
          capped = true;
          // Resume granularity is the page token: persisting the INCOMING token
          // re-fetches this page next run. Docs are idempotent upserts, so
          // re-processing already-written ids is safe.
          cursors[key] = recordSyncSuccess(prev, nowIso, {
            pageToken: pageToken ?? null,
            phase: 'list',
            backfillComplete: false,
          });
          return { cursor: cursors[key], result: { mode, ...stats, capped }, capped };
        }
      }
      stats.added += page.messageIds.length;
      pageToken = page.nextPageToken;
      if (!pageToken) {
        cursors[key] = recordSyncSuccess(prev, nowIso, {
          historyId: anchorHistoryId,
          pageToken: null,
          phase: undefined,
          backfillComplete: true,
        });
        return { cursor: cursors[key], result: { mode, ...stats, capped: false }, capped: false };
      }
      cursors[key] = recordSyncSuccess(prev, nowIso, {
        pageToken,
        phase: 'list',
        backfillComplete: false,
      });
    }
    if (pageToken) {
      cursors[key] = recordSyncSuccess(prev, nowIso, {
        pageToken,
        phase: 'list',
        backfillComplete: false,
      });
      return { cursor: cursors[key], result: { mode: 'backfill', ...stats, capped: true }, capped: true };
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
        await store.markMailRemoved(params.ownerId, uniqDeletes.slice(i, i + META_CONCURRENCY), nowIso);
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
        cursors[key] = recordSyncSuccess(prev, nowIso, {
          historyId: startHistoryId,
          pageToken: pageToken ?? null,
          phase: pageToken ? 'history' : undefined,
          backfillComplete: true,
        });
        return { cursor: cursors[key], result: { mode: 'incremental', ...stats, capped }, capped };
      }
      cursors[key] = recordSyncSuccess(prev, nowIso, {
        historyId: latestHistoryId,
        pageToken: null,
        phase: undefined,
        backfillComplete: true,
      });
      return { cursor: cursors[key], result: { mode: 'incremental', ...stats, capped: false }, capped: false };
    }
    // Expired → fall through to backfill below.
  }

  // Backfill (fresh or expired history): resumable messages.list walk.
  let pageToken: string | undefined;
  let pages = 0;
  let done = false;
  try {
    while (!done && pages < SYNC_MAX_PAGES_PER_RUN && budgetLeft > 0) {
      const page = await fetchGmailMessageListPage(params.accessToken, {
        query: gmailQuery,
        pageToken,
        maxResults: 100,
        fetchFn,
      });
      pages += 1;
      stats.added += page.messageIds.length;
      for (let i = 0; i < page.messageIds.length && budgetLeft > 0; i += META_CONCURRENCY * 2) {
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
        cursors[key] = recordSyncSuccess(prev, nowIso, {
          pageToken: pageToken ?? null,
          phase: 'list',
          backfillComplete: false,
        });
        return { cursor: cursors[key], result: { mode: 'backfill', ...stats, capped }, capped };
      }
      pageToken = page.nextPageToken;
      if (!pageToken) done = true;
    }
    if (!done) {
      // Page budget exhausted mid-list — resume next run.
      cursors[key] = recordSyncSuccess(prev, nowIso, {
        pageToken: pageToken ?? null,
        phase: 'list',
        backfillComplete: false,
      });
      return { cursor: cursors[key], result: { mode: 'backfill', ...stats, capped: true }, capped };
    }
  } catch (err) {
    cursors[key] = recordSyncFailure(prev, { error: err instanceof Error ? err.message : String(err), nowIso });
    return { cursor: cursors[key], result: { mode: 'backfill', ...stats, capped, error: cursors[key].lastError }, capped };
  }

  cursors[key] = recordSyncSuccess(prev, nowIso, {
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
  docBudgetLeft: number
): Promise<{ cursor?: SyncCursor; result?: FullSyncResult['classroom']; capped: boolean }> {
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const fetchFn = params.fetchFn ?? fetch;
  const key = cursorKey('classroom');
  const prev = cursors[key];
  const plan = planSyncRun(prev, { nowMs: params.nowMs, minIntervalMs: params.minIntervalMs });
  if (plan.mode === 'skip') {
    return { result: { mode: 'skip', fetched: 0, written: 0, coursesSynced: 0, coursesFailed: 0, capped: false }, capped: false };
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

  const docs = res.posts.map((p) => toPostDoc(p, params.ownerId, nowIso, nowIso));
  const fit = sliceForBudget(docs, 0, docBudgetLeft);
  const written = await store.writePosts(params.ownerId, fit.kept);

  const mergedWatermarks = { ...watermarks, ...res.courseWatermarks };
  const newWatermark = maxWatermark(
    Object.values(mergedWatermarks).map((w) => ({ updateTime: w }))
  );
  const capped = fit.capped || written < fit.kept.length;
  cursors[key] = recordSyncSuccess(prev, nowIso, {
    watermarkIso: newWatermark,
    watermarks: mergedWatermarks,
    pageToken: capped ? 'cap' : null,
    phase: capped ? 'posts' : undefined,
    backfillComplete: !capped,
  });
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

export async function runFullSync(params: FullSyncParams): Promise<FullSyncResult> {
  const started = params.nowMs ?? Date.now();
  const store: FullSyncStore = { ...defaultFullSyncStore, ...(params.store ?? {}) };
  const state = await store.readState(params.ownerId);
  const cursors: Record<string, SyncCursor> = { ...(state?.cursors ?? {}) };

  const result: FullSyncResult = { ok: true, cursors, durationMs: 0 };
  const cap = params.maxDocsPerRun ?? SYNC_SOFT_CAP_DOCS;
  let budgetLeft = cap;

  if (params.gmail?.enabled !== false) {
    try {
      const g = await runGmailSync(params, store, cursors, budgetLeft);
      if (g.result) result.gmail = g.result;
      if (g.cursor) cursors[cursorKey('gmail')] = g.cursor;
      if (g.capped) budgetLeft = Math.max(0, budgetLeft - (g.result?.written ?? 0));
    } catch (err) {
      if (err instanceof WorkspaceAuthError) throw err;
      const nowIso = new Date(started).toISOString();
      cursors[cursorKey('gmail')] = recordSyncFailure(cursors[cursorKey('gmail')], {
        error: err instanceof Error ? err.message : String(err),
        nowIso,
      });
      result.gmail = { mode: 'error', added: 0, deleted: 0, written: 0, skippedBulk: 0, skippedNonWhitelist: 0, capped: false, error: cursors[cursorKey('gmail')].lastError };
    }
  }

  if (params.classroom?.enabled !== false && budgetLeft > 0) {
    try {
      const c = await runClassroomSync(params, store, cursors, budgetLeft);
      if (c.result) result.classroom = c.result;
      if (c.cursor) cursors[cursorKey('classroom')] = c.cursor;
    } catch (err) {
      if (err instanceof WorkspaceAuthError) throw err;
      const nowIso = new Date(started).toISOString();
      cursors[cursorKey('classroom')] = recordSyncFailure(cursors[cursorKey('classroom')], {
        error: err instanceof Error ? err.message : String(err),
        nowIso,
      });
      result.classroom = { mode: 'error', fetched: 0, written: 0, coursesSynced: 0, coursesFailed: 0, capped: false, error: cursors[cursorKey('classroom')].lastError };
    }
  }

  await store.writeState(params.ownerId, cursors);
  result.cursors = cursors;
  result.durationMs = (params.nowMs ?? Date.now()) - started;
  result.ok = !result.gmail?.error && !result.classroom?.error;
  return result;
}
