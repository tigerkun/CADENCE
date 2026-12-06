import crypto from 'node:crypto';
import fs from 'node:fs';
import type { ServerFirestoreAuthMode } from './backgroundAlertsTypes';

export interface ServerFirestoreAuthDiagnostic {
  reachable: boolean;
  authMode: ServerFirestoreAuthMode;
  summary: string;
  error: string | null;
}

export interface ServerDocStore {
  getDoc<T>(docPath: string): Promise<T | null>;
  setDoc<T>(docPath: string, data: T): Promise<void>;
  deleteDoc(docPath: string): Promise<void>;
  checkReachable(): Promise<boolean>;
  diagnoseAuth(): Promise<ServerFirestoreAuthDiagnostic>;
}

export interface CountingServerDocStore extends ServerDocStore {
  getReadCount(): number;
  getWriteCount(): number;
  resetCounts(): void;
  dump(): Record<string, unknown>;
}

/**
 * In-memory mock store with exact read/write counting for unit tests (asserting <= 5 reads/tick).
 */
export function createCountingMemoryDocStore(
  initial: Record<string, unknown> = {}
): CountingServerDocStore {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(initial)) {
    map.set(k, JSON.stringify(v));
  }
  let reads = 0;
  let writes = 0;
  return {
    async getDoc<T>(docPath: string): Promise<T | null> {
      reads += 1;
      const raw = map.get(docPath);
      return raw ? (JSON.parse(raw) as T) : null;
    },
    async setDoc<T>(docPath: string, data: T): Promise<void> {
      writes += 1;
      map.set(docPath, JSON.stringify(data));
    },
    async deleteDoc(docPath: string): Promise<void> {
      writes += 1;
      map.delete(docPath);
    },
    async checkReachable(): Promise<boolean> {
      return true;
    },
    async diagnoseAuth(): Promise<ServerFirestoreAuthDiagnostic> {
      return {
        reachable: true,
        authMode: 'emulator',
        summary: 'In-memory test store active.',
        error: null,
      };
    },
    getReadCount: () => reads,
    getWriteCount: () => writes,
    resetCounts: () => {
      reads = 0;
      writes = 0;
    },
    dump: () => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of map.entries()) out[k] = JSON.parse(v);
      return out;
    },
  };
}

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const DATASTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function loadServiceAccount(): { key: ServiceAccountKey | null; parseError?: string } {
  const inline = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (inline) {
    try {
      const p = JSON.parse(inline) as Partial<ServiceAccountKey>;
      if (p.client_email && p.private_key) {
        return {
          key: {
            client_email: p.client_email,
            private_key: p.private_key,
            token_uri: p.token_uri || 'https://oauth2.googleapis.com/token',
          },
        };
      }
      return {
        key: null,
        parseError: 'FIREBASE_SERVICE_ACCOUNT_JSON is missing client_email or private_key.',
      };
    } catch {
      return {
        key: null,
        parseError: 'FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.',
      };
    }
  }
  const filePath = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (filePath) {
    if (!fs.existsSync(filePath)) {
      return {
        key: null,
        parseError: 'GOOGLE_APPLICATION_CREDENTIALS file path does not exist on the server.',
      };
    }
    try {
      const p = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<ServiceAccountKey>;
      if (p.client_email && p.private_key) {
        return {
          key: {
            client_email: p.client_email,
            private_key: p.private_key,
            token_uri: p.token_uri || 'https://oauth2.googleapis.com/token',
          },
        };
      }
      return {
        key: null,
        parseError: 'GOOGLE_APPLICATION_CREDENTIALS JSON is missing client_email or private_key.',
      };
    } catch {
      return {
        key: null,
        parseError: 'GOOGLE_APPLICATION_CREDENTIALS file is not valid JSON.',
      };
    }
  }
  return { key: null };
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

/**
 * Server-side Firestore REST v1 store for `/serverOnly/{uid}/docs/*`.
 *
 * Production cron authentication order (explicit, never silent):
 *  1. `FIREBASE_SERVICE_ACCOUNT_JSON` (inline JSON) or `GOOGLE_APPLICATION_CREDENTIALS` (JSON file)
 *     -> exchanges a signed RS256 JWT for an OAuth2 access token (`datastore` scope).
 *  2. GCP / Cloud Run Application Default Credentials (ADC) via the GCE Metadata Server
 *     (`http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token`).
 *  3. If neither is available, throws / reports a clear `missing` credential error in Deployment Check
 *     and `/api/cron/tick` (HTTP 503).
 */
export function createFirestoreServerDocStore(config: {
  projectId: string;
  databaseId?: string;
  firestoreBaseUrl?: string;
  fetchImpl?: typeof fetch;
  getBearerToken?: () => Promise<string | null>;
}): ServerDocStore {
  const fetchFn = config.fetchImpl ?? fetch;
  const databaseId = (config.databaseId || '(default)').trim();
  let cachedToken: { token: string; mode: ServerFirestoreAuthMode; expiresAtMs: number } | null =
    null;

  const docUrl = (docPath: string) => {
    const origin = resolveFirestoreOrigin(config.firestoreBaseUrl);
    const clean = docPath.replace(/^\/+/, '');
    return `${origin}/v1/projects/${config.projectId}/databases/${databaseId}/documents/${clean}`;
  };

  async function resolveTokenDetailed(): Promise<{
    token: string | null;
    mode: ServerFirestoreAuthMode;
    error: string | null;
  }> {
    if (config.getBearerToken) {
      const t = await config.getBearerToken();
      return {
        token: t,
        mode: t ? 'service_account_json' : 'missing',
        error: t ? null : 'Custom server token provider returned no token.',
      };
    }
    if ((process.env.FIRESTORE_EMULATOR_HOST || '').trim()) {
      return { token: 'owner', mode: 'emulator', error: null };
    }
    const now = Date.now();
    if (cachedToken && cachedToken.expiresAtMs > now + 60_000) {
      return { token: cachedToken.token, mode: cachedToken.mode, error: null };
    }

    const saAttempt = loadServiceAccount();
    let saFailure: string | null = saAttempt.parseError ?? null;

    if (saAttempt.key) {
      const sa = saAttempt.key;
      try {
        const iat = Math.floor(now / 1000);
        const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
        const claim = base64Url(
          JSON.stringify({
            iss: sa.client_email,
            scope: DATASTORE_SCOPE,
            aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
            exp: iat + 3600,
            iat,
          })
        );
        const signingInput = `${header}.${claim}`;
        const signer = crypto.createSign('RSA-SHA256');
        signer.update(signingInput);
        const sig = base64Url(signer.sign(sa.private_key));
        const res = await fetchFn(sa.token_uri || 'https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: `${signingInput}.${sig}`,
          }).toString(),
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; expires_in?: number };
          if (j.access_token) {
            cachedToken = {
              token: j.access_token,
              mode: 'service_account_json',
              expiresAtMs: now + (j.expires_in ?? 3500) * 1000,
            };
            return { token: j.access_token, mode: 'service_account_json', error: null };
          }
        }
        saFailure = `Service account JWT exchange failed (HTTP ${res.status}).`;
      } catch (err) {
        saFailure = `Service account auth failed: ${err instanceof Error ? err.message : 'unknown error'}.`;
      }
    }

    // Fallback: Cloud Run / GCP Application Default Credentials via Metadata Server
    try {
      const res = await fetchFn(
        'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
        {
          headers: { 'Metadata-Flavor': 'Google' },
          signal: AbortSignal.timeout(1500),
        }
      );
      if (res.ok) {
        const j = (await res.json()) as { access_token?: string; expires_in?: number };
        if (j.access_token) {
          cachedToken = {
            token: j.access_token,
            mode: 'adc_metadata',
            expiresAtMs: now + (j.expires_in ?? 3500) * 1000,
          };
          return { token: j.access_token, mode: 'adc_metadata', error: null };
        }
      }
    } catch {
      // Metadata server unavailable outside GCP/Cloud Run
    }

    return {
      token: null,
      mode: 'missing',
      error:
        saFailure ||
        'No production Firestore server credentials found (neither Cloud Run ADC metadata server nor FIREBASE_SERVICE_ACCOUNT_JSON / GOOGLE_APPLICATION_CREDENTIALS).',
    };
  }

  return {
    async getDoc<T>(docPath: string): Promise<T | null> {
      const auth = await resolveTokenDetailed();
      if (!auth.token) {
        throw new Error(auth.error || 'Server Firestore credentials unavailable.');
      }
      const res = await fetchFn(docUrl(docPath), {
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`Firestore getDoc failed (HTTP ${res.status})`);
      }
      const doc = (await res.json()) as {
        fields?: { payloadJson?: { stringValue?: string } };
      };
      const raw = doc.fields?.payloadJson?.stringValue;
      return raw ? (JSON.parse(raw) as T) : null;
    },

    async setDoc<T>(docPath: string, data: T): Promise<void> {
      const auth = await resolveTokenDetailed();
      if (!auth.token) {
        throw new Error(auth.error || 'Server Firestore credentials unavailable.');
      }
      const res = await fetchFn(docUrl(docPath), {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fields: {
            payloadJson: { stringValue: JSON.stringify(data) },
            updatedAtUtc: { stringValue: new Date().toISOString() },
          },
        }),
      });
      if (!res.ok) {
        throw new Error(`Firestore setDoc failed (HTTP ${res.status})`);
      }
    },

    async deleteDoc(docPath: string): Promise<void> {
      const auth = await resolveTokenDetailed();
      if (!auth.token) {
        throw new Error(auth.error || 'Server Firestore credentials unavailable.');
      }
      const res = await fetchFn(docUrl(docPath), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      if (res.status === 404) return;
      if (!res.ok) {
        throw new Error(`Firestore deleteDoc failed (HTTP ${res.status})`);
      }
    },

    async diagnoseAuth(): Promise<ServerFirestoreAuthDiagnostic> {
      const auth = await resolveTokenDetailed();
      if (!auth.token) {
        return {
          reachable: false,
          authMode: 'missing',
          summary: 'Missing server Firestore credentials for /api/cron/tick.',
          error:
            auth.error ||
            'Cloud Run ADC and FIREBASE_SERVICE_ACCOUNT_JSON are both unavailable. See docs/BACKGROUND_ALERTS_SETUP.md.',
        };
      }
      try {
        const res = await fetchFn(docUrl('serverOnly/_health/docs/probe'), {
          headers: { Authorization: `Bearer ${auth.token}` },
          signal: AbortSignal.timeout(2500),
        });
        if (res.ok || res.status === 404) {
          const modeLabel =
            auth.mode === 'service_account_json'
              ? 'Service Account JSON (FIREBASE_SERVICE_ACCOUNT_JSON / GOOGLE_APPLICATION_CREDENTIALS)'
              : auth.mode === 'adc_metadata'
              ? 'Cloud Run Application Default Credentials (GCP Metadata Server)'
              : 'Firestore Emulator';
          return {
            reachable: true,
            authMode: auth.mode,
            summary: `Authenticated via ${modeLabel}.`,
            error: null,
          };
        }
        if (res.status === 403 || res.status === 401) {
          return {
            reachable: false,
            authMode: auth.mode,
            summary: `Firestore rejected server credentials (HTTP ${res.status}).`,
            error:
              'Server token was obtained, but Firestore returned HTTP 401/403. Ensure the runtime service account has Firestore access (or supply a Firebase Service Account JSON key). See docs/BACKGROUND_ALERTS_SETUP.md.',
          };
        }
        return {
          reachable: false,
          authMode: auth.mode,
          summary: `Firestore probe returned HTTP ${res.status}.`,
          error: `Unexpected Firestore response (HTTP ${res.status}) while probing /serverOnly.`,
        };
      } catch (err) {
        return {
          reachable: false,
          authMode: auth.mode,
          summary: 'Could not connect to Firestore REST API from server.',
          error: err instanceof Error ? err.message : 'Network error reaching Firestore.',
        };
      }
    },

    async checkReachable(): Promise<boolean> {
      const diag = await this.diagnoseAuth();
      return diag.reachable;
    },
  };
}

/**
 * Canonical server-only Firestore paths (4 segments each: collection/doc/collection/doc).
 * All paths live under `/serverOnly/**`, which firestore.rules explicitly denies to client SDKs.
 * S7-lite stores ONLY alertState, reminderPlan, and pushSubscriptions (no Google tokens).
 */
export function serverOnlyPaths(uid: string) {
  const safeUid = uid.replace(/[^a-zA-Z0-9_-]/g, '_');
  return {
    alertState: `serverOnly/${safeUid}/docs/alertState`,
    reminderPlan: `serverOnly/${safeUid}/docs/reminderPlan`,
    pushSubscriptions: `serverOnly/${safeUid}/docs/pushSubscriptions`,
  };
}
