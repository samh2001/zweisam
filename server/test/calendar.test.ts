import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { household, today, addDays, type Household } from './helpers';
import { config } from '../src/config';
import { syncAll } from '../src/services/google';

let h: Household;

// ---------------------------------------------------------------- Google-Attrappe
interface GEv {
  id: string;
  etag: string;
  iCalUID: string;
  summary: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  visibility?: string;
  status?: string;
  recurrence?: string[];
  created?: string;
  creator?: { email?: string; displayName?: string };
}
const tokens: Record<string, string> = { 'code-anna': 'anna', 'code-ben': 'ben' };
const cals: Record<string, Array<{ id: string; summary: string; accessRole: string; primary?: boolean; backgroundColor: string }>> = {
  anna: [{ id: 'anna@zweisam.example', summary: 'Anna', accessRole: 'owner', primary: true, backgroundColor: '#e8684a' }],
  ben: [{ id: 'ben@zweisam.example', summary: 'Ben', accessRole: 'owner', primary: true, backgroundColor: '#3d74c5' }],
};
const D = addDays(today(), 5);
const events: Record<string, GEv[]> = {
  'anna@zweisam.example': [
    { id: 'a1', etag: '"1"', iCalUID: 'hochzeit@zweisam.example', summary: 'Hochzeit Lisa', start: { dateTime: `${D}T14:00:00+01:00` }, end: { dateTime: `${D}T23:00:00+01:00` } },
  ],
  'ben@zweisam.example': [
    // gleicher Termin (Einladung) im Kalender von Ben → soll nur einmal erscheinen, mit beiden Personen
    { id: 'b1', etag: '"1"', iCalUID: 'hochzeit@zweisam.example', summary: 'Hochzeit Lisa', start: { dateTime: `${D}T14:00:00+01:00` }, end: { dateTime: `${D}T23:00:00+01:00` } },
    { id: 'b2', etag: '"1"', iCalUID: 'arzt@zweisam.example', summary: 'Hautarzt', visibility: 'private', start: { dateTime: `${D}T09:00:00+01:00` }, end: { dateTime: `${D}T09:30:00+01:00` } },
  ],
};
let seq = 100;
const writes: string[] = [];
let mock: http.Server;

function who(req: http.IncomingMessage) {
  const m = /Bearer tok-(\w+)/.exec(String(req.headers.authorization ?? ''));
  return m?.[1] ?? null;
}

