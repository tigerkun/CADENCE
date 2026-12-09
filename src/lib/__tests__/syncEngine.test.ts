import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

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
    assert.equal(nextBackoffMs(0), SYNC_BACKOFF_BASE_MS);
    assert.equal(nextBackoffMs(1), SYNC_BACKOFF_BASE_MS * 2);
    assert.equal(nextBackoffMs(3), SYNC_BACKOFF_BASE_MS * 8);
    assert.equal(nextBackoffMs(100), SYNC_BACKOFF_MAX_MS);
  });
});

describe('isSyncDue', () => {
  it('no cursor → due', () => {
    assert.equal(isSyncDue(undefined, NOW), true);
  });
  it('fresh cursor with no completions → due', () => {
    assert.equal(isSyncDue(emptyCursor(), NOW), true);
  });
  it('inside min interval → not due', () => {
    const c: SyncCursor = { failCount: 0, lastSyncCompletedAtUtc: iso(NOW - 10_000) };
    assert.equal(isSyncDue(c, NOW), false);
  });
  it('past min interval → due', () => {
    const c: SyncCursor = { failCount: 0, lastSyncCompletedAtUtc: iso(NOW - 120_000) };
    assert.equal(isSyncDue(c, NOW), true);
  });
  it('backoffUntil in future → not due; past → due', () => {
    const future: SyncCursor = { failCount: 1, backoffUntilUtc: iso(NOW + 5_000) };
    const past: SyncCursor = { failCount: 1, backoffUntilUtc: iso(NOW - 5_000) };
    assert.equal(isSyncDue(future, NOW), false);
    assert.equal(isSyncDue(past, NOW), true);
  });
});

describe('recordSyncFailure / recordSyncSuccess', () => {
  it('failure increments failCount and sets backoff', () => {
    const c = recordSyncFailure(emptyCursor(), { error: 'boom', nowIso: iso(NOW) });
    assert.equal(c.failCount, 1);
    assert.equal(c.backoffUntilUtc, iso(NOW + nextBackoffMs(1)));
    assert.equal(c.lastError, 'boom');
  });
  it('repeated failures escalate backoff', () => {
    const c1 = recordSyncFailure(emptyCursor(), { error: 'e', nowIso: iso(NOW) });
    const c2 = recordSyncFailure(c1, { error: 'e', nowIso: iso(NOW + 1000) });
    assert.equal(c2.failCount, 2);
    assert.ok(Date.parse(c2.backoffUntilUtc!) > Date.parse(c1.backoffUntilUtc!));
  });
  it('success resets failure state and stamps completion', () => {
    const failed = recordSyncFailure(emptyCursor(), { error: 'e', nowIso: iso(NOW - 60_000) });
    const ok = recordSyncSuccess(failed, iso(NOW), {
      historyId: '123',
      watermarkIso: '2026-02-01T00:00:00Z',
      backfillComplete: true,
    });
    assert.equal(ok.failCount, 0);
    assert.equal(ok.backoffUntilUtc, undefined);
    assert.equal(ok.lastError, undefined);
    assert.equal(ok.lastSyncCompletedAtUtc, iso(NOW));
    assert.equal(ok.historyId, '123');
    assert.equal(ok.backfillComplete, true);
  });
});

