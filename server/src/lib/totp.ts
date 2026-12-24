/** Zwei-Faktor-Codes (TOTP, RFC 6238: SHA-1, 30 s, 6 Stellen) – passt zu jeder Authenticator-App. */
import crypto from 'node:crypto';
import { safeEqual } from './crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newTotpSecret(): string {
  let s = '';
  for (const b of crypto.randomBytes(32)) s += B32[b % 32];
  return s;
}

function decode(secret: string): Buffer {
  let bits = 0;
  let val = 0;
  const out: number[] = [];
  for (const c of secret) {
    val = (val << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((val >>> bits) & 255);
      val &= (1 << bits) - 1;
    }
  }
  return Buffer.from(out);
}

export function totpAt(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', decode(secret)).update(msg).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export const totpStep = (now = Date.now()) => Math.floor(now / 30_000);

/** Passender Zeitschritt oder null. Codes bis `lastStep` sind verbraucht (kein zweites Mal benutzbar). */
export function verifyTotp(secret: string, code: string, lastStep: number, now = Date.now()): number | null {
  const cur = totpStep(now);
  for (const s of [cur, cur - 1, cur + 1]) if (s > lastStep && safeEqual(totpAt(secret, s), code)) return s;
  return null;
}
