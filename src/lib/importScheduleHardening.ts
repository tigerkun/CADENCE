import crypto from 'node:crypto';
import { z } from 'zod';
import { isValidCalendarDate, isValidTimeLocal } from './dates';

/**
 * D6: Server-side hardening helpers for `POST /api/ai/import-schedule`.
 *
 * Enforces:
 * 1. Verified Firebase ID token authentication (RSA-SHA256 signature + iss/aud/exp/sub).
 * 2. Strict MIME allowlist, decoded byte size cap (5 MB), and PDF page-count cap (10 pages).
 * 3. Per-user sliding-window rate limiting keyed strictly by authenticated `uid`.
 * 4. Strict JSON-schema validation & control-char sanitization so prompt-injected fields,
 *    actions, or tool calls are discarded and untrusted text can only ever become plain text.
 */

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB decoded binary limit
export const MAX_IMPORT_BASE64_CHARS = Math.ceil((MAX_IMPORT_BYTES * 4) / 3) + 64;
export const MAX_PDF_PAGES = 10;

export const ALLOWED_IMPORT_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
]);

export type ImportKind = 'timetable' | 'mess' | 'academic_calendar' | 'vtop_timetable';

// ---------------- 1. Firebase ID Token Verification ----------------

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: { certs: Record<string, string>; expiresAtMs: number } | null = null;

async function fetchGooglePublicCerts(nowMs: number): Promise<Record<string, string>> {
  if (cachedCerts && nowMs < cachedCerts.expiresAtMs) {
    return cachedCerts.certs;
  }
  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public certs (${res.status}).`);
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.min(86400, Math.max(60, Number(maxAgeMatch[1]))) : 3600;
  const certs = (await res.json()) as Record<string, string>;
  cachedCerts = { certs, expiresAtMs: nowMs + ttlSec * 1000 };
  return certs;
}

export interface VerifiedAuthResult {
  ok: true;
  uid: string;
  email?: string;
}

export interface FailedAuthResult {
  ok: false;
  status: number;
  error: string;
}

export async function verifyFirebaseIdTokenStrict(
  rawToken: string | undefined,
  expectedProjectId: string,
  options?: {
    certFetcher?: (nowMs: number) => Promise<Record<string, string>>;
    nowMs?: number;
  }
): Promise<VerifiedAuthResult | FailedAuthResult> {
  if (!rawToken || typeof rawToken !== 'string') {
    return { ok: false, status: 401, error: 'Authentication required. Sign in with Google to import files.' };
  }

  const token = rawToken.startsWith('Bearer ') ? rawToken.slice(7).trim() : rawToken.trim();
  const segments = token.split('.');
  if (segments.length !== 3) {
    return { ok: false, status: 401, error: 'Malformed authentication token.' };
  }

  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string;
    sub?: string;
    user_id?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };

  try {
    header = JSON.parse(Buffer.from(segments[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8'));
  } catch {
    return { ok: false, status: 401, error: 'Unreadable authentication token.' };
  }

  if (header.alg !== 'RS256' || !header.kid) {
    return { ok: false, status: 401, error: 'Unsupported token signing algorithm.' };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  if (payload.aud !== expectedProjectId) {
    return { ok: false, status: 401, error: 'Token audience mismatch.' };
  }
  if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) {
    return { ok: false, status: 401, error: 'Token issuer mismatch.' };
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    return { ok: false, status: 401, error: 'Authentication token expired. Please refresh your session.' };
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    return { ok: false, status: 401, error: 'Invalid token issue time.' };
  }
  const uid = payload.sub || payload.user_id;
  if (!uid || typeof uid !== 'string' || uid.length > 128) {
    return { ok: false, status: 401, error: 'Missing user identity in token.' };
  }

  try {
    const fetcher = options?.certFetcher ?? fetchGooglePublicCerts;
    const certs = await fetcher(nowMs);
    const certPem = certs[header.kid];
    if (!certPem) {
      return { ok: false, status: 401, error: 'Unknown token signing key.' };
    }

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${segments[0]}.${segments[1]}`);
    verifier.end();
    const signature = Buffer.from(segments[2], 'base64url');
    const valid = verifier.verify(certPem, signature);
    if (!valid) {
      return { ok: false, status: 401, error: 'Invalid authentication token signature.' };
    }
  } catch {
    return { ok: false, status: 401, error: 'Could not verify authentication token signature.' };
  }

  return { ok: true, uid, email: payload.email };
}

