/** Wetter über Open-Meteo (ohne Schlüssel). Übertragen werden nur Koordinaten. */
import { config } from '../config';
import { STATES } from '@shared/holidays';

const cache = new Map<string, { at: number; data: WeatherData }>();

export interface WeatherData {
  current: { temp: number; code: number; isDay: boolean };
  daily: Array<{ date: string; code: number; min: number; max: number; rain: number | null }>;
  fetchedAt: string;
}

export async function weatherFor(lat: number, lon: number): Promise<WeatherData> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60000) return hit.data;
  if (config.offline) throw new Error('offline');
  const url =
    `${config.weather.base}/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,weather_code,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
    `&timezone=Europe%2FBerlin&forecast_days=5`;
  // Für Deutschland: Vorhersagemodell ICON des Deutschen Wetterdienstes (DWD); bei Problemen Standardmodell
  let r = await fetch(`${url}&models=icon_seamless`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!r?.ok) r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Wetter ${r.status}`);
  const j = (await r.json()) as {
    current: { temperature_2m: number; weather_code: number; is_day: number };
    daily: {
      time: string[];
      weather_code: number[];
      temperature_2m_max: number[];
      temperature_2m_min: number[];
      precipitation_probability_max?: Array<number | null>;
    };
  };
  const data: WeatherData = {
    current: { temp: Math.round(j.current.temperature_2m), code: j.current.weather_code, isDay: !!j.current.is_day },
    daily: j.daily.time.map((t, i) => ({
      date: t,
      code: j.daily.weather_code[i],
      min: Math.round(j.daily.temperature_2m_min[i]),
      max: Math.round(j.daily.temperature_2m_max[i]),
      rain: j.daily.precipitation_probability_max?.[i] ?? null,
    })),
    fetchedAt: new Date().toISOString(),
  };
  cache.set(key, { at: Date.now(), data });
  return data;
}

const STATE_BY_NAME = new Map(Object.entries(STATES).map(([k, v]) => [v.toLowerCase(), k]));

/** Ortssuche nur in Deutschland (Ortsname oder Postleitzahl); liefert auch das Bundesland (für Feiertage). */
export async function geocode(q: string) {
  if (config.offline) return [];
  const r = await fetch(`${config.weather.geoBase}/v1/search?name=${encodeURIComponent(q)}&count=8&language=de&countryCode=DE&format=json`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return [];
  const j = (await r.json()) as {
    results?: Array<{ name: string; latitude: number; longitude: number; admin1?: string; country?: string; postcodes?: string[] }>;
  };
  return (j.results || []).map((x) => ({
    name: x.name,
    detail: [x.postcodes?.[0], x.admin1].filter(Boolean).join(', '),
    state: (x.admin1 && STATE_BY_NAME.get(x.admin1.toLowerCase())) || null,
    lat: Math.round(x.latitude * 1000) / 1000,
    lon: Math.round(x.longitude * 1000) / 1000,
  }));
}
