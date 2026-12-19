import crypto from 'node:crypto';
import fs from 'node:fs';

export type ServerFirestoreAuthMode =
  | 'emulator'
  | 'custom_provider'
  | 'service_account'
  | 'gcp_metadata_adc'
  | 'none';

export interface FirestoreQuotaHealth {
  inAppAuthMode: 'firebase_id_token';
  serverAuthMode: ServerFirestoreAuthMode;
  shortcutFirestoreReady: boolean;
  ownerUidPinned: boolean;
  probeStatus: 'ok' | 'permission_denied' | 'no_credentials' | 'unreachable';
  detail: string;
}

export interface PersistentDailyAiCapCheck {
  allowed: boolean;
  usedToday: number;
  dailyCap: number;
  budgetAlertTriggered: boolean;
  dateLocal: string;
  source: 'firestore' | 'firestore_cache' | 'firestore_unavailable';
  errorReason?: string;
}

export interface PersistentAiQuotaContext {
  uid?: string;
  idToken?: string;
  authVia?: 'firebase' | 'shortcut';
}

export interface PersistentDailyAiQuotaConfig {
  projectId: string;
  databaseId?: string;
  dailyCap: number;
  alertThresholdRatio?: number;
  timeZone?: string;
  /** Canonical owner UID used for Shortcut-only calls when no Firebase ID token is present. */
  defaultOwnerUid?: string;
  /** Optional override for Firestore REST base URL (defaults to emulator if FIRESTORE_EMULATOR_HOST is set, else production). */
  firestoreBaseUrl?: string;
  /** Injectable fetch implementation for deterministic unit testing. */
  fetchImpl?: typeof fetch;
  /** Injectable server-side OAuth2 bearer token resolver for Shortcut-only calls (for testing or custom ADC). */
  getServerAuthToken?: () => Promise<string | null>;
}

interface FirestoreDocumentResponse {
  name?: string;
  fields?: {
    dateLocal?: { stringValue?: string };
    count?: { integerValue?: string | number };
    updatedAtUtc?: { stringValue?: string };
  };
}

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const DATASTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

function getLocalDateKey(nowMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(nowMs));
}

