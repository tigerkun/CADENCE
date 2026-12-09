import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyRedirectCompletion,
  markRedirectSignInPending,
  takeRedirectSignInPending,
  REDIRECT_PENDING_KEY,
} from '../redirectSignIn';

function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() {
      return m.size;
    },
  } as Storage;
}

describe('redirectSignIn pending flag', () => {
  it('marks pending and take() consumes it exactly once', () => {
    const s = memStorage();
    assert.equal(takeRedirectSignInPending(s), false);
    markRedirectSignInPending(s);
    assert.equal(s.getItem(REDIRECT_PENDING_KEY) !== null, true);
    assert.equal(takeRedirectSignInPending(s), true);
    assert.equal(takeRedirectSignInPending(s), false, 'flag must be cleared after read');
  });

  it('survives storage failures without throwing', () => {
    const bad = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    assert.doesNotThrow(() => markRedirectSignInPending(bad));
    assert.equal(takeRedirectSignInPending(bad), false);
  });
});

describe('classifyRedirectCompletion — both failure paths', () => {
  it('signed-in when a credential with access token comes back', () => {
    const r = classifyRedirectCompletion({
      accessToken: 'tok',
      userPresent: true,
      error: null,
      wasPending: true,
    });
    assert.deepEqual(r, { status: 'signed-in', accessToken: 'tok' });
  });

  it('error path: getRedirectResult threw (network / auth/internal-error)', () => {
    const r = classifyRedirectCompletion({
      accessToken: null,
      userPresent: false,
      error: new Error('Firebase: Error (auth/network-request-failed).'),
      wasPending: true,
    });
    assert.equal(r.status, 'error');
    assert.match((r as { message: string }).message, /network-request-failed/);
  });

  it('cancelled path: redirect was pending but returned with no user and no error', () => {
    const r = classifyRedirectCompletion({
      accessToken: null,
      userPresent: false,
      error: null,
      wasPending: true,
    });
    assert.deepEqual(r, { status: 'cancelled' });
  });

  it('none path: ordinary load, no redirect ever attempted', () => {
    const r = classifyRedirectCompletion({
      accessToken: null,
      userPresent: false,
      error: null,
      wasPending: false,
    });
    assert.deepEqual(r, { status: 'none' });
  });

  it('user present but no access token is an error, never a silent null', () => {
    const r = classifyRedirectCompletion({
      accessToken: null,
      userPresent: true,
      error: null,
      wasPending: true,
    });
    assert.equal(r.status, 'error');
  });

  it('sanitizes token-length strings out of error messages', () => {
    const r = classifyRedirectCompletion({
      accessToken: null,
      userPresent: false,
      error: new Error(`failed ya29.${'a'.repeat(80)}`),
      wasPending: true,
    });
    assert.equal(r.status, 'error');
    assert.equal((r as { message: string }).message.includes('a'.repeat(80)), false);
  });
});
