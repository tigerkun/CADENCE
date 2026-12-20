import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  clearStoredGoogleToken,
  readStoredGoogleToken,
  writeStoredGoogleToken,
} from '../lib/googleTokenStore';
import {
  classifyRedirectCompletion,
  markRedirectSignInPending,
  takeRedirectSignInPending,
  type RedirectSignInResult,
} from '../lib/redirectSignIn';

// B3 / S4 / S6b: Exact narrowest verified Workspace scopes (Gmail read-only, Drive app-created files only)
export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.app.created',
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
  'https://www.googleapis.com/auth/classroom.student-submissions.me.readonly',
  'https://www.googleapis.com/auth/classroom.announcements.readonly',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/drive.file',
] as const;

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// B4: Persistent Firebase Auth so both installed PWA and signed-in Safari tabs stay authenticated
if (typeof window !== 'undefined') {
  setPersistence(auth, browserLocalPersistence).catch((err) => {
    console.error('[cadence] Firebase Auth persistence setup failed; falling back to default persistence.', err);
  });
}

export function resolveFirestoreConfig(config: {
  projectId?: string;
  firestoreDatabaseId?: string;
}): { isAvailable: boolean; databaseId: string } {
  const hasProject = Boolean((config.projectId || '').trim());
  const configuredDb = (config.firestoreDatabaseId || '').trim();
  return {
    isAvailable: hasProject,
    databaseId: configuredDb || '(default)',
  };
}

const firestoreResolved = resolveFirestoreConfig(
  firebaseConfig as typeof firebaseConfig & { firestoreDatabaseId?: string }
);

// Local-first IndexedDB cache for instant hydration and offline reads (no wasted boot probe!)
function initCachedFirestore(): Firestore {
  const databaseId =
    firestoreResolved.databaseId === '(default)' ? undefined : firestoreResolved.databaseId;
  try {
    if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') {
      return initializeFirestore(
        app,
        {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        },
        databaseId
      );
    }
  } catch {
    // Already initialized (e.g., HMR/tests) — fall through to getFirestore
  }
  return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
}

export const db: Firestore = initCachedFirestore();

// Enabled whenever projectId is present in firebase-applet-config.json; missing firestoreDatabaseId defaults to '(default)' (matching server.ts)
export const isFirestoreAvailable = firestoreResolved.isAvailable;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  silent = false
): FirestoreErrorInfo {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  if (!silent) {
    throw new Error(JSON.stringify(errInfo));
  }
  return errInfo;
}

const provider = new GoogleAuthProvider();
for (const scope of WORKSPACE_SCOPES) {
  provider.addScope(scope);
}

// Google access token: cached in memory AND persisted to localStorage with a
// 55-minute TTL so a reload within the token's lifetime needs no popup.
// Cleared on sign-out / expiry / Delete All Data (localStorage wipe).
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedTokenStoredAtMs = 0;
let pendingSignInEmail: string | null = null;

const GOOGLE_TOKEN_TTL_CHECK_MS = 55 * 60 * 1000;

function cacheToken(token: string, storedAtMs = Date.now(), email?: string | null): void {
  cachedAccessToken = token;
  cachedTokenStoredAtMs = storedAtMs;
  writeStoredGoogleToken(token, email ?? pendingSignInEmail, undefined, storedAtMs);
}

/** Restore a persisted token into memory when it is still fresh. */
function restorePersistedToken(expectedEmail?: string | null): string | null {
  const stored = readStoredGoogleToken();
  if (!stored) return null;
  if (expectedEmail && stored.email && stored.email.toLowerCase() !== expectedEmail.toLowerCase()) {
    return null; // token belongs to a different Google account — do not reuse
  }
  cachedAccessToken = stored.token;
  cachedTokenStoredAtMs = stored.storedAtMs;
  return stored.token;
}

export const initAuth = (
  onAuthChange: (user: User | null, token: string | null) => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthChange(user, cachedAccessToken);
      } else if (!isSigningIn) {
        // Reload path: reuse the persisted token when still fresh so Sync
        // keeps working without a fresh popup.
        onAuthChange(user, restorePersistedToken(user.email));
      }
    } else {
      cachedAccessToken = null;
      onAuthChange(null, null);
    }
  });
};

/**
 * signInWithPopup can hang indefinitely when the popup window never opens or
 * never reports back (installed PWA, aggressive popup blockers). Race it
 * against a timeout so the UI always recovers and can offer redirect sign-in.
 */
const POPUP_TIMEOUT_MS = 45_000;

export const googleSignIn = async (): Promise<{ user: User; accessToken: string }> => {
  try {
    isSigningIn = true;
    const popupPromise = signInWithPopup(auth, provider);
    let timeoutId: number | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = window.setTimeout(() => {
        const err = new Error('Sign-in window did not respond — it may have been blocked.');
        (err as { code?: string }).code = 'auth/popup-timeout';
        reject(err);
      }, POPUP_TIMEOUT_MS);
    });
    popupPromise.then(
      () => window.clearTimeout(timeoutId),
      () => window.clearTimeout(timeoutId)
    );
    const result = await Promise.race([popupPromise, timeoutPromise]);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to get Google Workspace access token from sign-in.');
    }
    pendingSignInEmail = result.user.email ?? null;
    cacheToken(credential.accessToken, Date.now(), pendingSignInEmail);
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isSigningIn = false;
  }
};

/** True inside an installed PWA / standalone display mode (iPhone "Add to Home Screen"). */
export const isStandaloneDisplayMode = (): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
    // iOS Safari legacy flag
    return (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
};

/**
 * Full-page redirect sign-in — the escape hatch when popups are blocked
 * (installed PWA on iOS). Navigates away; completes via completeRedirectSignIn
 * on return. Marks a sessionStorage flag first so a cancelled/aborted return
 * is reported instead of looking like a normal signed-out load.
 */
