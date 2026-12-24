/** Eigenen Standort an den Server melden (nur wenn „Standort teilen“ an ist). */
import { useSyncExternalStore } from 'react';
import { distanceM } from '@shared/geo';
import { api } from './api';
import { onLive } from './live';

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

function fix(o: PositionOptions): Promise<GeolocationPosition> {
  return new Promise((ok, bad) => navigator.geolocation.getCurrentPosition(ok, bad, o));
}

/** Position holen: erst genau (GPS); klappt das drinnen nicht, die ungefähre über WLAN/Mobilfunk */
export async function currentPosition(): Promise<GeolocationPosition> {
  if (!('geolocation' in navigator)) throw new Error('Standort wird von diesem Gerät nicht unterstützt');
  try {
    return await fix({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 15_000 });
  } catch (e) {
    if ((e as GeolocationPositionError).code !== 1) {
      try {
        return await fix({ enableHighAccuracy: false, timeout: 15_000, maximumAge: 5 * 60_000 });
      } catch (e2) {
        e = e2;
      }
    }
    const denied = (e as GeolocationPositionError).code === 1;
    setDenied(denied);
    throw new Error(denied ? 'Standortzugriff nicht erlaubt' : 'Standort gerade nicht verfügbar');
  }
}

// ---------------------------------------------------------------- Zugriff verweigert? (für die Standort-Seite)
let denied = false;
const subs = new Set<() => void>();
function setDenied(v: boolean) {
  if (v === denied) return;
  denied = v;
  subs.forEach((f) => f());
}
export function useGeoDenied(): boolean {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => denied,
  );
}

// ---------------------------------------------------------------- Senden
let sent: { lat: number; lon: number; at: number } | null = null;
let sending = false;

async function sendPos(pos: GeolocationPosition) {
  const b = await battery();
  await api('POST', '/api/location', {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracy: Math.round(pos.coords.accuracy),
    battery: b ? Math.round(b.level * 100) / 100 : null,
    charging: b ? b.charging : null,
  });
  setDenied(false);
  // erst jetzt merken: ein Fehlversuch darf den nächsten nicht bremsen
  sent = { lat: pos.coords.latitude, lon: pos.coords.longitude, at: Date.now() };
}

/** Position jetzt holen und senden */
export async function reportPosition(): Promise<void> {
  await sendPos(await currentPosition());
}

/** Laufend senden, solange die App sichtbar ist: bei Bewegung alle paar Sekunden, im Stehen jede Minute. Liefert Stopp. */
export function startLiveLocation(): () => void {
  if (!('geolocation' in navigator)) return () => undefined;
  let watch: number | null = null;
  const quietly = async (f: () => Promise<void>) => {
    if (sending) return;
    sending = true;
    try {
      await f();
    } catch {
      /* nächster Versuch kommt von selbst */
    } finally {
      sending = false;
    }
  };
  const onPos = (pos: GeolocationPosition) => {
    const age = sent ? Date.now() - sent.at : Infinity;
    const moved = sent ? distanceM(sent, { lat: pos.coords.latitude, lon: pos.coords.longitude }) : Infinity;
    if (age > 60_000 || (age > 5000 && moved > Math.max(12, Math.min(pos.coords.accuracy / 2, 60)))) void quietly(() => sendPos(pos));
  };
  const off = () => {
    if (watch != null) navigator.geolocation.clearWatch(watch);
    watch = null;
  };
  const on = () => {
    off();
    if (document.visibilityState !== 'visible') return;
    watch = navigator.geolocation.watchPosition(onPos, (e) => setDenied(e.code === 1), { enableHighAccuracy: true, maximumAge: 5000, timeout: 30_000 });
    if (!sent || Date.now() - sent.at > 15_000) void quietly(reportPosition);
  };
  on();
  // im Stehen meldet das Handy keine Änderung → selbst nachfragen
  const beat = setInterval(() => {
    if (document.visibilityState === 'visible' && (!sent || Date.now() - sent.at > 60_000)) void quietly(reportPosition);
  }, 20_000);
  const unsub = onLive((e) => {
    if (e.locPing && (!sent || Date.now() - sent.at > 5000)) void quietly(reportPosition);
  });
  document.addEventListener('visibilitychange', on);
  return () => {
    off();
    clearInterval(beat);
    unsub();
    document.removeEventListener('visibilitychange', on);
  };
}

export { distanceM };

export function fmtDistance(m: number): string {
  if (m < 50) return 'direkt hier';
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  if (m < 10000) return `${(m / 1000).toFixed(1).replace('.', ',')} km`;
  return `${Math.round(m / 1000)} km`;
}