// ---------------- 2. Upload Size, MIME & PDF Page-Count Caps ----------------

/**
 * Count pages in a PDF buffer without external dependencies.
 * Checks both leaf `/Type /Page` dictionaries (excluding `/Type /Pages`) and `/Count N`
 * entries on page-tree nodes, returning the conservative maximum so compressed object
 * streams cannot under-report page count.
 */
export function countPdfPages(buffer: Buffer): number {
  if (buffer.length < 5 || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return -1;
  }
  const latin = buffer.toString('latin1');
  const leafMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  const leafCount = leafMatches ? leafMatches.length : 0;

  let maxTreeCount = 0;
  const countRegex = /\/Count\s+(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = countRegex.exec(latin)) !== null) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > maxTreeCount) {
      maxTreeCount = n;
    }
  }

  const total = Math.max(leafCount, maxTreeCount);
  return total > 0 ? total : 1;
}

function hasValidImageMagicBytes(buf: Buffer, mime: string): boolean {
  if (buf.length < 8) return false;
  if (mime === 'image/jpeg' || mime === 'image/jpg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === 'image/png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === 'image/webp') {
    return buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  }
  if (mime === 'image/heic' || mime === 'image/heif') {
    return buf.subarray(4, 8).toString('latin1') === 'ftyp';
  }
  return false;
}

export interface ValidatedUpload {
  ok: true;
  kind: ImportKind;
  mimeType: string;
  cleanBase64: string;
  byteLength: number;
  pdfPages?: number;
  /** Pasted-text payload (vtop_timetable only) — no file bytes. */
  pastedText?: string;
}

export interface RejectedUpload {
  ok: false;
  status: number;
  error: string;
}

