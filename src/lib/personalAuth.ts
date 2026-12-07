import crypto from 'node:crypto';
import { verifyFirebaseIdTokenStrict } from './importScheduleHardening';

export interface PersonalAuthConfig {
  firebaseProjectId: string;
  allowedEmail: string;
  allowedUid?: string;
  shortcutSecret?: string;
}

export type PersonalAuthResult =
  | { ok: true; uid: string; email?: string; via: 'firebase' | 'shortcut' }
  | { ok: false; status: number; error: string };

/**
 * N3: Constant-time secret comparison for Shortcut webhooks.
 * Always hashes both strings to 32-byte SHA-256 digests before timingSafeEqual so
 * different lengths never leak timing information.
 */
export function verifyShortcutSecretConstantTime(
  provided: string | undefined | null,
  expected: string | undefined | null
): boolean {
  if (!provided || !expected) return false;
  const cleanProvided = provided.trim();
  const cleanExpected = expected.trim();
  if (cleanProvided.length < 16 || cleanExpected.length < 16) return false;
  const a = crypto.createHash('sha256').update(cleanProvided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(cleanExpected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Extract Bearer or X-Shortcut-Secret header value.
 */
export function extractShortcutSecretHeader(
  authHeader?: string | null,
  shortcutHeader?: string | null
): string {
  if (shortcutHeader && shortcutHeader.trim()) return shortcutHeader.trim();
  if (authHeader && authHeader.startsWith('Bearer ')) return authHeader.slice(7).trim();
  return '';
}

/**
 * N3: Verify Firebase ID token and restrict strictly to personal owner email/uid allowlist.
 */
export async function verifyPersonalFirebaseAuth(
  rawAuthHeader: string | undefined | null,
  config: PersonalAuthConfig,
  opts?: { certsOverride?: Record<string, string>; nowMs?: number }
): Promise<PersonalAuthResult> {
  const verified = await verifyFirebaseIdTokenStrict(
    rawAuthHeader ?? undefined,
    config.firebaseProjectId,
    opts
      ? {
          certFetcher: opts.certsOverride ? async () => opts.certsOverride! : undefined,
          nowMs: opts.nowMs,
        }
      : undefined
  );
  if (verified.ok === false) {
    return { ok: false, status: verified.status, error: verified.error };
  }

  const allowedUid = (config.allowedUid ?? '').trim();
  const allowedEmails = (config.allowedEmail ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const tokenEmail = (verified.email ?? '').trim().toLowerCase();

  if (allowedUid) {
    if (verified.uid !== allowedUid) {
      return { ok: false, status: 403, error: 'Forbidden: account not in personal allowlist.' };
    }
    return { ok: true, uid: verified.uid, email: verified.email, via: 'firebase' };
  }

  // Enforce email_verified when present on the verified JWT payload (rejects explicit false)
  let emailVerifiedClaim: unknown;
  try {
    const token = (rawAuthHeader ?? '').replace(/^Bearer\s+/i, '').trim();
    const payloadSeg = token.split('.')[1];
    if (payloadSeg) {
      emailVerifiedClaim = (JSON.parse(Buffer.from(payloadSeg, 'base64url').toString('utf8')) as { email_verified?: unknown }).email_verified;
    }
  } catch {
    // ignore; verified already succeeded
  }
  if (emailVerifiedClaim === false) {
    return { ok: false, status: 403, error: 'Forbidden: email not verified.' };
  }

  if (allowedEmails.length === 0 || !tokenEmail || !allowedEmails.includes(tokenEmail)) {
    return { ok: false, status: 403, error: 'Forbidden: email not in personal allowlist.' };
  }

  return { ok: true, uid: verified.uid, email: verified.email, via: 'firebase' };
}

/**
 * Personal-use global daily AI call cap + budget alert (replaces per-user rate limiters).
 */
export interface DailyAiCapCheck {
  allowed: boolean;
  usedToday: number;
  dailyCap: number;
  budgetAlertTriggered: boolean;
  dateLocal: string;
}

export function createGlobalDailyAiCap(params: {
  dailyCap: number;
  alertThresholdRatio?: number;
  timeZone?: string;
}) {
  const dailyCap = Math.max(1, params.dailyCap);
  const alertRatio = params.alertThresholdRatio ?? 0.8;
  const tz = params.timeZone ?? 'Asia/Kolkata';

  let currentDay = '';
  let count = 0;

  const getDay = (nowMs: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(nowMs));

  return {
    consume(nowMs = Date.now()): DailyAiCapCheck {
      const day = getDay(nowMs);
      if (day !== currentDay) {
        currentDay = day;
        count = 0;
      }
      if (count >= dailyCap) {
        return {
          allowed: false,
          usedToday: count,
          dailyCap,
          budgetAlertTriggered: true,
          dateLocal: day,
        };
      }
      count += 1;
      return {
        allowed: true,
        usedToday: count,
        dailyCap,
        budgetAlertTriggered: count / dailyCap >= alertRatio,
        dateLocal: day,
      };
    },
    getStatus(nowMs = Date.now()): Omit<DailyAiCapCheck, 'allowed'> {
      const day = getDay(nowMs);
      const usedToday = day === currentDay ? count : 0;
      return {
        usedToday,
        dailyCap,
        budgetAlertTriggered: usedToday / dailyCap >= alertRatio,
        dateLocal: day,
      };
    },
  };
}

/**
 * Content-hash LRU cache for AI responses so repeated imports/extractions cost $0 and return instantly.
 */
export function createContentHashCache<T>(maxEntries = 40) {
  const store = new Map<string, { value: T; cachedAtMs: number }>();

  return {
    hashKey(namespace: string, payload: unknown): string {
      const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
      return `${namespace}:${crypto.createHash('sha256').update(raw, 'utf8').digest('hex')}`;
    },
    get(key: string): T | null {
      const hit = store.get(key);
      if (!hit) return null;
      // Refresh recency (LRU)
      store.delete(key);
      store.set(key, hit);
      return hit.value;
    },
    set(key: string, value: T): void {
      if (store.has(key)) store.delete(key);
      store.set(key, { value, cachedAtMs: Date.now() });
      while (store.size > maxEntries) {
        const oldest = store.keys().next().value;
        if (oldest !== undefined) store.delete(oldest);
      }
    },
    size(): number {
      return store.size;
    },
  };
}
