import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config';

const scryptAsync = promisify(crypto.scrypt) as (
  pw: crypto.BinaryLike,
  salt: crypto.BinaryLike,
  len: number,
  opts: crypto.ScryptOptions,
) => Promise<Buffer>;

let masterKey: Buffer | null = null;

/** Hauptschlüssel aus APP_SECRET oder (einmalig erzeugt) aus DATA_DIR/.app-secret. */
function master(): Buffer {
  if (masterKey) return masterKey;
  let secret = config.appSecret;
  if (!secret) {
    const file = path.join(config.dataDir, '.app-secret');
    fs.mkdirSync(config.dataDir, { recursive: true });
    if (fs.existsSync(file)) secret = fs.readFileSync(file, 'utf8').trim();
    else {
      secret = crypto.randomBytes(48).toString('base64url');
      fs.writeFileSync(file, secret, { mode: 0o600 });
    }
  }
  masterKey = crypto.createHash('sha256').update(secret).digest();
  return masterKey;
}

function subKey(purpose: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', master(), Buffer.alloc(0), Buffer.from(purpose), 32));
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', subKey('secrets'), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `enc:v1:${Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64url')}`;
}

export function decryptSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!stored.startsWith('enc:v1:')) return stored;
  try {
    const raw = Buffer.from(stored.slice(7), 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', subKey('secrets'), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** Token-Hash (HMAC) – Sitzungen, Einladungen, Webhook-Token werden nur gehasht gespeichert. */
export function secretHash(token: string): string {
  return crypto.createHmac('sha256', subKey('tokens')).update(token).digest('base64url');
}

/** Eigener Schlüssel für den Anruf-Vermittler (TURN) – aus dem Hauptschlüssel abgeleitet, verrät ihn nicht. */
export function turnSecret(): string {
  return subKey('turn').toString('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function uuid(): string {
  return crypto.randomUUID();
}

export function shortCode(len = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += alphabet[bytes[i] % alphabet.length];
  return s;
}

export function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

// ---------------------------------------------------------------- Passwörter

const PW = { N: 2 ** 15, r: 8, p: 1, len: 32 };
const PIN = { N: 2 ** 14, r: 8, p: 1, len: 32 };

async function hashWith(secret: string, params: typeof PW): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(secret.normalize('NFKC'), salt, params.len, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 128 * params.N * params.r * 2,
  });
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

async function verifyWith(secret: string, stored: string | null): Promise<boolean> {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, n, r, p, salt, hash] = stored.split('$');
  const expected = Buffer.from(hash, 'base64url');
  const key = await scryptAsync(secret.normalize('NFKC'), Buffer.from(salt, 'base64url'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 128 * Number(n) * Number(r) * 2,
  });
  return crypto.timingSafeEqual(key, expected);
}

export const hashPassword = (pw: string) => hashWith(pw, PW);
export const verifyPassword = (pw: string, stored: string | null) => verifyWith(pw, stored);
export const hashPin = (pin: string) => hashWith(pin, PIN);
export const verifyPin = (pin: string, stored: string | null) => verifyWith(pin, stored);

export function passwordProblem(pw: string, username: string): string | null {
  if (pw.length < 10) return 'Passwort muss mindestens 10 Zeichen haben';
  if (pw.length > 200) return 'Passwort ist zu lang';
  if (username && pw.toLowerCase().includes(username.toLowerCase())) return 'Passwort darf den Anmeldenamen nicht enthalten';
  if (/^(.)\1+$/.test(pw)) return 'Passwort ist zu einfach';
  const common = ['passwort123', 'password123', '1234567890', 'qwertzuiop', 'hallo12345'];
  if (common.includes(pw.toLowerCase())) return 'Passwort ist zu bekannt';
  return null;
}
