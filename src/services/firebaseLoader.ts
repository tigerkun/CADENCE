/**
 * Lazy runtime loader for Firebase Auth + Firestore so the initial boot bundle stays
 * lightweight (<= 250 KB gzipped) and Today renders instantaneously from localStorage
 * while Firebase initializes cleanly after first paint.
 */

type FirebaseMod = typeof import('./firebase');
type FirestoreMod = typeof import('firebase/firestore');

export interface FirebaseRuntime {
  fb: FirebaseMod;
  fs: FirestoreMod;
}

let cachedRuntime: FirebaseRuntime | null = null;
let runtimePromise: Promise<FirebaseRuntime> | null = null;

export function loadFirebaseRuntime(): Promise<FirebaseRuntime> {
  if (cachedRuntime) return Promise.resolve(cachedRuntime);
  if (!runtimePromise) {
    runtimePromise = Promise.all([import('./firebase'), import('firebase/firestore')]).then(
      ([fb, fs]) => {
        cachedRuntime = { fb, fs };
        return cachedRuntime;
      }
    );
  }
  return runtimePromise;
}

/**
 * Synchronous accessor for the in-memory Google OAuth access token once Firebase is loaded.
 * Returns null safely if Firebase hasn't finished loading yet.
 */
export function getLoadedAccessToken(): string | null {
  return cachedRuntime ? cachedRuntime.fb.getAccessToken() : null;
}
