import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { stripUndefinedDeep } from '../../services/syncFirestore';
import { recordSyncSuccess, recordSyncFailure } from '../syncEngine';
import type { SyncCursor, SyncStateDoc } from '../../types/cadence';

describe('stripUndefinedDeep — Firestore payload safety', () => {
  it('removes explicit undefined fields that recordSyncSuccess produces', () => {
    // This is the exact live failure: cursors contained
    // backoffUntilUtc/lastError/phase = undefined → setDoc threw
    // "Unsupported field value: undefined" → syncState/latest never written.
    const cursor: SyncCursor = recordSyncSuccess(undefined, '2026-12-09T00:00:00Z', {
      historyId: 'h1',
      pageToken: null,
      phase: undefined,
      backfillComplete: true,
    });
    assert.equal(cursor.backoffUntilUtc, undefined);
    assert.equal(cursor.lastError, undefined);

    const doc: SyncStateDoc = {
      ownerId: 'u1',
      cursors: { gmail: cursor },
      updatedAtUtc: '2026-12-09T00:00:00Z',
      schemaVersion: 1,
    };
    const cleaned = stripUndefinedDeep(doc) as SyncStateDoc;
    const gmail = cleaned.cursors.gmail as unknown as Record<string, unknown>;
    assert.equal('backoffUntilUtc' in gmail, false);
    assert.equal('lastError' in gmail, false);
    assert.equal('phase' in gmail, false);
    assert.equal(gmail.pageToken, null, 'null is a valid Firestore value and must be kept');
    assert.equal(gmail.historyId, 'h1');
  });

  it('keeps failure cursors writable too (backoffUntilUtc set, lastError set)', () => {
    const cursor = recordSyncFailure(undefined, { error: 'boom', nowIso: '2026-12-09T00:00:00Z' });
    const cleaned = stripUndefinedDeep({ cursors: { gmail: cursor } }) as {
      cursors: { gmail: Record<string, unknown> };
    };
    assert.equal(typeof cleaned.cursors.gmail.backoffUntilUtc, 'string');
    assert.equal(cleaned.cursors.gmail.lastError, 'boom');
    assert.equal(cleaned.cursors.gmail.failCount, 1);
  });

  it('handles nested objects and arrays without touching class instances', () => {
    const d = new Date('2026-01-01T00:00:00Z');
    const input = {
      a: undefined,
      nested: { b: undefined, c: 1, arr: [undefined, { d: undefined, e: 2 }] },
      when: d,
      list: [1, 'x', null],
    };
    const out = stripUndefinedDeep(input) as Record<string, unknown>;
    assert.equal('a' in out, false);
    const nested = out.nested as Record<string, unknown>;
    assert.equal('b' in nested, false);
    assert.equal(nested.c, 1);
    const arr = nested.arr as unknown[];
    assert.equal(arr[0], null, 'undefined array entry becomes null');
    assert.deepEqual(arr[1], { e: 2 });
    assert.equal(out.when, d, 'Date instance preserved');
    assert.deepEqual(out.list, [1, 'x', null]);
  });

  it('strips nested undefined inside gymDay exercise slots (the live gymDays write failure)', () => {
    // makeSlot() always emits `lastWeightKg` (undefined when unset) inside
    // exercises[] — a nested undefined that made EVERY gymDay setDoc fail
    // silently, so only stale docs survived in Firestore.
    const gymDay = {
      ownerId: 'u1',
      dayOfWeek: 1,
      focusTitle: 'Push',
      startLocal: '18:30',
      endLocal: '19:30',
      exercises: [
        { exerciseId: 'ex_bench_barbell', sets: 4, reps: '6-8', weightKg: 0, lastWeightKg: undefined, restSeconds: 150, completedSets: 0 },
      ],
      schemaVersion: 1,
    };
    const cleaned = stripUndefinedDeep(gymDay) as typeof gymDay;
    const slot = cleaned.exercises[0] as Record<string, unknown>;
    assert.equal('lastWeightKg' in slot, false);
    assert.equal(slot.exerciseId, 'ex_bench_barbell');
  });

  it('store.tsx writeFirestoreDoc deep-strips payloads before setDoc', () => {
    const storeSrc = readFileSync(path.resolve('src/services/store.tsx'), 'utf8');
    assert.match(storeSrc, /import \{ stripUndefinedDeep \} from '\.\/syncFirestore'/, 'store.tsx must import stripUndefinedDeep');
    const writeFn = storeSrc.match(/const writeFirestoreDoc = useCallback\([\s\S]*?\n  \);/);
    assert.ok(writeFn, 'writeFirestoreDoc must exist');
    assert.match(writeFn[0], /stripUndefinedDeep\(data\)/, 'writeFirestoreDoc must deep-strip before setDoc');
    assert.equal(/for \(const \[k, v\] of Object\.entries\(data\)\)/.test(writeFn[0]), false, 'top-level-only strip is not enough');
  });
});
