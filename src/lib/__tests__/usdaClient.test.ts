import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import { searchFoods } from '../usdaClient';

const originalFetch = globalThis.fetch as typeof fetch;

describe('searchFoods', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns proxy foods and preserves source', async () => {
    let calledUrl = '';
    globalThis.fetch = (async (url: any) => {
      calledUrl = String(url);
      return new Response(
        JSON.stringify({
          foods: [{ name: 'Paneer, fresh', brand: 'Brand X', calories: 265, proteinGram: 18.3 }],
          source: 'usda',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;
    const res = await searchFoods('paneer');
    assert.equal(res.source, 'usda');
    assert.equal(res.foods.length, 1);
    assert.equal(res.foods[0].name, 'Paneer, fresh');
    assert.equal(res.foods[0].calories, 265);
    assert.ok(calledUrl.startsWith('/api/usda/foods?q='), `unexpected url ${calledUrl}`);
    assert.ok(calledUrl.includes('paneer'));
  });

  it('normalizes missing/malformed payload to fallback shape', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ foods: [], source: 'fallback' }), { status: 200 })
    ) as typeof fetch;
    const res = await searchFoods('paneer');
    assert.equal(res.source, 'fallback');
    assert.deepStrictEqual(res.foods, []);
  });

  it('falls back on non-2xx HTTP', async () => {
    globalThis.fetch = (async () => new Response('error', { status: 500 })) as typeof fetch;
    const res = await searchFoods('paneer');
    assert.equal(res.source, 'fallback');
    assert.deepStrictEqual(res.foods, []);
  });

  it('falls back on network error', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('network down');
    }) as typeof fetch;
    const res = await searchFoods('paneer');
    assert.equal(res.source, 'fallback');
    assert.deepStrictEqual(res.foods, []);
  });

  it('falls back without calling fetch when query empty', async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const res = await searchFoods('   ');
    assert.equal(res.source, 'fallback');
    assert.equal(called, false);
  });
});
