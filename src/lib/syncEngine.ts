import type { SyncCursor, SyncRunMode, SyncSourceKind } from '../types/cadence';

/**
 * Phase B sync engine core — pure functions, no I/O.
 *
 * The engine owns cursor state (historyId / watermark / resumable pageToken),
 * backoff, run-mode decisions, soft-cap slicing, and dedupe. Google API calls
 * and Firestore writes live in the adapters (googleWorkspace.ts, store.tsx);
 * everything here is unit-testable with fixtures.
 */

export const SYNC_BACKOFF_BASE_MS = 30_000;
export const SYNC_BACKOFF_MAX_MS = 30 * 60 * 1000;
export const SYNC_MIN_INTERVAL_MS = 60_000;
/** Max docs written per sync run before the cursor is persisted and the run ends. */
export const SYNC_SOFT_CAP_DOCS = 400;
/** Max consecutive pages fetched per source per run. */
export const SYNC_MAX_PAGES_PER_RUN = 10;

export function emptyCursor(): SyncCursor {
  return { failCount: 0 };
}

export function nextBackoffMs(failCount: number): number {
  const n = Math.max(0, Math.min(failCount, 16));
  return Math.min(SYNC_BACKOFF_BASE_MS * 2 ** n, SYNC_BACKOFF_MAX_MS);
}

/** A cursor is due when backoff has elapsed and the min interval since last completion passed. */
export function isSyncDue(
  cursor: SyncCursor | undefined,
  nowMs: number,
  minIntervalMs = SYNC_MIN_INTERVAL_MS
): boolean {
  if (!cursor) return true;
  if (cursor.backoffUntilUtc) {
    const until = Date.parse(cursor.backoffUntilUtc);
    if (Number.isFinite(until) && until > nowMs) return false;
  }
  if (cursor.lastSyncCompletedAtUtc && minIntervalMs > 0) {
    const done = Date.parse(cursor.lastSyncCompletedAtUtc);
    if (Number.isFinite(done) && nowMs - done < minIntervalMs) return false;
  }
  return true;
}

export interface SyncFailure {
  error: string;
  nowIso: string;
}

export function recordSyncFailure(cursor: SyncCursor | undefined, failure: SyncFailure): SyncCursor {
  const prev = cursor ?? emptyCursor();
  const failCount = prev.failCount + 1;
  return {
    ...prev,
    failCount,
    backoffUntilUtc: new Date(Date.parse(failure.nowIso) + nextBackoffMs(failCount)).toISOString(),
    lastError: failure.error.slice(0, 300),
  };
}

export function recordSyncSuccess(
  cursor: SyncCursor | undefined,
  nowIso: string,
  patch?: Partial<SyncCursor>
): SyncCursor {
  const prev = cursor ?? emptyCursor();
  return {
    ...prev,
    ...patch,
    failCount: 0,
    backoffUntilUtc: undefined,
    lastError: undefined,
    lastSyncCompletedAtUtc: nowIso,
  };
}

/**
 * Decide how a source should sync this run.
 * - 'resume': a pageToken is persisted — continue pagination.
 * - 'incremental': cursor has a watermark/historyId and backfill completed.
 * - 'backfill': no usable cursor — full pass.
 * - 'skip': backing off.
 */
export function planSyncRun(
  cursor: SyncCursor | undefined,
  opts: { historyExpired?: boolean; nowMs?: number; minIntervalMs?: number } = {}
): { mode: SyncRunMode; reason?: string } | { mode: 'skip'; reason: string } {
  const nowMs = opts.nowMs ?? Date.now();
  // When the caller supplies an explicit minIntervalMs (auto-sync gate), due
  // checks run BEFORE resume so backfill resumes are throttled too. Otherwise
  // (manual / default) a persisted pageToken always resumes immediately.
  const gated = opts.minIntervalMs !== undefined;
  if (!gated && cursor?.pageToken) return { mode: 'resume', reason: 'resumable page cursor' };
  if (!isSyncDue(cursor, nowMs, opts.minIntervalMs ?? SYNC_MIN_INTERVAL_MS)) {
    return { mode: 'skip', reason: 'backoff or min-interval' };
  }
  if (gated && cursor?.pageToken) return { mode: 'resume', reason: 'resumable page cursor' };
  if (opts.historyExpired) return { mode: 'backfill', reason: 'history id expired' };
  const hasWatermark = Boolean(cursor?.historyId || cursor?.watermarkIso);
  if (cursor?.backfillComplete && hasWatermark) return { mode: 'incremental' };
  return { mode: 'backfill', reason: cursor ? 'backfill incomplete' : 'no cursor' };
}

/**
 * Gmail history.list returns 404 when the stored historyId is too old.
 * Callers must only invoke this for history.list responses — any 404 there
 * means the watermark expired and a backfill is required.
 */
export function isHistoryExpiredError(status: number, _bodyText: string): boolean {
  return status === 404;
}

export interface SoftCapSlice<T> {
  kept: T[];
  /** Items beyond the cap — caller must persist cursor and re-run later. */
  deferred: T[];
  capped: boolean;
}

/** Slice a fetched page list to the per-run doc cap. */
export function applySoftCap<T>(items: T[], cap = SYNC_SOFT_CAP_DOCS): SoftCapSlice<T> {
  if (items.length <= cap) return { kept: items, deferred: [], capped: false };
  return { kept: items.slice(0, cap), deferred: items.slice(cap), capped: true };
}

/**
 * Track docs written so far in a run; returns how many of `incoming` fit
 * under `cap`, and whether more remain for a follow-up run.
 */
export function sliceForBudget<T>(incoming: T[], writtenSoFar: number, cap = SYNC_SOFT_CAP_DOCS): SoftCapSlice<T> {
  const remaining = Math.max(0, cap - writtenSoFar);
  return applySoftCap(incoming, remaining);
}

/** Dedupe by id, keeping the item with the newest `updatedAt`/`updateTime`/`receivedAtUtc`. */
export function dedupeById<T extends { id: string }>(
  items: T[],
  getStamp: (item: T) => string | undefined
): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    const prev = byId.get(item.id);
    if (!prev || String(getStamp(item) ?? '') >= String(getStamp(prev) ?? '')) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()];
}

/** Max watermark across items — ISO strings compare lexicographically. */
export function maxWatermark(items: Array<{ updateTime?: string; updatedAtUtc?: string; receivedAtUtc?: string }>): string | undefined {
  let best: string | undefined;
  for (const it of items) {
    const stamp = it.updateTime ?? it.updatedAtUtc ?? it.receivedAtUtc;
    if (stamp && (!best || stamp > best)) best = stamp;
  }
  return best;
}

export function cursorKey(kind: SyncSourceKind, courseId?: string): string {
  return kind === 'classroom' && courseId ? `classroom:${courseId}` : kind;
}
