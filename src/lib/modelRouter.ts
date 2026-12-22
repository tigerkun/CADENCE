import { consultantCache, classifyCache, sha1Like } from './aiCache';

export type AiTask = 'extract' | 'consultant' | 'classify';

export interface GenerateTextOptions {
  task: AiTask;
  systemPrompt: string;
  userPrompt: string;
  /** Cache key override; defaults to a hash of the full prompt. */
  cacheKey?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface GenerateTextResult {
  text: string;
  model: string;
  provider: 'gemini' | 'grok' | 'groq' | 'none' | 'cache';
  cached: boolean;
}

const EMPTY: GenerateTextResult = { text: '', model: '', provider: 'none', cached: false };

/**
 * Generate text through the server-side model router (POST /api/ai/consultant).
 *
 * Provider keys (XAI/GROQ/GEMINI) live only on the server — the client bundle
 * cannot and must not hold them, so routing decisions happen in server.ts.
 * This wrapper adds a per-device cache on top and NEVER throws: any failure
 * (offline, 401, 502, network) resolves to an empty result so callers can fall
 * back to deterministic behavior.
 */
export async function generateText(opts: GenerateTextOptions): Promise<GenerateTextResult> {
  const cache = opts.task === 'classify' ? classifyCache : consultantCache;
  const cacheKey = opts.cacheKey ?? sha1Like(`${opts.task}\n${opts.systemPrompt}\n${opts.userPrompt}`);
  const cached = cache.get(cacheKey);
  if (cached !== null) {
    return { text: String(cached), model: 'cache', provider: 'cache', cached: true };
  }

  try {
    const { getFirebaseIdToken } = await import('../services/firebase');
    const token = await getFirebaseIdToken().catch(() => null);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch('/api/ai/consultant', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        task: opts.task,
        systemPrompt: opts.systemPrompt,
        userPrompt: opts.userPrompt,
        cacheKey,
        temperature: opts.temperature,
        maxTokens: opts.maxTokens,
      }),
    });
    if (!res.ok) return EMPTY;
    const data = (await res.json()) as {
      text?: string;
      model?: string;
      provider?: string;
    };
    const text = typeof data.text === 'string' ? data.text : '';
    if (text) cache.set(cacheKey, text);
    const provider = (data.provider as GenerateTextResult['provider']) ?? 'none';
    return {
      text,
      model: data.model ?? '',
      provider: provider === 'cache' ? 'none' : provider,
      cached: false,
    };
  } catch {
    return EMPTY;
  }
}
