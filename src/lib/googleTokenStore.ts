/**
 * Persisted Google OAuth access-token store (Bug A fix).
 *
 * Firebase's signInWithPopup only keeps the Google access token in memory, so
 * every reload/PWA cold-start silently disabled Sync until a manual re-auth.
 * This module stores { token, storedAtMs, email } in localStorage with a
 * conservative TTL (Google access tokens live ~60 min; we expire at 55).
 *
 * Cleared on: sign-out, token expiry, and Delete All Data (which wipes
 * localStorage wholesale — the key lives under the same origin).
 *
 * NOTE: this deliberately overrides the older "memory-only" rule for this
 * personal single-user app, per explicit product decision. The token is a
 * bearer credential; localStorage is readable by any script on the origin —
 * acceptable here because the app is personal-use with no third-party scripts.
 */

export const GOOGLE_TOKEN_STORAGE_KEY = 'cadence_google_access_token_v1';
/** Conservative lifetime — Google access tokens typically expire after 3600s. */
export const GOOGLE_TOKEN_TTL_MS = 55 * 60 * 1000;

export interface StoredGoogleToken {
  token: string;
  storedAtMs: number;
  /** Google account email the token belongs to (guards cross-account reuse). */
  email?: string | null;
}

interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): KeyValueStorage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Accessing localStorage can throw in locked-down contexts.
  }
  return null;
}

export function isStoredGoogleTokenFresh(stored: StoredGoogleToken | null | undefined, nowMs = Date.now()): boolean {
  if (!stored?.token || typeof stored.storedAtMs !== 'number') return false;
  const age = nowMs - stored.storedAtMs;
  return age >= 0 && age < GOOGLE_TOKEN_TTL_MS;
}

export function readStoredGoogleToken(
  storage: KeyValueStorage | null = defaultStorage(),
  nowMs = Date.now()
): StoredGoogleToken | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(GOOGLE_TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredGoogleToken>;
    if (typeof parsed.token !== 'string' || !parsed.token) {
      storage.removeItem(GOOGLE_TOKEN_STORAGE_KEY);
      return null;
    }
    const stored: StoredGoogleToken = {
      token: parsed.token,
      storedAtMs: typeof parsed.storedAtMs === 'number' ? parsed.storedAtMs : 0,
      email: typeof parsed.email === 'string' ? parsed.email : null,
    };
    if (!isStoredGoogleTokenFresh(stored, nowMs)) {
      storage.removeItem(GOOGLE_TOKEN_STORAGE_KEY);
      return null;
    }
    return stored;
  } catch {
    return null;
  }
}

export function writeStoredGoogleToken(
  token: string,
  email?: string | null,
  storage: KeyValueStorage | null = defaultStorage(),
  nowMs = Date.now()
): void {
  if (!storage || !token) return;
  try {
    const payload: StoredGoogleToken = { token, storedAtMs: nowMs, email: email ?? null };
    storage.setItem(GOOGLE_TOKEN_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Quota / privacy mode — persistence is best-effort.
  }
}

export function clearStoredGoogleToken(storage: KeyValueStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(GOOGLE_TOKEN_STORAGE_KEY);
  } catch {
    // ignore
  }
}
