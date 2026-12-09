import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  GOOGLE_TOKEN_STORAGE_KEY,
  GOOGLE_TOKEN_TTL_MS,
  clearStoredGoogleToken,
  isStoredGoogleTokenFresh,
  readStoredGoogleToken,
  writeStoredGoogleToken,
  type StoredGoogleToken,
} from '../googleTokenStore';

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const NOW = Date.parse('2026-12-09T12:00:00Z');

describe('googleTokenStore', () => {
  it('round-trips a fresh token with email', () => {
    const s = fakeStorage();
    writeStoredGoogleToken('tok123', 'me@vitbhopal.ac.in', s, NOW);
    const got = readStoredGoogleToken(s, NOW + 1000);
    assert.equal(got?.token, 'tok123');
    assert.equal(got?.email, 'me@vitbhopal.ac.in');
    assert.equal(got?.storedAtMs, NOW);
  });

  it('returns null and clears when older than TTL', () => {
    const s = fakeStorage();
    writeStoredGoogleToken('tok123', 'me@x.edu', s, NOW);
    const got = readStoredGoogleToken(s, NOW + GOOGLE_TOKEN_TTL_MS + 1);
    assert.equal(got, null);
    assert.equal(s.map.has(GOOGLE_TOKEN_STORAGE_KEY), false, 'expired entry removed');
  });

  it('freshness boundary: exactly TTL is expired', () => {
    const stored: StoredGoogleToken = { token: 't', storedAtMs: NOW, email: null };
    assert.equal(isStoredGoogleTokenFresh(stored, NOW + GOOGLE_TOKEN_TTL_MS - 1), true);
    assert.equal(isStoredGoogleTokenFresh(stored, NOW + GOOGLE_TOKEN_TTL_MS), false);
  });

  it('rejects malformed payloads and clears them', () => {
    const s = fakeStorage({ [GOOGLE_TOKEN_STORAGE_KEY]: '{"token":123}' });
    assert.equal(readStoredGoogleToken(s, NOW), null);
    const s2 = fakeStorage({ [GOOGLE_TOKEN_STORAGE_KEY]: 'not-json' });
    assert.equal(readStoredGoogleToken(s2, NOW), null);
    const s3 = fakeStorage({ [GOOGLE_TOKEN_STORAGE_KEY]: '{"storedAtMs":' + NOW + '}' });
    assert.equal(readStoredGoogleToken(s3, NOW), null);
  });

  it('clearStoredGoogleToken removes the key', () => {
    const s = fakeStorage();
    writeStoredGoogleToken('tok', 'a@b.c', s, NOW);
    clearStoredGoogleToken(s);
    assert.equal(readStoredGoogleToken(s, NOW), null);
  });

  it('works without a storage backend (SSR/test env)', () => {
    assert.equal(readStoredGoogleToken(null, NOW), null);
    writeStoredGoogleToken('tok', null, null, NOW); // must not throw
    clearStoredGoogleToken(null); // must not throw
  });
});
