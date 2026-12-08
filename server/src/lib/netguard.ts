/** Abruf fremder Adressen (z. B. Abfuhrkalender per Link) nur über HTTPS und nie ins interne Netz. */
import dns from 'node:dns/promises';
import net from 'node:net';
import { badRequest } from './http';

function privateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const s = ip.toLowerCase();
  return s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80') || s.startsWith('::ffff:');
}

export async function safeFetchText(url: string, maxBytes = 2_000_000): Promise<string> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw badRequest('Ungültiger Link');
  }
  if (u.protocol === 'webcal:') u = new URL(url.replace(/^webcal:/, 'https:'));
  if (u.protocol !== 'https:') throw badRequest('Nur https-Links sind erlaubt');
  const addrs = await dns.lookup(u.hostname, { all: true }).catch(() => []);
  if (!addrs.length) throw badRequest('Adresse nicht gefunden');
  if (addrs.some((a) => privateIp(a.address))) throw badRequest('Interne Adressen sind nicht erlaubt');
  const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(10000) }).catch(() => null);
  if (!r || !r.ok) throw badRequest('Kalender konnte nicht geladen werden');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > maxBytes) throw badRequest('Datei zu groß');
  return buf.toString('utf8');
}
