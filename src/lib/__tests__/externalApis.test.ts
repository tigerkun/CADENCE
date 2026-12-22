import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import { getTodayQuote } from '../zenQuotes';
import { getCurrentWeather, wmoLabel } from '../openMeteo';

const originalFetch = globalThis.fetch as typeof fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('wmoLabel', () => {
  it('maps known WMO codes and handles unknown/missing', () => {
    assert.equal(wmoLabel(0), 'Clear');
    assert.equal(wmoLabel(61), 'Light rain');
    assert.equal(wmoLabel(95), 'Thunderstorm');
    assert.equal(wmoLabel(999), '—');
    assert.equal(wmoLabel(undefined), '—');
  });
});

describe('getTodayQuote', () => {
  it('returns quote from proxy', async () => {
    globalThis.fetch = (async (url: any) => {
      assert.ok(String(url).startsWith('/api/quotes/today'));
      return new Response(JSON.stringify({ quote: { q: 'Test quote.', a: 'Tester' } }), { status: 200 });
    }) as typeof fetch;
    const q = await getTodayQuote();
    assert.equal(q?.q, 'Test quote.');
    assert.equal(q?.a, 'Tester');
  });

  it('returns null on non-2xx', async () => {
    globalThis.fetch = (async () => new Response('err', { status: 500 })) as typeof fetch;
    assert.equal(await getTodayQuote(), null);
  });

  it('returns null on null quote payload', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ quote: null }), { status: 200 })) as typeof fetch;
    assert.equal(await getTodayQuote(), null);
  });

  it('returns null on network error', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('down');
    }) as typeof fetch;
    assert.equal(await getTodayQuote(), null);
  });
});

describe('getCurrentWeather', () => {
  it('parses open-meteo response', async () => {
    globalThis.fetch = (async (url: any) => {
      assert.ok(String(url).includes('api.open-meteo.com/v1/forecast'));
      return new Response(
        JSON.stringify({ current: { temperature_2m: 15.4, weather_code: 2, is_day: 1 } }),
        { status: 200 },
      );
    }) as typeof fetch;
    const w = await getCurrentWeather(28.6, 77.2);
    assert.equal(w?.tempC, 15);
    assert.equal(w?.label, 'Partly cloudy');
    assert.equal(w?.isDay, true);
  });

  it('returns null on HTTP error and malformed payload', async () => {
    globalThis.fetch = (async () => new Response('x', { status: 500 })) as typeof fetch;
    assert.equal(await getCurrentWeather(1, 1), null);
    globalThis.fetch = (async () => new Response(JSON.stringify({}), { status: 200 })) as typeof fetch;
    assert.equal(await getCurrentWeather(2, 2), null);
  });
});
