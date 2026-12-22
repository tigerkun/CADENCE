/**
 * Zen Quotes "quote of the day" via the /api/quotes/today server proxy
 * (zenquotes.io sends no CORS headers, so the browser cannot call it
 * directly). Cached per local date; returns null on any failure so the
 * caller can fall back to the built-in pool.
 */

export interface ZenQuote {
  q: string;
  a: string;
}

const CACHE_KEY = 'cadence_zen_quote_v1';

interface CachedQuote extends ZenQuote {
  dateLocal: string;
}

function todayLocal(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function readCache(): ZenQuote | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedQuote;
    return parsed.dateLocal === todayLocal() && parsed.q ? { q: parsed.q, a: parsed.a } : null;
  } catch {
    return null;
  }
}

/** Returns today's quote, or null when unavailable (caller falls back). */
export async function getTodayQuote(): Promise<ZenQuote | null> {
  const cached = readCache();
  if (cached) return cached;
  try {
    const res = await fetch('/api/quotes/today', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { quote?: ZenQuote | null };
    const quote = data.quote ?? null;
    if (quote?.q) {
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ ...quote, dateLocal: todayLocal() }));
      } catch {
        /* storage full/blocked — quote still usable this session */
      }
      return quote;
    }
    return null;
  } catch {
    return null;
  }
}
