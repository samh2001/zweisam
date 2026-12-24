/** Push-Anmeldung (Web Push) – iPhone nur als installierte App (Home-Bildschirm). */
import { api } from './api';

function urlB64ToUint8(b64: string) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Push auf diesem Gerät anmelden (muss aus einem Antippen heraus aufgerufen werden – iPhone verlangt das). */
export async function subscribePush(publicKey: string) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Benachrichtigungen wurden nicht erlaubt');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(publicKey) });
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await api('POST', '/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys });
}

export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** Push-Gruppe (Tag) zur Seite – wie `pushArea` am Server */
function pushGroupOf(path: string): string | null {
  if (path === '/benachrichtigungen') return 'bundle';
  if (path.startsWith('/finanzen')) return 'finance';
  if (path.startsWith('/buero')) return 'office';
  const m: Array<[string, string]> = [
    ['/kalender', 'calendar'],
    ['/aufgaben', 'tasks'],
    ['/einkauf', 'shopping'],
    ['/muell', 'waste'],
    ['/sterne', 'stars'],
    ['/regeln', 'rules'],
    ['/ziele', 'goals'],
    ['/rauchen', 'smoke'],
    ['/pinnwand', 'board'],
    ['/chat', 'chat'],
    ['/standort', 'location'],
  ];
  return m.find(([p]) => path === p || path.startsWith(`${p}/`))?.[1] ?? null;
}

/** Bereich in der App geöffnet → seine Mitteilungen am Handy wegräumen (sind ja gesehen) */
export function clearPushFor(path: string) {
  const tag = pushGroupOf(path);
  if (!tag || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.getRegistration().then(async (r) => {
    if (!r) return;
    for (const n of await r.getNotifications({ tag })) n.close();
    const left = await r.getNotifications();
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (!left.length) await nav.clearAppBadge?.().catch(() => undefined);
    else await nav.setAppBadge?.(left.length).catch(() => undefined);
  }).catch(() => undefined);
}

/** App geöffnet → alle Mitteilungen am Handy wegräumen und den Punkt am App-Symbol löschen (ist ja gesehen) */
export function clearAllPush() {
  const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
  void nav.clearAppBadge?.().catch(() => undefined);
  if (!('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .getRegistration()
    .then(async (r) => {
      if (!r) return;
      for (const n of await r.getNotifications()) n.close();
    })
    .catch(() => undefined);
}
