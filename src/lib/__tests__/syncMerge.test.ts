import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeServerDocs, mergeServerDoc } from '../../services/store';

interface SyncDoc {
  id: string;
  ownerId: string;
  title: string;
  updatedAtUtc: string;
}

function task(id: string, updatedAtUtc: string, title: string): SyncDoc {
  return { id, ownerId: 'u1', title, updatedAtUtc };
}

describe('Bug B — local edits survive sync round-trip (timestamp-merge)', () => {
  it('keeps the local edit when it is newer than the server copy', () => {
    const local = [task('t1', '2026-12-20T10:00:00Z', 'Local edit')];
    const server = [task('t1', '2026-12-20T09:00:00Z', 'Stale server')];
    const merged = mergeServerDocs(local, server);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].title, 'Local edit');
  });

  it('takes the server copy when it is strictly newer', () => {
    const local = [task('t1', '2026-12-20T09:00:00Z', 'Stale local')];
    const server = [task('t1', '2026-12-20T10:00:00Z', 'Server edit')];
    const merged = mergeServerDocs(local, server);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].title, 'Server edit');
  });

  it('keeps local on a timestamp tie', () => {
    const local = [task('t1', '2026-12-20T10:00:00Z', 'Local edit')];
    const server = [task('t1', '2026-12-20T10:00:00Z', 'Server edit')];
    const merged = mergeServerDocs(local, server);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].title, 'Local edit');
  });

  it('preserves local-only docs not yet pushed to server', () => {
    const local = [task('t_local', '2026-12-20T10:00:00Z', 'Not yet pushed')];
    const server = [task('t_server', '2026-12-20T09:00:00Z', 'Server only')];
    const merged = mergeServerDocs(local, server);
    assert.equal(merged.length, 2);
    assert.equal(merged.find((t) => t.id === 't_local')!.title, 'Not yet pushed');
    assert.equal(merged.find((t) => t.id === 't_server')!.title, 'Server only');
  });

  it('single-doc uiPrefs merge keeps local when newer', () => {
    const local: { accentPreset: 'sage' | 'blue'; updatedAtUtc: string } = {
      accentPreset: 'sage',
      updatedAtUtc: '2026-12-20T10:00:00Z',
    };
    const server: { accentPreset: 'sage' | 'blue'; updatedAtUtc: string } = {
      accentPreset: 'blue',
      updatedAtUtc: '2026-12-20T09:00:00Z',
    };
    const merged = mergeServerDoc(local, server);
    assert.equal(merged.accentPreset, 'sage');
  });

  it('single-doc uiPrefs merge takes server when strictly newer', () => {
    const local: { accentPreset: 'sage' | 'blue'; updatedAtUtc: string } = {
      accentPreset: 'sage',
      updatedAtUtc: '2026-12-20T09:00:00Z',
    };
    const server: { accentPreset: 'sage' | 'blue'; updatedAtUtc: string } = {
      accentPreset: 'blue',
      updatedAtUtc: '2026-12-20T10:00:00Z',
    };
    const merged = mergeServerDoc(local, server);
    assert.equal(merged.accentPreset, 'blue');
  });
});