export const googleSignInRedirect = async (): Promise<void> => {
  if (typeof window !== 'undefined') {
    markRedirectSignInPending(window.sessionStorage);
  }
  try {
    await signInWithRedirect(auth, provider);
  } catch (err) {
    // Never navigated — clear the flag so the next load isn't misread as a cancel.
    if (typeof window !== 'undefined') takeRedirectSignInPending(window.sessionStorage);
    throw err;
  }
};

export type RedirectSignInCompletion = RedirectSignInResult & { user?: User };

/**
 * Call once on app load. If the page just returned from a redirect sign-in,
 * resolves the credential, caches + persists the access token, and returns
 * status 'signed-in' with the user. 'cancelled'/'error' are surfaced to the UI;
 * 'none' means an ordinary load with no redirect in flight.
 */
export const completeRedirectSignIn = async (): Promise<RedirectSignInCompletion> => {
  const wasPending =
    typeof window !== 'undefined' ? takeRedirectSignInPending(window.sessionStorage) : false;
  let result;
  try {
    result = await getRedirectResult(auth);
  } catch (err) {
    return classifyRedirectCompletion({ accessToken: null, userPresent: false, error: err, wasPending });
  }
  if (!result) {
    return classifyRedirectCompletion({ accessToken: null, userPresent: false, error: null, wasPending });
  }
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const outcome = classifyRedirectCompletion({
    accessToken: credential?.accessToken ?? null,
    userPresent: true,
    error: null,
    wasPending,
  });
  if (outcome.status !== 'signed-in') return outcome;
  pendingSignInEmail = result.user.email ?? null;
  cacheToken(outcome.accessToken, Date.now(), pendingSignInEmail);
  return { ...outcome, user: result.user };
};

export interface GoogleTokenStatus {
  /** Whether a Google OAuth access token is available and fresh (not expired). */
  hasValidToken: boolean;
  /** If expired: the token exists but is past TTL. UI should prompt re-auth. */
  isExpired: boolean;
  /** If true, no token exists in memory or storage. */
  isMissing: boolean;
}

/** Check Google OAuth access token status without returning the token itself.
 *  Use this to surface "Google session expired — tap to reconnect" before sync fails. */
export function getGoogleTokenStatus(): GoogleTokenStatus {
  if (cachedAccessToken) {
    const age = Date.now() - cachedTokenStoredAtMs;
    if (age >= GOOGLE_TOKEN_TTL_CHECK_MS) {
      return { hasValidToken: false, isExpired: true, isMissing: false };
    }
    return { hasValidToken: true, isExpired: false, isMissing: false };
  }
  const stored = readStoredGoogleToken();
  if (stored) {
    const age = Date.now() - stored.storedAtMs;
    if (age >= GOOGLE_TOKEN_TTL_CHECK_MS) {
      return { hasValidToken: false, isExpired: true, isMissing: false };
    }
    return { hasValidToken: true, isExpired: false, isMissing: false };
  }
  return { hasValidToken: false, isExpired: false, isMissing: true };
}

export const getAccessToken = (): string | null => {
  if (cachedAccessToken) {
    const age = Date.now() - cachedTokenStoredAtMs;
    // Drop the stale in-memory copy once past the conservative TTL; do not destroy the
    // stored copy so a silent refresh can replace it, and a later restore attempt can
    // still read it while fresh.
    if (age >= GOOGLE_TOKEN_TTL_CHECK_MS) {
      cachedAccessToken = null;
      return null;
    }
    return cachedAccessToken;
  }
  return restorePersistedToken();
};

export const clearAccessToken = (): void => {
  cachedAccessToken = null;
  clearStoredGoogleToken();
};

/**
 * Silently obtain a fresh Google Workspace access token when an existing Firebase
 * session is present (prompt: 'none' — no UI unless the user has no Google session).
 * Used to avoid forcing a full re-auth when only the Workspace access token has
 * aged past its conservative TTL.
 */

export const refreshGoogleAccessTokenSilently = async (): Promise<string | null> => {
  if (!auth.currentUser) return null;
  try {
    provider.setCustomParameters({ prompt: 'none' });
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cacheToken(credential.accessToken, Date.now(), result.user.email ?? undefined);
      return credential.accessToken;
    }
    return null;
  } catch {
    // Silent refresh not available (user revoked, no session, popup blocked).
    return null;
  }
}

/**
 * Mint a fresh Google Workspace access token from the refresh token stored
 * server-side per Firebase UID (Bug L). Used when the client-side access token
 * has expired (~1h) and Firebase does not refresh it on its own.
 */
export async function refreshGoogleAccessTokenFromServer(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const idToken = await getFirebaseIdToken();
  if (!idToken) return null;
  try {
    const res = await fetch('/api/google/access-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: string };
    if (!json.access_token) return null;
    cacheToken(json.access_token, Date.now());
    return json.access_token;
  } catch {
    return null;
  }
}

export const getFirebaseIdToken = async (): Promise<string | null> => {
  if (!auth.currentUser) return null;
  try {
    return await auth.currentUser.getIdToken();
  } catch {
    return null;
  }
};

export const logout = async (): Promise<void> => {
  cachedAccessToken = null;
  clearStoredGoogleToken();
  await auth.signOut();
};

// S7: Revoke Google OAuth grant during "Delete All My Data"
export const revokeGoogleGrant = async (): Promise<void> => {
  const token = cachedAccessToken ?? readStoredGoogleToken()?.token ?? null;
  cachedAccessToken = null;
  clearStoredGoogleToken();
  if (!token) return;
  try {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  } catch {
    // Best-effort revocation
  }
};
