/**
 * Gemini model chain configuration, permanent-failure detection and the
 * fallback runner shared by every server-side AI route.
 *
 * Rules this module encodes:
 * - Model names are verified against Google's published model list; retired
 *   names (any `gemini-2.5-*`) must never appear in the defaults.
 * - A model that reports NOT_FOUND / 404 / "no longer available" is
 *   PERMANENTLY unavailable: it is remembered for the process lifetime and
 *   skipped without retry on every later call.
 * - 503/429/timeout stay transient: retry the next model in the chain.
 * - The daily AI cap is consumed once per API request (before the chain
 *   runs), so skipping a dead model never multiplies cap usage.
 */

export type GeminiModelRole = 'text' | 'vision' | 'transcribe';

export interface GeminiModelChains {
  text: string[];
  vision: string[];
  transcribe: string[];
}

// Verified against https://ai.google.dev/gemini-api/docs/models (Dec 2026).
const DEFAULT_TEXT_PRIMARY = 'gemini-3.5-flash-lite';
const DEFAULT_TEXT_FALLBACKS = [
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-4-hydrogen',
];
const DEFAULT_VISION_PRIMARY = 'gemini-4-hydrogen';
const DEFAULT_VISION_FALLBACKS = ['gemini-4-neon', 'gemini-3.8-flash', 'gemini-3.6-flash'];
const DEFAULT_TRANSCRIBE_PRIMARY = 'gemini-3.5-transcribe';
const DEFAULT_TRANSCRIBE_FALLBACKS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];

const MAX_CHAIN_LENGTH = 8;

function cleanList(values: Array<string | undefined>): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const v = (raw ?? '').trim();
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= MAX_CHAIN_LENGTH) break;
  }
  return out;
}

/**
 * Builds the three role chains from environment overrides.
 * - GEMINI_TEXT_MODEL / GEMINI_VISION_MODEL / GEMINI_TRANSCRIBE_MODEL set the
 *   primary (first) model for their role.
 * - GEMINI_MODEL_CHAIN (comma-separated) fully overrides the TEXT chain.
 */
export function buildModelChains(
  env: Record<string, string | undefined> = {}
): GeminiModelChains {
  const chainOverride = (env.GEMINI_MODEL_CHAIN ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const text =
    chainOverride.length > 0
      ? cleanList(chainOverride)
      : cleanList([
          env.GEMINI_TEXT_MODEL || DEFAULT_TEXT_PRIMARY,
          ...DEFAULT_TEXT_FALLBACKS,
        ]);

  const vision = cleanList([
    env.GEMINI_VISION_MODEL || DEFAULT_VISION_PRIMARY,
    ...DEFAULT_VISION_FALLBACKS,
  ]);

  const transcribe = cleanList([
    env.GEMINI_TRANSCRIBE_MODEL || DEFAULT_TRANSCRIBE_PRIMARY,
    ...DEFAULT_TRANSCRIBE_FALLBACKS,
  ]);

  return { text, vision, transcribe };
}

/** True when the model itself is gone (retired/unknown) — never retry it. */
export function isPermanentModelError(message: string): boolean {
  return (
    /no longer available/i.test(message) ||
    /NOT_FOUND/.test(message) ||
    /\b404\b/.test(message) ||
    /is not found/i.test(message)
  );
}

/** Plain-language one-line summary of a model error (no raw JSON dump). */
export function summarizeModelError(err: unknown, maxLen = 180): string {
  let msg = err instanceof Error ? err.message : String(err);
  const trimmed = msg.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string }; message?: string };
      msg = parsed?.error?.message || parsed?.message || msg;
    } catch {
      /* keep raw message */
    }
  }
  return msg.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/** Best-effort HTTP status extraction from SDK/Google API error shapes. */