async function startMock() {
  mock = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const url = new URL(req.url!, 'http://x');
    const send = (status: number, j: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(j === undefined ? '' : JSON.stringify(j));
    };
    if (url.pathname === '/token') {
      const p = new URLSearchParams(body);
      if (p.get('grant_type') === 'authorization_code') {
        const u = tokens[p.get('code') ?? ''];
        if (!u) return send(400, { error: 'invalid_grant' });
        return send(200, { access_token: `tok-${u}`, refresh_token: `ref-${u}`, expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly' });
      }
      const u = /ref-(\w+)/.exec(p.get('refresh_token') ?? '')?.[1];
      return u ? send(200, { access_token: `tok-${u}`, expires_in: 3600 }) : send(400, { error: 'invalid_grant' });
    }
    if (url.pathname === '/userinfo') return send(200, { email: `${who(req)}@zweisam.example` });
    if (url.pathname === '/revoke') return send(200, {});
    const u = who(req);
    if (!u) return send(401, { error: { message: 'unauthenticated' } });
    if (url.pathname === '/calendar/v3/users/me/calendarList') return send(200, { items: cals[u] });
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname);
    if (m) {
      const calId = decodeURIComponent(m[1]);
      if (!cals[u].some((c) => c.id === calId)) return send(403, { error: { message: 'forbidden' } });
      const list = (events[calId] ??= []);
      const evId = m[2] ? decodeURIComponent(m[2]) : null;
      if (req.method === 'GET' && !evId) return send(200, { items: list });
      if (req.method === 'POST') {
        const b = JSON.parse(body) as Partial<GEv>;
        const ev: GEv = { id: `n${seq++}`, etag: '"1"', iCalUID: `n${seq}@zweisam.example`, summary: b.summary ?? '', start: b.start!, end: b.end!, visibility: b.visibility, recurrence: b.recurrence };
        list.push(ev);
        writes.push(`POST ${calId} ${ev.summary}`);
        return send(200, ev);
      }
      const ev = list.find((e) => e.id === evId);
      if (!ev) return send(404, { error: { message: 'not found' } });
      if (req.headers['if-match'] && req.headers['if-match'] !== ev.etag) return send(412, { error: { message: 'precondition' } });
      if (req.method === 'GET') return send(200, ev);
      if (req.method === 'PATCH') {
        Object.assign(ev, JSON.parse(body));
        ev.etag = `"${Number(ev.etag.replace(/"/g, '')) + 1}"`;
        writes.push(`PATCH ${calId} ${ev.id} ${ev.summary}`);
        return send(200, ev);
      }
      if (req.method === 'DELETE') {
        list.splice(list.indexOf(ev), 1);
        writes.push(`DELETE ${calId} ${ev.id}`);
        res.writeHead(204);
        return res.end();
      }
    }
    send(404, { error: { message: `unbekannt ${req.method} ${url.pathname}` } });
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
  config.offline = false;
  config.google.tokenUrl = `${base}/token`;
  config.google.userinfoUrl = `${base}/userinfo`;
  config.google.revokeUrl = `${base}/revoke`;
  config.google.apiBase = base;
}

beforeAll(async () => {
  await startMock();
  h = await household();
});
afterAll(async () => {
  config.offline = true;
  await new Promise((r) => mock.close(r));
});

async function connect(c: Household['a'], code: string) {
  const r = await c.post('/api/google/connect');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const state = new URL(r.body.url).searchParams.get('state');
  const cb = await c.get(`/api/google/callback?code=${code}&state=${state}`);
  expect(cb.status).toBe(302);
  return String(cb.headers.location);
}

type Ev = { key: string; title: string; persons: string[]; busyOnly: boolean; start: string; source: string; calendarId: string; allDay: boolean };
const range = `from=${today()}&to=${addDays(today(), 30)}`;

describe('Lokaler Kalender', () => {
  it('Serie mit Ausnahme und gelöschtem Einzeltermin', async () => {
    const start = addDays(today(), 1);
    const r = await h.a.post('/api/calendar/events', {
      title: 'Yoga',
      startDate: start,
      startTime: '18:00',
      endTime: '19:00',
      rule: { freq: 'week', interval: 1, start },
      responsible: h.aId,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const list = async () => ((await h.b.get(`/api/calendar/events?${range}`)).body as Ev[]).filter((e) => e.title.startsWith('Yoga'));
    const all = await list();
    expect(all.length).toBeGreaterThanOrEqual(4);
    // 2. Termin verschieben (nur dieser)
    const second = all[1];
    const p = await h.b.patch(`/api/calendar/events/${encodeURIComponent(second.key)}`, { scope: 'one', title: 'Yoga (Gast)', startTime: '19:00', endTime: '20:00' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    // 3. Termin löschen (nur dieser)
    const third = all[2];
    expect((await h.b.del(`/api/calendar/events/${encodeURIComponent(third.key)}?scope=one`)).status).toBe(200);
    const after = await list();
    expect(after.filter((e) => e.title === 'Yoga (Gast)')).toHaveLength(1);
    expect(after.some((e) => e.key === third.key)).toBe(false);
    expect(after).toHaveLength(all.length - 1);
    // Zeitzone: 19:00 Berlin
    const gast = after.find((e) => e.title === 'Yoga (Gast)')!;
    expect(new Date(gast.start).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' })).toBe('19:00');
  });

  it('Privater Termin erscheint der anderen Person nur als „Beschäftigt“', async () => {
    const r = await h.a.post('/api/calendar/events', { title: 'Geschenk kaufen', startDate: addDays(today(), 2), startTime: '10:00', endTime: '11:00', private: true });
    expect(r.status).toBe(200);
    const forB = ((await h.b.get(`/api/calendar/events?${range}`)).body as Ev[]).find((e) => e.key === r.body.key)!;
    expect(forB.title).toBe('Beschäftigt');
    expect(forB.busyOnly).toBe(true);
    expect(JSON.stringify(forB)).not.toContain('Geschenk');
    const forA = ((await h.a.get(`/api/calendar/events?${range}`)).body as Ev[]).find((e) => e.key === r.body.key)!;
    expect(forA.title).toBe('Geschenk kaufen');
    // Ben darf den privaten Termin nicht ändern
    expect((await h.b.patch(`/api/calendar/events/${encodeURIComponent(r.body.key)}`, { title: 'x' })).status).toBe(404);
  });
});

describe('Google Kalender (Attrappe)', () => {
  it('Verbinden beider Konten und Import', async () => {
    const s = await h.a.put('/api/settings/integrations/google', { clientId: 'test-client.apps.googleusercontent.com', clientSecret: 'test-secret' });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(await connect(h.a, 'code-anna')).toContain('google=ok');
    expect(await connect(h.b, 'code-ben')).toContain('google=ok');
    const cal = await h.a.get('/api/calendar');
    expect(cal.body.accounts.length).toBe(2);
    // keine Tokens in der Antwort
    expect(JSON.stringify(cal.body)).not.toMatch(/tok-|ref-/);
  });

  it('Gemeinsamer Termin erscheint nur einmal mit beiden Personen', async () => {
    const list = (await h.a.get(`/api/calendar/events?${range}`)).body as Ev[];
    const wedding = list.filter((e) => e.title === 'Hochzeit Lisa');
    expect(wedding).toHaveLength(1);
    expect(wedding[0].persons.sort()).toEqual([h.aId, h.bId].sort());
  });

  it('Privater Google-Termin von Ben: Anna sieht nur „Beschäftigt“', async () => {
    const forA = ((await h.a.get(`/api/calendar/events?${range}`)).body as Ev[]).filter((e) => e.key.endsWith(':b2'));
    expect(forA).toHaveLength(1);
    expect(forA[0].title).toBe('Beschäftigt');
    const forB = ((await h.b.get(`/api/calendar/events?${range}`)).body as Ev[]).find((e) => e.key.endsWith(':b2'))!;
    expect(forB.title).toBe('Hautarzt');
    // Wandtablet ohne PIN: ebenfalls nur „Beschäftigt“
    const wall = ((await h.wall.get(`/api/calendar/events?${range}`)).body as Ev[]).find((e) => e.key.endsWith(':b2'));
    expect(wall?.title ?? 'Beschäftigt').toBe('Beschäftigt');
  });

  it('Neuer Termin wird direkt in Google angelegt (Write-through)', async () => {
    const cal = (await h.a.get('/api/calendar')).body.calendars.find((c: { source: string; ownerId: string }) => c.source === 'google' && c.ownerId === h.aId);
    const r = await h.a.post('/api/calendar/events', { calendarId: cal.id, title: 'Zahnarzt', startDate: addDays(today(), 3), startTime: '08:30', endTime: '09:00' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(writes).toContain('POST anna@zweisam.example Zahnarzt');
    const ev = events['anna@zweisam.example'].find((e) => e.summary === 'Zahnarzt')!;
    expect(ev.start.dateTime).toMatch(/T08:30:00/);
    expect(ev.start.timeZone).toBe('Europe/Berlin');
    const list = (await h.b.get(`/api/calendar/events?${range}`)).body as Ev[];
    // wer hat ihn angelegt? (für beide sichtbar)
    expect((list.find((e) => e.title === 'Zahnarzt') as unknown as { creator: { userId: string } }).creator.userId).toBe(h.aId);
    expect(list.some((e) => e.title === 'Zahnarzt')).toBe(true);
    // Ändern
    const p = await h.a.patch(`/api/calendar/events/${encodeURIComponent(r.body.key)}`, { title: 'Zahnarzt Kontrolle' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(ev.summary).toBe('Zahnarzt Kontrolle');
    // Löschen
    expect((await h.a.del(`/api/calendar/events/${encodeURIComponent(r.body.key)}`)).status).toBe(200);
    expect(events['anna@zweisam.example'].some((e) => e.summary.startsWith('Zahnarzt'))).toBe(false);
  });

  it('Ben darf nicht in Annas Google-Kalender schreiben (ohne Freigabe)', async () => {
    const cal = (await h.a.get('/api/calendar')).body.calendars.find((c: { source: string; ownerId: string }) => c.source === 'google' && c.ownerId === h.aId);
    const r = await h.b.post('/api/calendar/events', { calendarId: cal.id, title: 'Fremd', startDate: addDays(today(), 3), startTime: '08:30' });
    expect(r.status).toBe(403);
  });

  it('Änderungen direkt in Google werden übernommen', async () => {
    events['anna@zweisam.example'].push({
      id: 'a9',
      etag: '"1"',
      iCalUID: 'friseur@zweisam.example',
      summary: 'Friseur',
      created: '2026-12-01T10:00:00.000Z',
      creator: { email: 'oma@zweisam.example', displayName: 'Oma Erna' },
      start: { date: addDays(today(), 4) },
      end: { date: addDays(today(), 5) },
    });
    events['anna@zweisam.example'][0].summary = 'Hochzeit Lisa & Tom';
    events['anna@zweisam.example'][0].etag = '"2"';
    await syncAll();
    const list = (await h.b.get(`/api/calendar/events?${range}`)).body as Ev[];
    const fr = list.find((e) => e.title === 'Friseur')!;
    expect(fr.allDay).toBe(true);
    expect((fr as unknown as { creator: unknown }).creator).toEqual({ userId: null, name: 'Oma Erna', at: '2026-12-01T10:00:00.000Z' });
    expect(fr.start).toBe(addDays(today(), 4));
    expect(list.some((e) => e.title.startsWith('Hochzeit Lisa'))).toBe(true);
    // In Google gelöscht → verschwindet
    events['anna@zweisam.example'] = events['anna@zweisam.example'].filter((e) => e.id !== 'a9');
    await syncAll();
    expect(((await h.b.get(`/api/calendar/events?${range}`)).body as Ev[]).some((e) => e.title === 'Friseur')).toBe(false);
  });

  it('Abgelaufene Google-Freigabe: Status „neu verbinden“ und Hinweis, App läuft weiter', async () => {
    tokens['code-ben'] = 'ben';
    // Refresh-Token ungültig machen
    const { db } = await import('../src/db/db');
    const { encryptSecret } = await import('../src/lib/crypto');
    db().prepare("UPDATE cal_accounts SET refresh_token = ?, expires_at = '2000-01-01T00:00:00Z' WHERE user_id = ?").run(encryptSecret('kaputt'), h.bId);
    await syncAll();
    const cal = await h.b.get('/api/calendar');
    const acc = cal.body.accounts.find((a: { userId: string }) => a.userId === h.bId);
    expect(acc.status).toBe('reauth');
    const n = (await h.b.get('/api/notifications')).body.items as Array<{ title: string }>;
    expect(n.some((x) => /Google/.test(x.title))).toBe(true);
    // Bereits importierte Termine bleiben sichtbar
    expect(((await h.b.get(`/api/calendar/events?${range}`)).body as Ev[]).some((e) => e.key.endsWith(':b2'))).toBe(true);
    // Neu verbinden
    expect(await connect(h.b, 'code-ben')).toContain('google=ok');
    expect((await h.b.get('/api/calendar')).body.accounts.find((a: { userId: string }) => a.userId === h.bId).status).toBe('ok');
  });
});
