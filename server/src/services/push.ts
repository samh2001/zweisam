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
  payload: { title: string; body: string; line?: string; link?: string | null; tag?: string; group?: string; area?: string; areaLink?: string; taskId?: string; strong?: boolean; alert?: boolean; call?: string },
  /** verfällt nach so vielen Sekunden (Anruf: nicht Stunden später klingeln) */
  ttl = 6 * 3600,
  /** nur die neueste dieser Art aufheben, solange das Gerät nicht erreichbar ist */
  topic?: string,
): Promise<{ ok: number; failed: number; error: string | null; noDevice?: boolean; retry?: boolean }> {
  init();
  const subs = db().prepare('SELECT * FROM push_subs WHERE user_id = ?').all(userId) as Array<{
    endpoint: string;
    p256dh: string;
    auth: string;
    fails: number;
  }>;
  if (!subs.length) return { ok: 0, failed: 0, error: 'kein Gerät aktiviert', noDevice: true };
  const body = JSON.stringify(payload);
  // alle Geräte gleichzeitig: ein altes Tablet bremst das Handy nicht
  const res = await Promise.all(subs.map((s) => sendOne(s, body, ttl, topic)));
  const ok = res.filter((r) => r.ok).length;
  return {
    ok,
    failed: res.length - ok,
    error: ok ? null : (res.find((r) => r.error)?.error ?? null),
    retry: !ok && res.some((r) => r.retry),
  };
}

async function sendOne(s: { endpoint: string; p256dh: string; auth: string; fails: number }, body: string, ttl: number, topic?: string): Promise<{ ok: boolean; error?: string; retry?: boolean }> {
  for (let attempt = 0; ; attempt++) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
        TTL: ttl,
        ...(topic ? { topic } : {}),
        timeout: 8000,
        // sofort zustellen (Android-Energiesparen, iPhone) – sonst kommen Hinweise erst verspätet
        urgency: 'high',
      });
      db().prepare('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE endpoint = ?').run(nowIso(), s.endpoint);
      return { ok: true };
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      const retry = !status || status === 429 || status >= 500;
      if (retry && attempt === 0) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      if (status === 404 || status === 410 || (!retry && s.fails >= 20)) removeSubscription(s.endpoint);
      // Netzstörungen am Server zählen nicht gegen das Gerät
      else if (!retry) db().prepare('UPDATE push_subs SET fails = fails + 1 WHERE endpoint = ?').run(s.endpoint);
      return { ok: false, retry, error: status ? `Push-Dienst antwortete ${status}` : 'Push-Dienst nicht erreichbar' };
    }
  }
}