export function extractHttpStatus(err: unknown): number | null {
  const e = (err ?? {}) as Record<string, unknown>;
  const nested = (e.error ?? {}) as Record<string, unknown>;
  const response = (e.response ?? {}) as Record<string, unknown>;
  for (const c of [e.status, e.statusCode, e.code, nested.code, response.status]) {
    const n = typeof c === 'number' ? c : typeof c === 'string' ? Number(c) : Number.NaN;
    if (Number.isInteger(n) && n >= 100 && n <= 599) return n;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const jsonCode = msg.match(/"code"\s*:\s*(\d{3})/);
  if (jsonCode) {
    const n = Number(jsonCode[1]);
    if (n >= 100 && n <= 599) return n;
  }
  const httpMatch = msg.match(/\b(?:HTTP|status(?: code)?)\s*[:=]?\s*([45]\d{2})\b/i);
  if (httpMatch) return Number(httpMatch[1]);
  return null;
}

/** Why and when a model entered the process-lifetime dead set. */
export interface DeadModelRecord {
  reason: string;
  markedAtUtc: string;
}

/** One generateContent attempt recorded during a chain run (diagnostics). */
export interface ModelChainAttempt {
  model: string;
  ok: boolean;
  httpStatus: number | null;
  error: string | null;
}

export interface AvailableModelInfo {
  /** Model id without the `models/` prefix. */
  name: string;
  displayName: string | null;
  /** supportedGenerationMethods from the ListModels API (e.g. generateContent). */
  methods: string[];
}

const LIST_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const LIST_MODELS_MAX_PAGES = 5;

/**
 * Lists models visible to this API key via the public ListModels REST endpoint.
 * Server-side only — the key travels in the x-goog-api-key header and is never
 * returned. This is a metadata call, not a generation, so it does not consume
 * the daily AI call cap.
 */
export async function listAvailableModels(
  apiKey: string,
  fetchImpl: typeof fetch = fetch
): Promise<AvailableModelInfo[]> {
  const out: AvailableModelInfo[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < LIST_MODELS_MAX_PAGES; page += 1) {
    const url = new URL(LIST_MODELS_URL);
    url.searchParams.set('pageSize', '200');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const res = await fetchImpl(url.toString(), {
      headers: { 'x-goog-api-key': apiKey },
    });
    if (!res.ok) {
      throw new Error(`ListModels request failed with HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      models?: Array<{
        name?: string;
        displayName?: string;
        supportedGenerationMethods?: string[];
      }>;
      nextPageToken?: string;
    };
    for (const m of json.models ?? []) {
      const name = (m.name ?? '').replace(/^models\//, '');
      if (!name) continue;
      out.push({
        name,
        displayName: m.displayName ?? null,
        methods: Array.isArray(m.supportedGenerationMethods)
          ? m.supportedGenerationMethods.filter((x): x is string => typeof x === 'string')
          : [],
      });
    }
    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

let cachedSilentWav: string | null = null;

/**
 * Minimal valid 8kHz/16-bit/mono WAV (~0.1s of silence). Used to probe
 * transcribe/audio-only models: a text-only prompt can be rejected by models
 * that only accept audio input, producing a false "unavailable" verdict.
 */
export function tinySilentWavBase64(): string {
  if (cachedSilentWav) return cachedSilentWav;
  const sampleRate = 8000;
  const sampleCount = 800; // 0.1s
  const dataSize = sampleCount * 2; // 16-bit mono
  const buf = new Uint8Array(44 + dataSize);
  const dv = new DataView(buf.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) buf[off + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true); // PCM fmt chunk size
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true); // byte rate
  dv.setUint16(32, 2, true); // block align
  dv.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  dv.setUint32(40, dataSize, true);
  // Sample bytes stay zero = silence.
  let bin = '';
  for (let i = 0; i < buf.length; i += 8192) {
    bin += String.fromCharCode(...buf.subarray(i, i + 8192));
  }
  cachedSilentWav = btoa(bin);
  return cachedSilentWav;
}

/** Detects whether a generateContent `contents` payload carries inline media. */
export function requestHasInlineMedia(contents: unknown): boolean {
  if (!contents || typeof contents !== 'object') return false;
  const parts = (contents as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) return false;
  return parts.some(
    (p) =>
      p !== null &&
      typeof p === 'object' &&
      'inlineData' in (p as Record<string, unknown>)
  );
}

export interface ModelChainRunOptions<R, P> {
  models: string[];
  /** Process-lifetime set of models already proven permanently unavailable. */
  deadModels?: Set<string>;
  /**
   * Optional parallel record of why/when each model entered `deadModels`.
   * Populated by runModelChain at the same moment it adds to `deadModels`.
   */
  deadModelDetails?: Map<string, DeadModelRecord>;
  /** Optional per-attempt observer for diagnostics (never receives secrets). */
  onAttempt?: (attempt: ModelChainAttempt) => void;
  /** Calls the provider for one model; must reject on failure. */
  generate: (model: string, params: P) => Promise<R>;
  params: P;
  timeoutMs: number;
  label: string;
  /** Delay between transient fallbacks (tests can pass 0). */
  retryDelayMs?: number;
}

export interface ModelChainRunResult<R> {
  response: R;
  model: string;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/**
 * Walks `models` in order, skipping permanently dead ones. Permanent failures
 * are recorded into `deadModels` and never retried; transient failures move to
 * the next model. Throws a plain-language Error when every candidate fails.
 */
export async function runModelChain<R, P>(
  opts: ModelChainRunOptions<R, P>
): Promise<ModelChainRunResult<R>> {
  const { models, deadModels, deadModelDetails, onAttempt, generate, params, timeoutMs, label } = opts;
  const retryDelayMs = opts.retryDelayMs ?? 250;
  const candidates = models.filter((m) => !deadModels?.has(m));

  if (candidates.length === 0) {
    throw new Error(
      `All configured Gemini ${label} models are unavailable (retired or previously failed permanently). Update GEMINI_*_MODEL env vars.`
    );
  }

  let lastModel = candidates[candidates.length - 1];
  let lastReason = 'unknown error';
  const skipped: string[] = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const model = candidates[i];
    lastModel = model;
    try {
      const response = await withTimeout(
        generate(model, params),
        timeoutMs,
        `${label} "${model}"`
      );
      onAttempt?.({ model, ok: true, httpStatus: null, error: null });
      return { response, model };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const reason = summarizeModelError(err);
      const httpStatus = extractHttpStatus(err);
      onAttempt?.({ model, ok: false, httpStatus, error: reason });
      if (isPermanentModelError(msg)) {
        deadModels?.add(model);
        deadModelDetails?.set(model, {
          reason,
          markedAtUtc: new Date().toISOString(),
        });
        skipped.push(`${model} (retired/unavailable)`);
        console.warn?.(`[ai] ${label} model "${model}" permanently unavailable, skipping: ${reason}`);
        lastReason = reason;
        continue;
      }
      lastReason = reason;
      if (i === candidates.length - 1) break;
      console.warn?.(
        `[ai] ${label} "${model}" failed transiently (${lastReason.slice(0, 120)}), trying next model`
      );
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  const suffix = skipped.length > 0 ? ` Skipped dead models: ${skipped.join(', ')}.` : '';
  throw new Error(
    `Gemini ${label} failed on every available model (last tried "${lastModel}": ${lastReason}).${suffix}`
  );
}