export function validateImportUpload(body: unknown): ValidatedUpload | RejectedUpload {
  if (!body || typeof body !== 'object') {
    return { ok: false, status: 400, error: 'Invalid request body.' };
  }
  const { kind, fileBase64, mimeType, text } = body as Record<string, unknown>;
  if (kind !== 'timetable' && kind !== 'mess' && kind !== 'academic_calendar' && kind !== 'vtop_timetable') {
    return {
      ok: false,
      status: 400,
      error: 'Provide kind ("timetable" | "mess" | "academic_calendar" | "vtop_timetable").',
    };
  }
  // Pasted-text path (VTOP timetable): plain text, no file required.
  if (typeof text === 'string' && text.trim().length > 0) {
    if (kind !== 'vtop_timetable') {
      return { ok: false, status: 400, error: 'Text paste is only supported for vtop_timetable.' };
    }
    const clean = sanitizePlainText(text, 20000);
    if (clean.length < 20) {
      return { ok: false, status: 400, error: 'Pasted timetable text is too short.' };
    }
    return {
      ok: true,
      kind,
      mimeType: 'text/plain',
      cleanBase64: '',
      byteLength: clean.length,
      pastedText: clean,
    };
  }
  if (typeof fileBase64 !== 'string' || fileBase64.trim().length === 0) {
    return { ok: false, status: 400, error: 'Missing fileBase64 payload.' };
  }
  const cleanMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
  if (!ALLOWED_IMPORT_MIMES.has(cleanMime)) {
    return {
      ok: false,
      status: 400,
      error: 'Unsupported file type. Upload a JPEG, PNG, WebP, HEIC image or PDF.',
    };
  }

  const stripped = fileBase64.replace(/\s+/g, '');
  if (stripped.length > MAX_IMPORT_BASE64_CHARS) {
    return {
      ok: false,
      status: 413,
      error: `Uploaded file exceeds the ${Math.round(MAX_IMPORT_BYTES / (1024 * 1024))} MB limit.`,
    };
  }
  if (!/^[A-Za-z0-9+/]+=*$/.test(stripped)) {
    return { ok: false, status: 400, error: 'Malformed base64 file payload.' };
  }

  const buf = Buffer.from(stripped, 'base64');
  if (buf.length === 0 || buf.length > MAX_IMPORT_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `Uploaded file exceeds the ${Math.round(MAX_IMPORT_BYTES / (1024 * 1024))} MB limit.`,
    };
  }

  if (cleanMime === 'application/pdf') {
    const pages = countPdfPages(buf);
    if (pages < 1) {
      return { ok: false, status: 400, error: 'Uploaded file is not a valid PDF document.' };
    }
    if (pages > MAX_PDF_PAGES) {
      return {
        ok: false,
        status: 400,
        error: `PDF has ${pages} pages (max ${MAX_PDF_PAGES} pages allowed). Upload only the semester calendar pages.`,
      };
    }
    return {
      ok: true,
      kind,
      mimeType: cleanMime,
      cleanBase64: stripped,
      byteLength: buf.length,
      pdfPages: pages,
    };
  }

  if (!hasValidImageMagicBytes(buf, cleanMime)) {
    return { ok: false, status: 400, error: 'Uploaded image file does not match its declared MIME type.' };
  }

  return {
    ok: true,
    kind,
    mimeType: cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime,
    cleanBase64: stripped,
    byteLength: buf.length,
  };
}

// ---------------- 3. Per-User Sliding-Window Rate Limiter ----------------

export function createPerUserRateLimiter(options: {
  maxRequests: number;
  windowMs: number;
  nowFn?: () => number;
}) {
  const hitsByUid = new Map<string, number[]>();
  const nowFn = options.nowFn ?? Date.now;

  return {
    check(uid: string): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
      const now = nowFn();
      const recent = (hitsByUid.get(uid) ?? []).filter((t) => now - t < options.windowMs);
      if (recent.length >= options.maxRequests) {
        const oldest = recent[0];
        const retryAfterMs = Math.max(1000, options.windowMs - (now - oldest));
        hitsByUid.set(uid, recent);
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        };
      }
      recent.push(now);
      hitsByUid.set(uid, recent);
      return {
        allowed: true,
        remaining: Math.max(0, options.maxRequests - recent.length),
        retryAfterSeconds: 0,
      };
    },
    reset() {
      hitsByUid.clear();
    },
  };
}

// ---------------- 4. Strict Model Output Schema & Prompt-Injection Sanitization ----------------

/**
 * Strip ASCII control chars & normalize whitespace so untrusted model strings
 * can ONLY ever be rendered as plain text (never control sequences or embedded scripts).
 */
export function sanitizePlainText(raw: string, maxLen: number): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const PlainDateOrNull = z
  .string()
  .max(16)
  .nullable()
  .optional()
  .transform((v) => (v && isValidCalendarDate(v.trim()) ? v.trim() : null));

const MonthDayOrNull = z
  .string()
  .max(10)
  .nullable()
  .optional()
  .transform((v) => {
    if (!v) return null;
    const t = v.trim();
    return /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(t) ? t : null;
  });

const TimeLocalOrNull = z
  .string()
  .max(8)
  .nullable()
  .optional()
  .transform((v) => (v && isValidTimeLocal(v.trim()) ? v.trim() : null));

const ALLOWED_LOW_CONF_FIELDS = new Set([
  'title',
  'type',
  'startDate',
  'endDate',
  'startTimeLocal',
  'endTimeLocal',
  'room',
  'notes',
  'dateLocal',
  'followsDayOfWeek',
  'label',
]);

