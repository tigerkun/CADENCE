/**
 * Open-Meteo current-weather client — free, no key, CORS-enabled.
 * Only fetched when the user has granted geolocation; the caller decides
 * when to invoke. Results cached per rounded coordinate for 30 minutes.
 */

export interface CurrentWeather {
  tempC: number;
  label: string;
  isDay: boolean;
}

// WMO weather interpretation codes → short label.
const WMO_LABELS: Record<number, string> = {
  0: 'Clear',
  1: 'Mostly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Fog',
  51: 'Drizzle',
  53: 'Drizzle',
  55: 'Drizzle',
  56: 'Freezing drizzle',
  57: 'Freezing drizzle',
  61: 'Light rain',
  63: 'Rain',
  65: 'Heavy rain',
  66: 'Freezing rain',
  67: 'Freezing rain',
  71: 'Light snow',
  73: 'Snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Showers',
  81: 'Showers',
  82: 'Heavy showers',
  85: 'Snow showers',
  86: 'Snow showers',
  95: 'Thunderstorm',
  96: 'Storm with hail',
  99: 'Storm with hail',
};

export function wmoLabel(code: number | undefined): string {
  if (code === undefined) return '—';
  return WMO_LABELS[code] ?? '—';
}

interface CacheEntry {
  at: number;
  weather: CurrentWeather;
}
const cache = new Map<string, CacheEntry>();
const TTL_MS = 30 * 60_000;

export async function getCurrentWeather(
  lat: number,
  lon: number,
): Promise<CurrentWeather | null> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.weather;
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&current=temperature_2m,weather_code,is_day&timezone=auto`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      current?: { temperature_2m?: number; weather_code?: number; is_day?: number };
    };
    const c = data.current;
    if (!c || typeof c.temperature_2m !== 'number') return null;
    const weather: CurrentWeather = {
      tempC: Math.round(c.temperature_2m),
      label: wmoLabel(c.weather_code),
      isDay: c.is_day !== 0,
    };
    cache.set(key, { at: Date.now(), weather });
    return weather;
  } catch {
    return null;
  }
}
