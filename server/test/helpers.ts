import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { db } from '../src/db/db';

export interface Res<T = any> {
  status: number;
  body: T;
  headers: Record<string, unknown>;
}

/** Kleiner Test-Client mit eigenem Sitzungs-Cookie (wie ein Browser). */
export class Client {
  cookie = '';
  acting: string | null = null;
  constructor(public app: FastifyInstance) {}

  async call<T = any>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res<T>> {
    const h: Record<string, string> = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (this.acting) h['x-acting-user'] = this.acting;
    const res = await this.app.inject({ method: method as 'GET', url, payload: body as object | undefined, headers: h });
    const sc = res.headers['set-cookie'];
    for (const c of Array.isArray(sc) ? sc : sc ? [sc] : []) {
      const m = /zw_session=([^;]*)/.exec(String(c));
      if (m) this.cookie = m[1] ? `zw_session=${m[1]}` : '';
    }
    let parsed: unknown = res.body;
    try {
      parsed = res.json();
    } catch {
      /* kein JSON */
    }
    return { status: res.statusCode, body: parsed as T, headers: res.headers as Record<string, unknown> };
  }
  get<T = any>(url: string, headers?: Record<string, string>) {
    return this.call<T>('GET', url, undefined, headers);
  }
  post<T = any>(url: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.call<T>('POST', url, body, headers);
  }
  put<T = any>(url: string, body: unknown = {}) {
    return this.call<T>('PUT', url, body);
  }
  patch<T = any>(url: string, body: unknown = {}) {
    return this.call<T>('PATCH', url, body);
  }
  del<T = any>(url: string) {
    return this.call<T>('DELETE', url);
  }
}

export const PW_A = 'Kuechentisch-Sonne-71';
export const PW_B = 'Fahrradweg-Regen-42';

export interface Household {
  app: FastifyInstance;
  a: Client;
  b: Client;
  wall: Client;
  aId: string;
  bId: string;
}

/** Haushalt mit zwei Personen und einem Wandtablet einrichten. */
export async function household(): Promise<Household> {
  const app = await buildApp();
  await app.ready();
  const a = new Client(app);
  const setup = await a.post('/api/setup', {
    token: 'TEST-SETUP-CODE',
    household: 'Testhaushalt',
    timezone: 'Europe/Berlin',
    username: 'anna',
    password: PW_A,
    profile: { name: 'Anna', color: '#e8684a' },
  });
  if (setup.status !== 200) throw new Error(`Setup: ${JSON.stringify(setup.body)}`);
  const aId = setup.body.user.id as string;
  const inv = await a.post('/api/invites');
  const b = new Client(app);
  const acc = await b.post(`/api/invites/${inv.body.code}/accept`, { username: 'ben', password: PW_B, profile: { name: 'Ben', color: '#3d74c5' } });
  if (acc.status !== 200) throw new Error(`Einladung: ${JSON.stringify(acc.body)}`);
  const bId = acc.body.user.id as string;
  await a.post('/api/me/pin', { pin: '1234', password: PW_A });
  await b.post('/api/me/pin', { pin: '5678', password: PW_B });
  const wall = new Client(app);
  await wall.post('/api/auth/login', { username: 'anna', password: PW_A });
  const w = await wall.post('/api/wall/setup', { name: 'Küche' });
  if (w.status !== 200) throw new Error(`Wand: ${JSON.stringify(w.body)}`);
  // Hinweis „Neue Anmeldung“ vom Einrichten des Wandtablets nicht mitzählen (eigener Test in round17)
  db().prepare("DELETE FROM notifications WHERE type = 'security'").run();
  return { app, a, b, wall, aId, bId };
}

export const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
export function addDays(d: string, n: number) {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/** Multipart-Upload wie ein Browser-Formular */
export async function upload(
  c: Client,
  url: string,
  fields: Record<string, string>,
  file?: { name: string; type: string; data: Buffer; field?: string },
) {
  const boundary = `----zweisam${Math.random().toString(16).slice(2)}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields))
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (file)
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field ?? 'file'}"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`),
      file.data,
      Buffer.from('\r\n'),
    );
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  const headers: Record<string, string> = { 'content-type': `multipart/form-data; boundary=${boundary}` };
  if (c.cookie) headers.cookie = c.cookie;
  if (c.acting) headers['x-acting-user'] = c.acting;
  const res = await c.app.inject({ method: 'POST', url, payload: Buffer.concat(parts), headers });
  let body: any = res.body;
  try {
    body = res.json();
  } catch {
    /* kein JSON */
  }
  return { status: res.statusCode, body, headers: res.headers as Record<string, unknown> };
}

/** Minimales, gültiges PDF mit Textzeilen (Helvetica) – für Belegtests */
export function makePdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => '\\' + c);
  const content = ['BT', '/F1 11 Tf', '14 TL', '40 800 Td', ...lines.map((l) => `(${esc(l)}) Tj T*`), 'ET'].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** 1×1-PNG */
export const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
