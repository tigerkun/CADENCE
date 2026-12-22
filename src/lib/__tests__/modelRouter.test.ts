import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import { generateText } from '../modelRouter';
import { consultantCache, classifyCache } from '../aiCache';

const origFetch = globalThis.fetch;
let fetchCalls: Array<{ url: string; body: any }> = [];

function installFetchMock(handler: (body: any) => { status?: number; json?: any } | Promise<{ status?: number; json?: any }>): void {
  fetchCalls = [];
  globalThis.fetch = (async (url: any, init: any) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    fetchCalls.push({ url: String(url), body });
    const out = await handler(body);
    return new Response(JSON.stringify(out.json ?? {}), {
      status: out.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as any;
}

afterEach(() => {
  globalThis.fetch = origFetch;
  consultantCache.clear();
  classifyCache.clear();
  fetchCalls = [];
});

describe('generateText (server proxy)', () => {
  it('posts task/prompts to /api/ai/consultant and returns text', async () => {
    installFetchMock(() => ({ json: { text: 'PLAN JSON', provider: 'gemini', model: 'gemini-3.5-flash-lite' } }));
    const r = await generateText({
      task: 'consultant',
      systemPrompt: 'sys',
      userPrompt: 'blob',
      cacheKey: 'k-post',
    });
    assert.strictEqual(r.text, 'PLAN JSON');
    assert.strictEqual(r.provider, 'gemini');
    assert.strictEqual(r.cached, false);
    assert.strictEqual(fetchCalls.length, 1);
    assert.ok(fetchCalls[0].url.endsWith('/api/ai/consultant'));
    assert.strictEqual(fetchCalls[0].body.task, 'consultant');
    assert.strictEqual(fetchCalls[0].body.systemPrompt, 'sys');
    assert.strictEqual(fetchCalls[0].body.userPrompt, 'blob');
    assert.strictEqual(fetchCalls[0].body.cacheKey, 'k-post');
  });

  it('serves repeat calls from the per-device cache without refetching', async () => {
    installFetchMock(() => ({ json: { text: 'CACHED TEXT', provider: 'grok', model: 'grok-3' } }));
    const opts = { task: 'consultant' as const, systemPrompt: 's', userPrompt: 'u', cacheKey: 'k-cache' };
    const r1 = await generateText(opts);
    const r2 = await generateText(opts);
    assert.strictEqual(r1.text, 'CACHED TEXT');
    assert.strictEqual(r2.text, 'CACHED TEXT');
    assert.strictEqual(r2.cached, true);
    assert.strictEqual(fetchCalls.length, 1);
  });

  it('uses classifyCache for classify task', async () => {
    installFetchMock(() => ({ json: { text: 'LABEL', provider: 'groq', model: 'gpt-oss-20b' } }));
    const opts = { task: 'classify' as const, systemPrompt: 's', userPrompt: 'u', cacheKey: 'k-cls' };
    await generateText(opts);
    await generateText(opts);
    assert.strictEqual(fetchCalls.length, 1);
  });

  it('returns empty result on non-2xx without throwing', async () => {
    installFetchMock(() => ({ status: 401, json: { error: 'unauthorized' } }));
    const r = await generateText({ task: 'consultant', systemPrompt: 's', userPrompt: 'u', cacheKey: 'k-401' });
    assert.strictEqual(r.text, '');
    assert.strictEqual(r.provider, 'none');
  });

  it('returns empty result on network failure without throwing', async () => {
    globalThis.fetch = (async () => { throw new Error('offline'); }) as any;
    const r = await generateText({ task: 'consultant', systemPrompt: 's', userPrompt: 'u', cacheKey: 'k-net' });
    assert.strictEqual(r.text, '');
    assert.strictEqual(r.provider, 'none');
  });

  it('does not cache empty responses', async () => {
    installFetchMock(() => ({ status: 502, json: { error: 'down' } }));
    const opts = { task: 'consultant' as const, systemPrompt: 's', userPrompt: 'u', cacheKey: 'k-empty' };
    await generateText(opts);
    await generateText(opts);
    assert.strictEqual(fetchCalls.length, 2);
  });
});
