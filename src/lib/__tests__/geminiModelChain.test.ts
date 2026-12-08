import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildModelChains,
  isPermanentModelError,
  requestHasInlineMedia,
  runModelChain,
  summarizeModelError,
} from '../geminiModelChain';

const okResponse = { text: 'OK' };

describe('Gemini model chain — buildModelChains', () => {
  it('defaults contain no retired gemini-2.5-* names and use verified models only', () => {
    const chains = buildModelChains({});
    for (const role of ['text', 'vision', 'transcribe'] as const) {
      assert.ok(chains[role].length > 0, `${role} chain must not be empty`);
      for (const m of chains[role]) {
        assert.ok(!m.includes('gemini-2.5'), `retired model leaked into ${role}: ${m}`);
      }
    }
    assert.equal(chains.text[0], 'gemini-3.5-flash-lite');
    assert.equal(chains.vision[0], 'gemini-4-hydrogen');
    assert.equal(chains.transcribe[0], 'gemini-3.5-transcribe');
  });

  it('honours env primaries and GEMINI_MODEL_CHAIN override', () => {
    const chains = buildModelChains({
      GEMINI_TEXT_MODEL: 'gemini-3.8-flash',
      GEMINI_VISION_MODEL: 'gemini-4-neon',
      GEMINI_TRANSCRIBE_MODEL: 'gemini-3.5-flash-lite',
    });
    assert.equal(chains.text[0], 'gemini-3.8-flash');
    assert.equal(chains.vision[0], 'gemini-4-neon');
    assert.equal(chains.transcribe[0], 'gemini-3.5-flash-lite');

    const overridden = buildModelChains({
      GEMINI_MODEL_CHAIN: 'gemini-4-hydrogen, gemini-3.8-flash ,, gemini-4-hydrogen',
    });
    assert.deepEqual(overridden.text, ['gemini-4-hydrogen', 'gemini-3.8-flash']);
  });
});

describe('Gemini model chain — permanent vs transient failures', () => {
  it('recognises retired/NOT_FOUND errors as permanent', () => {
    assert.ok(isPermanentModelError('{"error":{"code":404,"status":"NOT_FOUND","message":"models/gemini-2.5-flash-lite is no longer available to new users"}}'));
    assert.ok(isPermanentModelError('404 NOT_FOUND'));
    assert.ok(isPermanentModelError('model gemini-x is not found'));
    assert.ok(!isPermanentModelError('503 UNAVAILABLE: model is overloaded'));
    assert.ok(!isPermanentModelError('429 RESOURCE_EXHAUSTED'));
  });

  it('summarises JSON error dumps into a plain message', () => {
    const raw = '{"error":{"code":404,"status":"NOT_FOUND","message":"models/gemini-2.5-flash-lite is no longer available to new users. Please update your code."}}';
    const s = summarizeModelError(new Error(raw));
    assert.ok(s.includes('no longer available'));
    assert.ok(!s.includes('{"error"'));
    assert.ok(s.length <= 180);
  });
});

describe('runModelChain', () => {
  it('skips a permanently dead model without retrying it and records it', async () => {
    const dead = new Set<string>();
    const calls: string[] = [];
    const generate = async (model: string) => {
      calls.push(model);
      if (model === 'bad-model') {
        throw new Error('{"error":{"code":404,"status":"NOT_FOUND","message":"no longer available"}}');
      }
      return okResponse;
    };
    const result = await runModelChain({
      models: ['bad-model', 'good-model'],
      deadModels: dead,
      generate,
      params: {},
      timeoutMs: 5000,
      label: 'test',
      retryDelayMs: 0,
    });
    assert.equal(result.model, 'good-model');
    assert.deepEqual(calls, ['bad-model', 'good-model']);
    assert.ok(dead.has('bad-model'));

    // Second run: dead model is skipped entirely — generate never sees it.
    calls.length = 0;
    const again = await runModelChain({
      models: ['bad-model', 'good-model'],
      deadModels: dead,
      generate,
      params: {},
      timeoutMs: 5000,
      label: 'test',
      retryDelayMs: 0,
    });
    assert.equal(again.model, 'good-model');
    assert.deepEqual(calls, ['good-model']);
  });

  it('falls back to the next model on transient 503/429 errors', async () => {
    const calls: string[] = [];
    const generate = async (model: string) => {
      calls.push(model);
      if (model === 'm1') throw new Error('503 UNAVAILABLE: model is overloaded');
      return okResponse;
    };
    const result = await runModelChain({
      models: ['m1', 'm2'],
      generate,
      params: {},
      timeoutMs: 5000,
      label: 'test',
      retryDelayMs: 0,
    });
    assert.equal(result.model, 'm2');
    assert.deepEqual(calls, ['m1', 'm2']);
  });

  it('throws a plain-language error when every model fails', async () => {
    const generate = async () => {
      throw new Error('{"error":{"code":503,"message":"high demand"}}');
    };
    await assert.rejects(
      () =>
        runModelChain({
          models: ['a', 'b'],
          generate,
          params: {},
          timeoutMs: 5000,
          label: 'test',
          retryDelayMs: 0,
        }),
      /Gemini test failed on every available model/
    );
  });

  it('throws a clear error when all models are already dead', async () => {
    const dead = new Set(['a', 'b']);
    await assert.rejects(
      () =>
        runModelChain({
          models: ['a', 'b'],
          deadModels: dead,
          generate: async () => okResponse,
          params: {},
          timeoutMs: 5000,
          label: 'test',
          retryDelayMs: 0,
        }),
      /All configured Gemini test models are unavailable/
    );
  });
});

describe('requestHasInlineMedia', () => {
  it('detects inlineData parts and ignores text-only contents', () => {
    assert.ok(
      requestHasInlineMedia({
        parts: [{ text: 'hi' }, { inlineData: { mimeType: 'image/png', data: 'x' } }],
      })
    );
    assert.ok(!requestHasInlineMedia({ parts: [{ text: 'hi' }] }));
    assert.ok(!requestHasInlineMedia('plain string contents'));
    assert.ok(!requestHasInlineMedia(undefined));
  });
});