describe('planSyncRun', () => {
  const dueCursor = (over: Partial<SyncCursor>): SyncCursor => ({
    failCount: 0,
    lastSyncCompletedAtUtc: iso(NOW - 300_000),
    ...over,
  });

  it('no cursor → backfill', () => {
    assert.deepEqual(planSyncRun(undefined, { nowMs: NOW }), { mode: 'backfill', reason: 'no cursor' });
  });
  it('pageToken present → resume even inside min interval', () => {
    const c: SyncCursor = { failCount: 0, pageToken: 'tok', lastSyncCompletedAtUtc: iso(NOW - 1000) };
    assert.deepEqual(planSyncRun(c, { nowMs: NOW }), { mode: 'resume', reason: 'resumable page cursor' });
  });
  it('explicit minIntervalMs gates resume-mode runs too (auto-sync throttle)', () => {
    const c: SyncCursor = { failCount: 0, pageToken: 'tok', lastSyncCompletedAtUtc: iso(NOW - 1000) };
    // Ungated callers (manual sync) still resume immediately.
    assert.equal(planSyncRun(c, { nowMs: NOW, minIntervalMs: 0 }).mode, 'resume');
    // Auto gate (15 min): a run completed 1s ago → skip, even with a pageToken.
    assert.equal(planSyncRun(c, { nowMs: NOW, minIntervalMs: 15 * 60 * 1000 }).mode, 'skip');
    // Past the gate → resume proceeds.
    const older: SyncCursor = { ...c, lastSyncCompletedAtUtc: iso(NOW - 16 * 60 * 1000) };
    assert.equal(planSyncRun(older, { nowMs: NOW, minIntervalMs: 15 * 60 * 1000 }).mode, 'resume');
  });
  it('backfillComplete + watermark → incremental', () => {
    assert.equal(planSyncRun(dueCursor({ backfillComplete: true, historyId: '99' }), { nowMs: NOW }).mode, 'incremental');
    assert.equal(
      planSyncRun(dueCursor({ backfillComplete: true, watermarkIso: '2026-01-01T00:00:00Z' }), { nowMs: NOW }).mode,
      'incremental'
    );
  });
  it('watermark but backfill incomplete → backfill', () => {
    assert.equal(planSyncRun(dueCursor({ historyId: '99' }), { nowMs: NOW }).mode, 'backfill');
  });
  it('backoff active → skip', () => {
    const c = recordSyncFailure(emptyCursor(), { error: 'x', nowIso: iso(NOW) });
    assert.equal(planSyncRun(c, { nowMs: NOW }).mode, 'skip');
  });
  it('historyExpired forces backfill even with watermark', () => {
    const c = dueCursor({ backfillComplete: true, historyId: 'old' });
    const plan = planSyncRun(c, { nowMs: NOW, historyExpired: true });
    assert.equal(plan.mode, 'backfill');
    assert.equal(plan.reason, 'history id expired');
  });
});

describe('isHistoryExpiredError', () => {
  it('any 404 on history.list means expired watermark', () => {
    assert.equal(isHistoryExpiredError(404, '{"error":{"message":"Requested entity was not found."}}'), true);
    assert.equal(isHistoryExpiredError(404, ''), true);
  });
  it('ignores other statuses', () => {
    assert.equal(isHistoryExpiredError(500, 'history not found'), false);
    assert.equal(isHistoryExpiredError(403, 'forbidden'), false);
    assert.equal(isHistoryExpiredError(400, 'bad request'), false);
  });
});

describe('applySoftCap / sliceForBudget', () => {
  const items = Array.from({ length: SYNC_SOFT_CAP_DOCS + 50 }, (_, i) => ({ id: `m${i}` }));
  it('under cap → keeps all', () => {
    const r = applySoftCap(items.slice(0, 10));
    assert.equal(r.capped, false);
    assert.equal(r.kept.length, 10);
  });
  it('over cap → splits and flags', () => {
    const r = applySoftCap(items);
    assert.equal(r.capped, true);
    assert.equal(r.kept.length, SYNC_SOFT_CAP_DOCS);
    assert.equal(r.deferred.length, 50);
  });
  it('sliceForBudget respects docs already written', () => {
    const incoming = items.slice(0, 100);
    const r = sliceForBudget(incoming, SYNC_SOFT_CAP_DOCS - 30);
    assert.equal(r.kept.length, 30);
    assert.equal(r.deferred.length, 70);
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
    assert.equal(out.length, 2);
    assert.equal(out.find((x) => x.id === 'a')?.t, '2026-01-02T00:00:00Z');
  });
  it('maxWatermark picks latest ISO across field names', () => {
    assert.equal(
      maxWatermark([
        { updateTime: '2026-01-03T00:00:00Z' },
        { updatedAtUtc: '2026-01-05T00:00:00Z' },
        { receivedAtUtc: '2026-01-04T00:00:00Z' },
      ]),
      '2026-01-05T00:00:00Z'
    );
    assert.equal(maxWatermark([]), undefined);
  });
});

describe('cursorKey', () => {
  it('namespaces classroom cursors per course', () => {
    assert.equal(cursorKey('gmail'), 'gmail');
    assert.equal(cursorKey('classroom', 'c1'), 'classroom:c1');
    assert.equal(cursorKey('calendar'), 'calendar');
  });
});
