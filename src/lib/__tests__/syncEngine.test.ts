import { describe, expect, it } from 'vitest';
import {
  SYNC_BACKOFF_BASE_MS,
  SYNC_BACKOFF_MAX_MS,
  SYNC_SOFT_CAP_DOCS,
  applySoftCap,
  cursorKey,
  dedupeById,
  emptyCursor,
  isHistoryExpiredError,
  isSyncDue,
  maxWatermark,
  nextBackoffMs,
  planSyncRun,
  recordSyncFailure,
  recordSyncSuccess,
  sliceForBudget,
} from '../syncEngine';
import type { SyncCursor } from '../../types/cadence';

const NOW = Date.parse('2026-02-01T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

describe('nextBackoffMs', () => {
  it('grows exponentially and caps', () => {
    expect(nextBackoffMs(0)).toBe(SYNC_BACKOFF_BASE_MS);
    expect(nextBackoffMs(1)).toBe(SYNC_BACKOFF_BASE_MS * 2);
    expect(nextBackoffMs(3)).toBe(SYNC_BACKOFF_BASE_MS * 8);
    expect(nextBackoffMs(100)).toBe(SYNC_BACKOFF_MAX_MS);
  });
});

describe('isSyncDue', () => {
  it('no cursor → due', () => {
    expect(isSyncDue(undefined, NOW)).toBe(true);
  });
  it('fresh cursor with no completions → due', () => {
    expect(isSyncDue(emptyCursor(), NOW)).toBe(true);
  });
  it('inside min interval → not due', () => {
    const c: SyncCursor = { failCount: 0, lastSyncCompletedAtUtc: iso(NOW - 10_000) };
    expect(isSyncDue(c, NOW)).toBe(false);
  });
  it('past min interval → due', () => {
    const c: SyncCursor = { failCount: 0, lastSyncCompletedAtUtc: iso(NOW - 120_000) };
    expect(isSyncDue(c, NOW)).toBe(true);
  });
  it('backoffUntil in future → not due; past → due', () => {
    const future: SyncCursor = { failCount: 1, backoffUntilUtc: iso(NOW + 5_000) };
    const past: SyncCursor = { failCount: 1, backoffUntilUtc: iso(NOW - 5_000) };
    expect(isSyncDue(future, NOW)).toBe(false);
    expect(isSyncDue(past, NOW)).toBe(true);
  });
});

describe('recordSyncFailure / recordSyncSuccess', () => {
  it('failure increments failCount and sets backoff', () => {
    const c = recordSyncFailure(emptyCursor(), { error: 'boom', nowIso: iso(NOW) });
    expect(c.failCount).toBe(1);
    expect(c.backoffUntilUtc).toBe(iso(NOW + nextBackoffMs(1)));
    expect(c.lastError).toBe('boom');
  });
  it('repeated failures escalate backoff', () => {
    const c1 = recordSyncFailure(emptyCursor(), { error: 'e', nowIso: iso(NOW) });
    const c2 = recordSyncFailure(c1, { error: 'e', nowIso: iso(NOW + 1000) });
    expect(c2.failCount).toBe(2);
    expect(Date.parse(c2.backoffUntilUtc!) - Date.parse(c2.lastSyncCompletedAtUtc ?? iso(NOW + 1000))).toBeGreaterThan(0);
  });
  it('success resets failure state and stamps completion', () => {
    const failed = recordSyncFailure(emptyCursor(), { error: 'e', nowIso: iso(NOW - 60_000) });
    const ok = recordSyncSuccess(failed, iso(NOW), { historyId: '123', watermarkIso: '2026-02-01T00:00:00Z', backfillComplete: true });
    expect(ok.failCount).toBe(0);
    expect(ok.backoffUntilUtc).toBeUndefined();
    expect(ok.lastError).toBeUndefined();
    expect(ok.lastSyncCompletedAtUtc).toBe(iso(NOW));
    expect(ok.historyId).toBe('123');
    expect(ok.backfillComplete).toBe(true);
  });
});

describe('planSyncRun', () => {
  const dueCursor = (over: Partial<SyncCursor>): SyncCursor => ({
    failCount: 0,
    lastSyncCompletedAtUtc: iso(NOW - 300_000),
    ...over,
  });

  it('no cursor → backfill', () => {
    expect(planSyncRun(undefined, { nowMs: NOW })).toEqual({ mode: 'backfill', reason: 'no cursor' });
  });
  it('pageToken present → resume even inside min interval', () => {
    const c: SyncCursor = { failCount: 0, pageToken: 'tok', lastSyncCompletedAtUtc: iso(NOW - 1000) };
    expect(planSyncRun(c, { nowMs: NOW })).toEqual({ mode: 'resume', reason: 'resumable page cursor' });
  });
  it('backfillComplete + watermark → incremental', () => {
    expect(planSyncRun(dueCursor({ backfillComplete: true, historyId: '99' }), { nowMs: NOW }).mode).toBe('incremental');
    expect(planSyncRun(dueCursor({ backfillComplete: true, watermarkIso: '2026-01-01T00:00:00Z' }), { nowMs: NOW }).mode).toBe('incremental');
  });
  it('watermark but backfill incomplete → backfill', () => {
    expect(planSyncRun(dueCursor({ historyId: '99' }), { nowMs: NOW }).mode).toBe('backfill');
  });
  it('backoff active → skip', () => {
    const c = recordSyncFailure(emptyCursor(), { error: 'x', nowIso: iso(NOW) });
    const plan = planSyncRun(c, { nowMs: NOW });
    expect(plan.mode).toBe('skip');
  });
  it('historyExpired forces backfill even with watermark', () => {
    const c = dueCursor({ backfillComplete: true, historyId: 'old' });
    const plan = planSyncRun(c, { nowMs: NOW, historyExpired: true });
    expect(plan.mode).toBe('backfill');
    expect(plan.reason).toBe('history id expired');
  });
});

describe('isHistoryExpiredError', () => {
  it('any 404 on history.list means expired watermark', () => {
    expect(isHistoryExpiredError(404, '{"error":{"message":"Requested entity was not found."}}')).toBe(true);
    expect(isHistoryExpiredError(404, '')).toBe(true);
  });
  it('ignores other statuses', () => {
    expect(isHistoryExpiredError(500, 'history not found')).toBe(false);
    expect(isHistoryExpiredError(403, 'forbidden')).toBe(false);
    expect(isHistoryExpiredError(400, 'bad request')).toBe(false);
  });
});

describe('applySoftCap / sliceForBudget', () => {
  const items = Array.from({ length: SYNC_SOFT_CAP_DOCS + 50 }, (_, i) => ({ id: `m${i}` }));
  it('under cap → keeps all', () => {
    const r = applySoftCap(items.slice(0, 10));
    expect(r.capped).toBe(false);
    expect(r.kept).toHaveLength(10);
  });
  it('over cap → splits and flags', () => {
    const r = applySoftCap(items);
    expect(r.capped).toBe(true);
    expect(r.kept).toHaveLength(SYNC_SOFT_CAP_DOCS);
    expect(r.deferred).toHaveLength(50);
  });
  it('sliceForBudget respects docs already written', () => {
    const incoming = items.slice(0, 100);
    const r = sliceForBudget(incoming, SYNC_SOFT_CAP_DOCS - 30);
    expect(r.kept).toHaveLength(30);
    expect(r.deferred).toHaveLength(70);
  });
});

describe('dedupeById / maxWatermark', () => {
  it('keeps newest stamp per id', () => {
    const out = dedupeById(
      [
        { id: 'a', t: '2026-01-01T00:00:00Z' },
        { id: 'a', t: '2026-01-02T00:00:00Z' },
        { id: 'b', t: '2026-01-01T00:00:00Z' },
      ],
      (x) => x.t
    );
    expect(out).toHaveLength(2);
    expect(out.find((x) => x.id === 'a')?.t).toBe('2026-01-02T00:00:00Z');
  });
  it('maxWatermark picks latest ISO across field names', () => {
    expect(
      maxWatermark([
        { updateTime: '2026-01-03T00:00:00Z' },
        { updatedAtUtc: '2026-01-05T00:00:00Z' },
        { receivedAtUtc: '2026-01-04T00:00:00Z' },
      ])
    ).toBe('2026-01-05T00:00:00Z');
    expect(maxWatermark([])).toBeUndefined();
  });
});

describe('cursorKey', () => {
  it('namespaces classroom cursors per course', () => {
    expect(cursorKey('gmail')).toBe('gmail');
    expect(cursorKey('classroom', 'c1')).toBe('classroom:c1');
    expect(cursorKey('calendar')).toBe('calendar');
  });
});
