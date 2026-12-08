import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config';
import { geocode, weatherFor } from '../src/services/weather';

afterEach(() => {
  vi.unstubAllGlobals();
  config.offline = true;
});

describe('Deutschland-Bezug', () => {
  it('Ortssuche nur in Deutschland, Bundesland wird mitgeliefert', async () => {
    config.offline = false;
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ results: [{ name: 'Frankfurt am Main', latitude: 50.11, longitude: 8.68, admin1: 'Hessen', postcodes: ['60311'] }] }), { status: 200 });
    });
    const r = await geocode('60311');
    expect(urls[0]).toContain('countryCode=DE');
    expect(urls[0]).toContain('language=de');
    expect(r[0]).toMatchObject({ name: 'Frankfurt am Main', state: 'HE', detail: '60311, Hessen' });
  });

  it('Wetter: DWD-Modell ICON, Rückfall auf Standard, Zeitzone Berlin', async () => {
    config.offline = false;
    const urls: string[] = [];
    const body = { current: { temperature_2m: 5, weather_code: 3, is_day: 1 }, daily: { time: ['2026-12-08'], weather_code: [3], temperature_2m_max: [6], temperature_2m_min: [1] } };
    vi.stubGlobal('fetch', async (u: string) => {
      urls.push(String(u));
      return String(u).includes('models=icon_seamless') ? new Response('nope', { status: 400 }) : new Response(JSON.stringify(body), { status: 200 });
    });
    const w = await weatherFor(48.137, 11.575);
    expect(urls[0]).toContain('models=icon_seamless');
    expect(urls[0]).toContain('timezone=Europe%2FBerlin');
    expect(urls.length).toBe(2);
    expect(w.current.temp).toBe(5);
  });
});
