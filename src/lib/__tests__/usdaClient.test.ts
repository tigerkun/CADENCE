import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import { searchFoods } from '../usdaClient';

const originalFetch = globalThis.fetch as typeof fetch;

function installMockFetch(response: Response | ((url: string) => Promise<Response> | Response)): { get calls(): number } {
  let calls = 0;
  globalThis.fetch = ((url: string) => {
    calls += 1;
    const r = typeof response === 'function' ? response(url) : response;
    return Promise.resolve(r);
  }) as typeof fetch;
  return { get calls() { return calls; } };
}

describe('searchFoods', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('maps USDA foods: calories from nutrient 1008, protein from 1003', async () => {
    const origKey = process.env.USDA_FDC_KEY;
    process.env.USDA_FDC_KEY = 'test_key';
    const mock = installMockFetch(
      new Response(
        JSON.stringify({
          foods: [
            {
              description: 'Paneer, fresh',
              brandOwner: 'Brand X',
              foodNutrients: [
                { nutrientId: 1008, value: 265 },
                { nutrientId: 1003, value: 18.3 },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const res = await searchFoods('paneer');
    assert.equal(res.source, 'usda');
    assert.equal(res.foods.length, 1);
    assert.equal(res.foods[0].name, 'Paneer, fresh');
    assert.equal(res.foods[0].brand, 'Brand X');
    assert.equal(res.foods[0].calories, 265);
    assert.equal(res.foods[0].proteinGram, 18.3);
    assert.equal(mock.calls, 1);
    if (origKey !== undefined) process.env.USDA_FDC_KEY = origKey;
    else delete process.env.USDA_FDC_KEY;
  });

  it('falls back on non-2xx HTTP', async () => {
    let calls = 0;
    const origKey = process.env.USDA_FDC_KEY;
    process.env.USDA_FDC_KEY = 'test_key';
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response('error', { status: 400, statusText: 'Bad Request' });
    }) as typeof fetch;
    const res = await searchFoods('paneer');
    assert.equal(res.source, 'fallback');
    assert.deepStrictEqual(res.foods, []);
    assert.equal(calls, 2, 'retried twice');
    if (origKey !== undefined) process.env.USDA_FDC_KEY = origKey;
    else delete process.env.USDA_FDC_KEY;
  });

  it('falls back on network error', async () => {
    let calls = 0;
    const origKey = process.env.USDA_FDC_KEY;
    process.env.USDA_FDC_KEY = 'test_key';
    globalThis.fetch = (async () => {
      calls += 1;
      throw new TypeError('network down');
    }) as typeof fetch;
    const res = await searchFoods('paneer');
    assert.equal(res.source, 'fallback');
    assert.deepStrictEqual(res.foods, []);
    assert.equal(calls, 2);
    if (origKey !== undefined) process.env.USDA_FDC_KEY = origKey;
    else delete process.env.USDA_FDC_KEY;
  });

  it('falls back without calling fetch when key missing or query empty', async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const origKey = process.env.USDA_FDC_KEY;
    delete process.env.USDA_FDC_KEY;
    const resA = await searchFoods('paneer');
    assert.equal(resA.source, 'fallback');
    assert.equal(called, false);
    process.env.USDA_FDC_KEY = origKey;
    const resB = await searchFoods('   ');
    assert.equal(resB.source, 'fallback');
    assert.equal(called, false);
    if (origKey !== undefined) process.env.USDA_FDC_KEY = origKey;
    else delete process.env.USDA_FDC_KEY;
  });
});