function resolveFirestoreOrigin(explicitBaseUrl?: string): string {
  if (explicitBaseUrl) return explicitBaseUrl.replace(/\/+$/, '');
  const emulatorHost = (process.env.FIRESTORE_EMULATOR_HOST || '').trim();
  if (emulatorHost) {
    return emulatorHost.startsWith('http://') || emulatorHost.startsWith('https://')
      ? emulatorHost.replace(/\/+$/, '')
      : `http://${emulatorHost.replace(/\/+$/, '')}`;
  }
  return 'https://firestore.googleapis.com';
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function loadServiceAccountFromEnv(): ServiceAccountKey | null {
  const inlineJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (inlineJson) {
    try {
      const parsed = JSON.parse(inlineJson) as Partial<ServiceAccountKey>;
      if (parsed.client_email && parsed.private_key) {
        return {
          client_email: parsed.client_email,
          private_key: parsed.private_key,
          token_uri: parsed.token_uri || 'https://oauth2.googleapis.com/token',
        };
      }
    } catch {
      return null;
    }
  }

  const credsPath = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (credsPath && fs.existsSync(credsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as Partial<ServiceAccountKey>;
      if (parsed.client_email && parsed.private_key) {
        return {
          client_email: parsed.client_email,
          private_key: parsed.private_key,
          token_uri: parsed.token_uri || 'https://oauth2.googleapis.com/token',
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Persistent daily AI call counter backed strictly by a single Firestore document:
 *   users/{ownerUid}/settings/aiDailyQuota
 *
 * ALL callers — both in-app Firebase users AND Shortcut-secret-only webhooks —
 * route through atomic Firestore REST API v1 transactions (`beginTransaction` -> `get` -> `commit`):
 * - In-app calls authenticate with the owner's verified Firebase ID token.
 * - Shortcut-only calls authenticate with a server-side Google OAuth2 access token
 *   (service account JWT, Cloud Run / GCE Metadata server, or Firestore Emulator admin token).
 * - No local disk write fallback: `consume()` always commits in Firestore and fails closed
 *   if Firestore is unreachable so cloud host restarts can never reset or leak the daily cap.
 * - A lightweight in-memory read-through cache serves `getStatus()` hints only.
 */
export function createPersistentDailyAiQuota(config: PersistentDailyAiQuotaConfig) {
  const dailyCap = Math.max(1, Math.floor(config.dailyCap));
  const alertRatio = config.alertThresholdRatio ?? 0.8;
  const timeZone = config.timeZone ?? 'Asia/Kolkata';
  const databaseId = (config.databaseId || '(default)').trim();
  const fetchFn = config.fetchImpl ?? fetch;

  let lastKnownOwnerUid = (config.defaultOwnerUid || '').trim();
  let cachedServerToken: { token: string; expiresAtMs: number } | null = null;
  let cachedServerTokenMode: ServerFirestoreAuthMode = 'none';
  // Read-through cache for non-authoritative status reads ONLY (never used to authorize consume())
  let readThroughCache: { dateLocal: string; usedToday: number } | null = null;

  const docRelativePath = (uid: string) =>
    `projects/${config.projectId}/databases/${databaseId}/documents/users/${uid}/settings/aiDailyQuota`;

  const dbDocumentsBase = () => {
    const origin = resolveFirestoreOrigin(config.firestoreBaseUrl);
    return `${origin}/v1/projects/${config.projectId}/databases/${databaseId}/documents`;
  };

  function resolveOwnerUid(ctx: PersistentAiQuotaContext): string {
    const explicit = (ctx.uid || '').trim();
    if (explicit) {
      lastKnownOwnerUid = explicit;
      return explicit;
    }
    if (lastKnownOwnerUid) return lastKnownOwnerUid;
    return 'personal_owner';
  }

  async function resolveServerAccessTokenWithMode(): Promise<{
    token: string | null;
    mode: ServerFirestoreAuthMode;
  }> {
    if (config.getServerAuthToken) {
      const tok = await config.getServerAuthToken();
      return { token: tok, mode: tok ? 'custom_provider' : 'none' };
    }

    // Firestore emulator accepts "Bearer owner" for server/admin access
    if ((process.env.FIRESTORE_EMULATOR_HOST || '').trim()) {
      return { token: 'owner', mode: 'emulator' };
    }

    if (cachedServerToken && Date.now() < cachedServerToken.expiresAtMs - 60_000) {
      return { token: cachedServerToken.token, mode: cachedServerTokenMode };
    }

    // 1. Service account JSON (env or GOOGLE_APPLICATION_CREDENTIALS) using built-in node:crypto RS256 JWT
    const sa = loadServiceAccountFromEnv();
    if (sa) {
      try {
        const nowSec = Math.floor(Date.now() / 1000);
        const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
        const claims = base64UrlEncode(
          JSON.stringify({
            iss: sa.client_email,
            scope: DATASTORE_SCOPE,
            aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
            iat: nowSec,
            exp: nowSec + 3600,
          })
        );
        const signingInput = `${header}.${claims}`;
        const signature = crypto
          .createSign('RSA-SHA256')
          .update(signingInput)
          .end()
          .sign(sa.private_key);
        const assertion = `${signingInput}.${base64UrlEncode(signature)}`;

        const tokenRes = await fetchFn(sa.token_uri || 'https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
          }).toString(),
        });
        if (tokenRes.ok) {
          const json = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
          if (json.access_token) {
            cachedServerToken = {
              token: json.access_token,
              expiresAtMs: Date.now() + (json.expires_in ?? 3600) * 1000,
            };
            cachedServerTokenMode = 'service_account';
            return { token: json.access_token, mode: 'service_account' };
          }
        }
      } catch {
        // Fall through to metadata server
      }
    }

    // 2. Cloud Run / GCE Metadata server (Application Default Credentials)
    try {
      const metaRes = await fetchFn(
        `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=${encodeURIComponent(DATASTORE_SCOPE)}`,
        {
          method: 'GET',
          headers: { 'Metadata-Flavor': 'Google' },
        }
      );
      if (metaRes.ok) {
        const json = (await metaRes.json()) as { access_token?: string; expires_in?: number };
        if (json.access_token) {
          cachedServerToken = {
            token: json.access_token,
            expiresAtMs: Date.now() + (json.expires_in ?? 3000) * 1000,
          };
          cachedServerTokenMode = 'gcp_metadata_adc';
          return { token: json.access_token, mode: 'gcp_metadata_adc' };
        }
      }
    } catch {
      // Metadata server unavailable outside GCP
    }

    return { token: null, mode: 'none' };
  }

  async function resolveServerAccessToken(): Promise<string | null> {
    const resolved = await resolveServerAccessTokenWithMode();
    return resolved.token;
  }

  async function logFirestoreHttpFailure(step: string, res: Response): Promise<void> {
    const body = await res.text().catch(() => '');
    const summary = body.replace(/\s+/g, ' ').slice(0, 200);
    console.warn(`[firestoreAiQuota] ${step} returned HTTP ${res.status}${summary ? `: ${summary}` : ''}`);
  }

  function hasConfiguredServerCredentials(): boolean {
    return Boolean(config.getServerAuthToken || loadServiceAccountFromEnv());
  }

  async function resolvePrimaryBearerTokens(ctx: PersistentAiQuotaContext): Promise<{
    primary: string[];
    allowAdcFallback: boolean;
  }> {
    const idTok = (ctx.idToken || '').trim();
    const isEmulator = Boolean((process.env.FIRESTORE_EMULATOR_HOST || '').trim());

    if (isEmulator) {
      const list = idTok ? [idTok, 'owner'] : ['owner'];
      return { primary: list, allowAdcFallback: false };
    }

    if (hasConfiguredServerCredentials()) {
      const serverTok = await resolveServerAccessToken();
      const list = Array.from(new Set([serverTok, idTok].filter((t): t is string => Boolean(t && t.trim()))));
      return { primary: list, allowAdcFallback: false };
    }

    if (idTok) {
      return { primary: [idTok], allowAdcFallback: true };
    }

    const serverTok = await resolveServerAccessToken();
    return { primary: serverTok ? [serverTok] : [], allowAdcFallback: false };
  }

  async function runFirestoreAtomicConsume(
    uid: string,
    bearerToken: string,
    nowMs: number
  ): Promise<PersistentDailyAiCapCheck | null> {
    const base = dbDocumentsBase();
    const docName = docRelativePath(uid);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken}`,
    };

    const day = getLocalDateKey(nowMs, timeZone);
    const nowIso = new Date(nowMs).toISOString();

    // Retry up to 3 times on Firestore transaction contention (409 ABORTED).
    // nowMs is captured fresh at each consume() entry point; retries reuse it
    // so a single request stays in one day bucket deterministically.
    for (let attempt = 0; attempt < 3; attempt++) {
      const beginRes = await fetchFn(`${base}:beginTransaction`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ options: { readWrite: {} } }),
      });
      if (!beginRes.ok) {
        await logFirestoreHttpFailure('beginTransaction', beginRes);
        return null;
      }

      const beginJson = (await beginRes.json()) as { transaction?: string };
      const transaction = beginJson.transaction;
      if (!transaction) return null;

      // Use POST :batchGet so the base64 transaction token is passed in JSON (works on both prod Firestore & Emulator)
      const batchGetRes = await fetchFn(`${base}:batchGet`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          documents: [docName],
          transaction,
        }),
      });

      let existingDay = '';
      let existingCount = 0;

      if (batchGetRes.ok) {
        const rows = (await batchGetRes.json()) as Array<{
          found?: FirestoreDocumentResponse;
          missing?: string;
        }>;
        const foundDoc = Array.isArray(rows) ? rows.find((r) => r.found)?.found : undefined;
        if (foundDoc) {
          existingDay = foundDoc.fields?.dateLocal?.stringValue ?? '';
          const rawCount = foundDoc.fields?.count?.integerValue;
          existingCount = rawCount !== undefined ? Math.max(0, Number.parseInt(String(rawCount), 10) || 0) : 0;
        }
      } else {
        await logFirestoreHttpFailure('batchGet', batchGetRes);
        try {
          await fetchFn(`${base}:rollback`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ transaction }),
          });
        } catch {
          // Rollback failed — log but don't throw, original error takes precedence
        }
        return null;
      }

      // Reset cleanly when local date rolls over
      const currentCountForDay = existingDay === day ? existingCount : 0;

      if (currentCountForDay >= dailyCap) {
        try {
          await fetchFn(`${base}:rollback`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ transaction }),
          });
        } catch {
          // Rollback failed — log but don't throw, original error takes precedence
        }
        readThroughCache = { dateLocal: day, usedToday: currentCountForDay };
        return {
          allowed: false,
          usedToday: currentCountForDay,
          dailyCap,
          budgetAlertTriggered: true,
          dateLocal: day,
          source: 'firestore',
        };
      }

      const nextCount = currentCountForDay + 1;
      const commitRes = await fetchFn(`${base}:commit`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          transaction,
          writes: [
            {
              update: {
                name: docName,
                fields: {
                  ownerId: { stringValue: uid },
                  dateLocal: { stringValue: day },
                  count: { integerValue: String(nextCount) },
                  updatedAtUtc: { stringValue: nowIso },
                  schemaVersion: { integerValue: '1' },
                },
              },
            },
          ],
        }),
      });

      if (commitRes.ok) {
        readThroughCache = { dateLocal: day, usedToday: nextCount };
        return {
          allowed: true,
          usedToday: nextCount,
          dailyCap,
          budgetAlertTriggered: nextCount / dailyCap >= alertRatio,
          dateLocal: day,
          source: 'firestore',
        };
      }

      if (commitRes.status === 409) {
        // Contention — retry transaction
        continue;
      }

      await logFirestoreHttpFailure('commit', commitRes);
      return null;
    }

    return null;
  }

  async function runFirestoreRead(
    uid: string,
    bearerToken: string,
    day: string
  ): Promise<{ usedToday: number } | null> {
    const base = dbDocumentsBase();
    const getUrl = `${base}/users/${encodeURIComponent(uid)}/settings/aiDailyQuota`;
    const res = await fetchFn(getUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    if (res.status === 404) return { usedToday: 0 };
    if (!res.ok) return null;
    const docJson = (await res.json()) as FirestoreDocumentResponse;
    const existingDay = docJson.fields?.dateLocal?.stringValue ?? '';
    const rawCount = docJson.fields?.count?.integerValue;
    const existingCount = rawCount !== undefined ? Math.max(0, Number.parseInt(String(rawCount), 10) || 0) : 0;
    return { usedToday: existingDay === day ? existingCount : 0 };
  }

  return {
    async consume(
      ctx: PersistentAiQuotaContext = {},
      nowMs = Date.now()
    ): Promise<PersistentDailyAiCapCheck> {
      const day = getLocalDateKey(nowMs, timeZone);
      const nowIso = new Date(nowMs).toISOString();
      const uid = resolveOwnerUid(ctx);
      const { primary, allowAdcFallback } = await resolvePrimaryBearerTokens(ctx);
      const tried = new Set<string>();

      for (const token of primary) {
        tried.add(token);
        try {
          const fsResult = await runFirestoreAtomicConsume(uid, token, nowMs);
          if (fsResult) return fsResult;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[firestoreAiQuota] transaction exception: ${msg}`);
        }
      }

      if (allowAdcFallback) {
        const adcToken = await resolveServerAccessToken();
        if (adcToken && !tried.has(adcToken)) {
          tried.add(adcToken);
          try {
            const fsResult = await runFirestoreAtomicConsume(uid, adcToken, nowMs);
            if (fsResult) return fsResult;
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[firestoreAiQuota] ADC fallback exception: ${msg}`);
          }
        }
      }

      const cachedCount = readThroughCache && readThroughCache.dateLocal === day ? readThroughCache.usedToday : 0;
      if (tried.size === 0) {
        return {
          allowed: false,
          usedToday: cachedCount,
          dailyCap,
          budgetAlertTriggered: cachedCount / dailyCap >= alertRatio,
          dateLocal: day,
          source: 'firestore_unavailable',
          errorReason:
            'Firestore credentials unavailable for server-side daily AI cap verification. Configure GCP ADC or FIREBASE_SERVICE_ACCOUNT_JSON (and ALLOWED_USER_UID) for Shortcut-only calls.',
        };
      }

      return {
        allowed: false,
        usedToday: cachedCount,
        dailyCap,
        budgetAlertTriggered: cachedCount / dailyCap >= alertRatio,
        dateLocal: day,
        source: 'firestore_unavailable',
        errorReason: 'Could not commit daily AI cap transaction in Firestore. Request blocked to protect cap.',
      };
    },

    async getStatus(
      ctx: PersistentAiQuotaContext = {},
      nowMs = Date.now()
    ): Promise<Omit<PersistentDailyAiCapCheck, 'allowed'>> {
      const day = getLocalDateKey(nowMs, timeZone);
      const uid = resolveOwnerUid(ctx);
      const { primary, allowAdcFallback } = await resolvePrimaryBearerTokens(ctx);
      const tried = new Set<string>();

      for (const token of primary) {
        tried.add(token);
        try {
          const fsRead = await runFirestoreRead(uid, token, day);
          if (fsRead) {
            readThroughCache = { dateLocal: day, usedToday: fsRead.usedToday };
            return {
              usedToday: fsRead.usedToday,
              dailyCap,
              budgetAlertTriggered: fsRead.usedToday / dailyCap >= alertRatio,
              dateLocal: day,
              source: 'firestore',
            };
          }
        } catch {
          // Try fallback credential or read-through cache
        }
      }

      if (allowAdcFallback) {
        const adcToken = await resolveServerAccessToken();
        if (adcToken && !tried.has(adcToken)) {
          try {
            const fsRead = await runFirestoreRead(uid, adcToken, day);
            if (fsRead) {
              readThroughCache = { dateLocal: day, usedToday: fsRead.usedToday };
              return {
                usedToday: fsRead.usedToday,
                dailyCap,
                budgetAlertTriggered: fsRead.usedToday / dailyCap >= alertRatio,
                dateLocal: day,
                source: 'firestore',
              };
            }
          } catch {
            // Fall through to read-through cache for status display only
          }
        }
      }

      const cachedCount = readThroughCache && readThroughCache.dateLocal === day ? readThroughCache.usedToday : 0;
      return {
        usedToday: cachedCount,
        dailyCap,
        budgetAlertTriggered: cachedCount / dailyCap >= alertRatio,
        dateLocal: day,
        source: readThroughCache ? 'firestore_cache' : 'firestore_unavailable',
      };
    },

    async checkHealth(ctx: PersistentAiQuotaContext = {}): Promise<FirestoreQuotaHealth> {
      const uid = resolveOwnerUid(ctx);
      const ownerUidPinned = Boolean((config.defaultOwnerUid || '').trim());
      const { token, mode } = await resolveServerAccessTokenWithMode();

      if (!token) {
        return {
          inAppAuthMode: 'firebase_id_token',
          serverAuthMode: 'none',
          shortcutFirestoreReady: false,
          ownerUidPinned,
          probeStatus: 'no_credentials',
          detail: `In-app AI calls use your Firebase ID token. Shortcut-only calls lack server Firestore credentials (set FIREBASE_SERVICE_ACCOUNT_JSON + ALLOWED_USER_UID for project ${config.projectId}).`,
        };
      }

      const base = dbDocumentsBase();
      const getUrl = `${base}/users/${encodeURIComponent(uid)}/settings/aiDailyQuota`;
      try {
        const res = await fetchFn(getUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok || res.status === 404) {
          return {
            inAppAuthMode: 'firebase_id_token',
            serverAuthMode: mode,
            shortcutFirestoreReady: true,
            ownerUidPinned,
            probeStatus: 'ok',
            detail: ownerUidPinned
              ? `Firestore quota verified via ${mode} (in-app uses Firebase ID token; Shortcut webhook ready).`
              : `Firestore quota reachable via ${mode}, but ALLOWED_USER_UID is not pinned yet (set it in env so Shortcut calls share your exact owner doc).`,
          };
        }
        if (res.status === 401 || res.status === 403) {
          return {
            inAppAuthMode: 'firebase_id_token',
            serverAuthMode: mode,
            shortcutFirestoreReady: false,
            ownerUidPinned,
            probeStatus: 'permission_denied',
            detail: `Server ${mode} token was rejected by Firestore (${res.status}). Add FIREBASE_SERVICE_ACCOUNT_JSON with Cloud Datastore User role on ${config.projectId} (or grant roles/datastore.user to the Cloud Run service account) so Shortcut-only AI calls are not blocked.`,
          };
        }
        return {
          inAppAuthMode: 'firebase_id_token',
          serverAuthMode: mode,
          shortcutFirestoreReady: false,
          ownerUidPinned,
          probeStatus: 'unreachable',
          detail: `Firestore probe via ${mode} returned HTTP ${res.status}. Shortcut-only AI calls fail closed until Firestore responds.`,
        };
      } catch {
        return {
          inAppAuthMode: 'firebase_id_token',
          serverAuthMode: mode,
          shortcutFirestoreReady: false,
          ownerUidPinned,
          probeStatus: 'unreachable',
          detail: `Firestore probe via ${mode} failed to connect. Shortcut-only AI calls fail closed when offline.`,
        };
      }
    },
  };
}
