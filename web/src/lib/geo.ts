/** Eigenen Standort an den Server melden (nur wenn „Standort teilen“ an ist). */
import { api } from './api';

let last = 0;

export interface BatteryInfo {
  level: number;
  charging: boolean;
}

async function battery(): Promise<BatteryInfo | null> {
  try {
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryInfo> };
    if (!nav.getBattery) return null;
    const b = await nav.getBattery();
    return { level: b.level, charging: b.charging };
  } catch {
    return null;
  }
}

export function currentPosition(timeout = 15000): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('Standort wird von diesem Gerät nicht unterstützt'));
    navigator.geolocation.getCurrentPosition(resolve, (e) => reject(new Error(e.code === 1 ? 'Standortzugriff nicht erlaubt' : 'Standort gerade nicht verfügbar')), {
      enableHighAccuracy: true,
      timeout,
      maximumAge: 30_000,
    });
  });
}

/** Position holen und senden; minGapMs verhindert zu häufiges Senden */
export async function reportPosition(minGapMs = 60_000): Promise<boolean> {
  if (Date.now() - last < minGapMs) return false;
  last = Date.now();
  const pos = await currentPosition();
  const b = await battery();
  await api('POST', '/api/location', {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracy: Math.round(pos.coords.accuracy),
    battery: b ? Math.round(b.level * 100) / 100 : null,
    charging: b ? b.charging : null,
  });
  return true;
}

/** Entfernung in Metern (Haversine) */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function fmtDistance(m: number): string {
  if (m < 50) return 'direkt hier';
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  if (m < 10000) return `${(m / 1000).toFixed(1).replace('.', ',')} km`;
  return `${Math.round(m / 1000)} km`;
}
