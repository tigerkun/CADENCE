/**
 * Redirect sign-in (signInWithRedirect / getRedirectResult) helpers.
 *
 * Why the pending flag: Firebase gives no explicit "user cancelled" signal —
 * a redirect that returns without a credential resolves `getRedirectResult`
 * to null, identical to "no redirect happened". We set a sessionStorage flag
 * before navigating away so a bare return can be reported as `cancelled`
 * instead of silently landing on the signed-out screen.
 */

export const REDIRECT_PENDING_KEY = 'cadence:google-redirect-pending';

type FlagStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function markRedirectSignInPending(storage: FlagStorage): void {
  try {
    storage.setItem(REDIRECT_PENDING_KEY, String(Date.now()));
  } catch {
    // storage unavailable — redirect still works, we just can't detect cancel
  }
}

/** Reads and clears the pending flag. True when a redirect was in flight. */
export function takeRedirectSignInPending(storage: FlagStorage): boolean {
  try {
    const raw = storage.getItem(REDIRECT_PENDING_KEY);
    if (raw !== null) storage.removeItem(REDIRECT_PENDING_KEY);
    return raw !== null;
  } catch {
    return false;
  }
}

export type RedirectSignInResult =
  | { status: 'signed-in'; accessToken: string }
  | { status: 'none' }
  | { status: 'cancelled' }
  | { status: 'error'; message: string };

const MAX_ERROR_LEN = 200;

function sanitizeErrorMessage(err: unknown): string {
  const raw =
    err instanceof Error ? err.message : typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message: unknown }).message)
      : String(err ?? 'unknown error');
  // Never surface token-like material; Firebase auth errors are safe, but be defensive.
  return raw.replace(/[A-Za-z0-9_\-]{40,}/g, '[redacted]').slice(0, MAX_ERROR_LEN);
}

/**
 * Classify a completed getRedirectResult call.
 *  - thrown error            -> 'error'   (network, auth/internal-error, …)
 *  - credential with token   -> 'signed-in'
 *  - null result + pending   -> 'cancelled' (user backed out / flow aborted)
 *  - null result, no pending -> 'none'      (ordinary page load)
 */
export function classifyRedirectCompletion(opts: {
  accessToken: string | null;
  userPresent: boolean;
  error: unknown;
  wasPending: boolean;
}): RedirectSignInResult {
  if (opts.error) {
    return { status: 'error', message: sanitizeErrorMessage(opts.error) };
  }
  if (opts.userPresent) {
    if (opts.accessToken) return { status: 'signed-in', accessToken: opts.accessToken };
    return { status: 'error', message: 'Redirect sign-in returned no Google access token.' };
  }
  return opts.wasPending ? { status: 'cancelled' } : { status: 'none' };
}
