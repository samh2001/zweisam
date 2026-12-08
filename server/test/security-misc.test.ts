import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Client, household, upload, PNG_1PX, today, addDays, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});

/** Alle API-Routen aus dem Quelltext – neue Routen werden automatisch mitgeprüft. */
function allRoutes(): Array<{ method: string; url: string }> {
  const dir = path.join(__dirname, '../src/routes');
  const out: Array<{ method: string; url: string }> = [];
  for (const f of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/(?:app|sub)\.(get|post|put|patch|delete)\('(\/api\/[^']+)'/g)) out.push({ method: m[1].toUpperCase(), url: m[2] });
  }
  return out;
}

const PUBLIC = new Set([
  'GET /api/health',
  'GET /api/version',
  'GET /api/setup/status',
  'POST /api/setup',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/invites/:code',
  'POST /api/invites/:code/accept',
  'GET /api/google/callback',
  'GET /api/whatsapp/webhook',
  'POST /api/whatsapp/webhook',
]);

describe('Zugriffsschutz für alle Routen', () => {
  it('ohne Anmeldung: jede nicht-öffentliche Route antwortet 401', async () => {
    const routes = allRoutes();
    expect(routes.length).toBeGreaterThan(150);
    const anon = new Client(h.app);
    const leaks: string[] = [];
    for (const r of routes) {
      const key = `${r.method} ${r.url}`;
      if (PUBLIC.has(key)) continue;
      const url = r.url
        .replace(/:key/g, 'l:00000000-0000-4000-8000-000000000000')
        .replace(/:scope/g, 'wall')
        .replace(/:name/g, 'zweisam-20260101-000000.db.gz')
        .replace(/:[a-zA-Z]+/g, '00000000-0000-4000-8000-000000000000');
      const res = await anon.call(r.method, url, r.method === 'GET' || r.method === 'DELETE' ? undefined : {});
      if (res.status !== 401) leaks.push(`${key} → ${res.status}`);
    }
    expect(leaks).toEqual([]);
  });

  it('öffentliche Routen geben keine Daten preis', async () => {
    const anon = new Client(h.app);
    const inv = await anon.get('/api/invites/ungueltiger-code-123');
    expect(inv.body).toEqual({ valid: false, household: null, inviter: null });
    const st = await anon.get('/api/setup/status');
    expect(Object.keys(st.body).sort()).toEqual(['needsToken', 'setUp']);
  });

  it('Sicherheits-Header sind gesetzt', async () => {
    const r = await h.a.get('/api/me');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(String(r.headers['cache-control'])).toMatch(/no-store/);
  });
});

describe('Essensplanung', () => {
  it('Gericht mit Zutaten, Planung, Zutaten auf die Einkaufsliste (ohne Duplikate)', async () => {
    const d = await h.a.post('/api/dishes', {
      name: 'Spaghetti Bolognese',
      ingredients: [
        { name: 'Spaghetti', qty: 500, unit: 'g' },
        { name: 'Tomaten', qty: 2, unit: 'Dose' },
      ],
    });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const m = await h.b.post('/api/meals', { date: addDays(today(), 1), slot: 'dinner', dishId: d.body.id });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.body.title).toBe('Spaghetti Bolognese');
    const list = await h.a.get(`/api/meals?from=${today()}&to=${addDays(today(), 7)}`);
    expect(JSON.stringify(list.body)).toContain('Spaghetti Bolognese');
    await h.a.post('/api/shopping', { name: 'tomaten', via: 'manual' });
    const s = await h.b.post('/api/meals/to-shopping', { items: d.body.ingredients });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.merged).toBe(1);
    const shop = (await h.a.get('/api/shopping')).body as Array<{ name: string; status: string }>;
    expect(shop.filter((i) => i.name.toLowerCase() === 'tomaten' && i.status === 'open')).toHaveLength(1);
    expect(shop.filter((i) => i.name === 'Spaghetti')).toHaveLength(1);
  });
});

describe('Pinnwand, Countdowns, Dokumente', () => {
  it('Notiz mit Ablaufdatum verschwindet danach', async () => {
    const p = await h.a.post('/api/pins', { text: 'Handwerker kommt', expiresAt: addDays(today(), -1) });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const q = await h.a.post('/api/pins', { text: 'Paket bei Nachbarn', expiresAt: addDays(today(), 2) });
    const list = (await h.b.get('/api/pins')).body as Array<{ id: string }>;
    expect(list.some((x) => x.id === p.body.id)).toBe(false);
    expect(list.some((x) => x.id === q.body.id)).toBe(true);
    expect(((await h.b.get('/api/pins?expired=true')).body as Array<{ id: string }>).some((x) => x.id === p.body.id)).toBe(true);
  });

  it('Foto-Notiz und Countdown', async () => {
    const f = await upload(h.a, '/api/files', {}, { name: 'foto.png', type: 'image/png', data: PNG_1PX });
    const p = await h.a.post('/api/pins', { text: '', photo: f.body.id });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const c = await h.a.post('/api/countdowns', { title: 'Urlaub Ostsee', date: addDays(today(), 40), kind: 'vacation', icon: 'plane', color: '#3d74c5' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const b = await h.a.post('/api/countdowns', { title: 'Geburtstag Ben', date: '1990-03-02', kind: 'birthday', yearly: true, icon: 'cake', color: '#e8684a', personId: h.bId });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const list = (await h.b.get('/api/countdowns')).body as Array<{ title: string; date: string; yearly: boolean; personId: string | null }>;
    const bd = list.find((x) => x.title === 'Geburtstag Ben')!;
    expect(bd).toMatchObject({ date: '1990-03-02', yearly: true, personId: h.bId });
  });

  it('Privates Dokument: nur für die eigene Person, Datei geschützt', async () => {
    const f = await upload(h.a, '/api/files', {}, { name: 'vertrag.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n%%EOF\n') });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    const d = await h.a.post('/api/documents', { title: 'Arbeitsvertrag', category: 'Verträge', fileId: f.body.id, visibility: 'private' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(((await h.b.get('/api/documents')).body as Array<{ id: string }>).some((x) => x.id === d.body.id)).toBe(false);
    expect((await h.b.get(`/api/files/${f.body.id}`)).status).toBe(403);
    expect((await h.wall.get(`/api/files/${f.body.id}`)).status).toBe(403);
    expect((await h.a.get(`/api/files/${f.body.id}`)).status).toBe(200);
  });
});