// Uses Zod's default strip behavior on objects so any injected extra fields
// (e.g. `action`, `deleteAll`, `toolCall`, `admin`, `redirectUrl`) are strictly discarded!
export const StrictAcademicCalendarEventOutputSchema = z.object({
  type: z.enum(['holiday', 'break', 'exam_week', 'exam', 'admin_deadline', 'event']),
  title: z
    .string()
    .min(1)
    .transform((s) => sanitizePlainText(s, 200))
    .refine((s) => s.length >= 1, 'Title cannot be blank'),
  startDate: PlainDateOrNull,
  endDate: PlainDateOrNull,
  startMonthDay: MonthDayOrNull,
  endMonthDay: MonthDayOrNull,
  allDay: z.boolean().default(true),
  startTimeLocal: TimeLocalOrNull,
  endTimeLocal: TimeLocalOrNull,
  room: z
    .string()
    .nullable()
    .optional()
    .transform((s) => (s ? sanitizePlainText(s, 100) || null : null)),
  notes: z
    .string()
    .nullable()
    .optional()
    .transform((s) => (s ? sanitizePlainText(s, 2000) || null : null)),
  confidence: z.enum(['high', 'low']),
  lowConfidenceFields: z
    .array(z.string().max(40))
    .max(8)
    .optional()
    .default([])
    .transform((arr) => arr.filter((f) => ALLOWED_LOW_CONF_FIELDS.has(f))),
});

export const StrictDayOrderOverrideOutputSchema = z.object({
  dateLocal: PlainDateOrNull,
  monthDay: MonthDayOrNull,
  followsDayOfWeek: z.number().int().min(0).max(6),
  label: z
    .string()
    .min(1)
    .transform((s) => sanitizePlainText(s, 100))
    .refine((s) => s.length >= 1, 'Label cannot be blank'),
  confidence: z.enum(['high', 'low']),
  lowConfidenceFields: z
    .array(z.string().max(40))
    .max(6)
    .optional()
    .default([])
    .transform((arr) => arr.filter((f) => ALLOWED_LOW_CONF_FIELDS.has(f))),
});

export const StrictAcademicCalendarOutputSchema = z.object({
  semesterStartDate: PlainDateOrNull,
  semesterEndDate: PlainDateOrNull,
  semesterStartMonthDay: MonthDayOrNull,
  semesterEndMonthDay: MonthDayOrNull,
  yearAmbiguous: z.boolean().default(false),
  detectedYears: z.array(z.number().int().min(2000).max(2100)).max(6).optional().default([]),
  yearHint: z
    .string()
    .nullable()
    .optional()
    .transform((s) => (s ? sanitizePlainText(s, 240) || null : null)),
  events: z.array(StrictAcademicCalendarEventOutputSchema).max(150).default([]),
  dayOrderOverrides: z.array(StrictDayOrderOverrideOutputSchema).max(40).default([]),
});

export type SanitizedAcademicCalendarOutput = z.infer<typeof StrictAcademicCalendarOutputSchema>;

/**
 * D6: Validate raw model JSON against the strict academic calendar schema, stripping
 * EVERY unexpected or prompt-injected field and enforcing allDay time invariants.
 */
export function validateAndSanitizeAcademicCalendarOutput(
  raw: unknown
): { ok: true; data: SanitizedAcademicCalendarOutput } | { ok: false; error: string } {
  const parsed = StrictAcademicCalendarOutputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'Academic calendar OCR output failed strict schema validation.',
    };
  }

  // Enforce C3 cross-field allDay invariant on output
  const cleanedEvents = parsed.data.events.map((ev) => ({
    ...ev,
    startTimeLocal: ev.allDay ? null : ev.startTimeLocal ?? null,
    endTimeLocal: ev.allDay ? null : ev.endTimeLocal ?? null,
  }));

  return {
    ok: true,
    data: {
      ...parsed.data,
      events: cleanedEvents,
    },
  };
}
