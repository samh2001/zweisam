/** Web-Push (VAPID). Schlüssel werden beim ersten Start erzeugt und in der Datenbank gehalten. */
import * as webpush from 'web-push';
import { db, nowIso } from '../db/db';
import { decryptSecret, encryptSecret } from '../lib/crypto';
import { getMeta, setMeta } from '../lib/settings';

let ready = false;

function keys(): { publicKey: string; privateKey: string } {
  let pub = getMeta('vapid.public');
  let priv = decryptSecret(getMeta('vapid.private'));
  if (!pub || !priv) {
    const k = webpush.generateVAPIDKeys();
    pub = k.publicKey;
    priv = k.privateKey;
    setMeta('vapid.public', pub);
    setMeta('vapid.private', encryptSecret(priv));
  }
  return { publicKey: pub, privateKey: priv };
}

function init() {
  if (ready) return;
  const k = keys();
  // Apple (iPhone) lehnt lokale/ungültige Absender ab → standardmäßig eine neutrale mailto-Adresse
  const subject = process.env.VAPID_SUBJECT || 'mailto:zweisam@example.com';
  webpush.setVapidDetails(subject, k.publicKey, k.privateKey);
  ready = true;
}

export function vapidPublicKey(): string | null {
  try {
    return keys().publicKey;
  } catch {
    return null;
  }
}

export function saveSubscription(userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, ua: string) {
  db()
    .prepare(
      `INSERT INTO push_subs (endpoint, user_id, p256dh, auth, ua, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, fails = 0`,
    )
    .run(sub.endpoint, userId, sub.keys.p256dh, sub.keys.auth, ua.slice(0, 200), nowIso());
}

export function removeSubscription(endpoint: string) {
  db().prepare('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint);
}

export function subscriptionCount(userId: string): number {
  return (db().prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').get(userId) as { n: number }).n;
}

/** Sendet an alle Geräte der Person. Ergebnis: Anzahl erfolgreich angenommener Zustellungen. */
export async function sendPush(
  userId: string,
  payload: { title: string; body: string; line?: string; link?: string | null; tag?: string; group?: string; area?: string; areaLink?: string; taskId?: string; strong?: boolean; alert?: boolean },
): Promise<{ ok: number; failed: number; error: string | null; noDevice?: boolean }> {
  init();
  const subs = db().prepare('SELECT * FROM push_subs WHERE user_id = ?').all(userId) as Array<{
    endpoint: string;
    p256dh: string;
    auth: string;
    fails: number;
  }>;
  if (!subs.length) return { ok: 0, failed: 0, error: 'kein Gerät aktiviert', noDevice: true };
  let ok = 0;
  let failed = 0;
  let lastErr: string | null = null;
  const body = JSON.stringify(payload);
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
        TTL: 6 * 3600,
        timeout: 10000,
        // sofort zustellen (Android-Energiesparen, iPhone) – sonst kommen Hinweise erst verspätet
        urgency: 'high',
      });
      ok++;
      db().prepare('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE endpoint = ?').run(nowIso(), s.endpoint);
    } catch (e) {
      failed++;
      const status = (e as { statusCode?: number }).statusCode;
      lastErr = status ? `Push-Dienst antwortete ${status}` : 'Push-Dienst nicht erreichbar';
      if (status === 404 || status === 410 || s.fails >= 20) removeSubscription(s.endpoint);
      else db().prepare('UPDATE push_subs SET fails = fails + 1 WHERE endpoint = ?').run(s.endpoint);
    }
  }
  return { ok, failed, error: ok ? null : lastErr };
}
