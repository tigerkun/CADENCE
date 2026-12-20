import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  getAccessToken,
  getGoogleTokenStatus,
  logout,
  refreshGoogleAccessTokenSilently,
} from '../../services/firebase';
import { clearStoredGoogleToken } from '../../lib/googleTokenStore';

beforeEach(async () => {
  try {
    await logout();
  } catch {
    // signed-out already
  }
  clearStoredGoogleToken();
});

describe('Bug C — Google auth persistence / silent refresh', () => {
  it('silent refresh resolves without throwing when no Firebase session', async () => {
    const token = await refreshGoogleAccessTokenSilently();
    assert.equal(token, null);
  });

  it('getAccessToken returns null and status reports missing when signed out', () => {
    assert.equal(getAccessToken(), null);
    assert.equal(getGoogleTokenStatus().isMissing, true);
    assert.equal(getGoogleTokenStatus().hasValidToken, false);
  });
});
