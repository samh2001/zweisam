import { describe, it, expect, beforeAll } from 'vitest';
import { Client, household, PW_A, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});

describe('Konten, Sitzungen, Zugriff', () => {
  it('Einrichtung geht nur einmal', async () => {
    const c = new Client(h.app);
    const r = await c.post('/api/setup', { token: 'TEST-SETUP-CODE', household: 'X', username: 'mallory', password: 'irgendwas-langes-1', profile: { name: 'M', color: '#000000' } });
    expect(r.status).toBe(403);
  });

  it('keine öffentliche Registrierung, höchstens zwei Personen', async () => {
    const r = await h.a.post('/api/invites');
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('household_full');
  });

  it('ohne Anmeldung kein Zugriff auf Daten', async () => {
    const c = new Client(h.app);
    for (const url of ['/api/tasks', '/api/shopping', '/api/finance/tx', '/api/calendar/events?from=2026-01-01&to=2026-01-31', '/api/me', '/api/stars'])
      expect((await c.get(url)).status, url).toBe(401);
  });

  it('Symbole (Icons/Gemischt/Emojis) gelten je Person', async () => {
    expect((await h.a.get('/api/me')).body.user.glyphs).toBe('hybrid');
    expect((await h.a.patch('/api/me/profile', { glyphs: 'icons' })).status).toBe(200);
    expect((await h.a.patch('/api/me/profile', { glyphs: 'bunt' })).status).toBe(400);
    expect((await h.a.get('/api/me')).body.user.glyphs).toBe('icons');
    expect((await h.b.get('/api/me')).body.user.glyphs).toBe('hybrid');
  });

  it('Aussehen je Person: eigenes Design gilt nur für diese Person', async () => {
    expect((await h.a.get('/api/me')).body.design).toBe(null);
    const base = (await h.a.get('/api/me')).body.household.design;
    const mine = { ...base, theme: 'dark', palette: base.palette };
    expect((await h.a.put('/api/me/design', { design: mine })).status).toBe(200);
    expect((await h.a.get('/api/me')).body.design.theme).toBe('dark');
    expect((await h.b.get('/api/me')).body.design).toBe(null);
    expect((await h.a.put('/api/me/design', { design: { ...base, theme: 'bunt' } })).status).toBe(400);
    expect((await h.a.put('/api/me/design', { design: null })).status).toBe(200);
    expect((await h.a.get('/api/me')).body.design).toBe(null);
  });

  it('Schnellaktionen der Übersicht je Person wählbar, sortierbar, zurücksetzbar', async () => {
    const quick = async (c: typeof h.a) => (await c.get('/api/me')).body.user.quick;
    expect(await quick(h.a)).toBe(null);
    expect((await h.a.patch('/api/me/profile', { quick: ['star', 'task', 'star'] })).status).toBe(200);
    expect(await quick(h.a)).toEqual(['star', 'task']);
    expect(await quick(h.b)).toBe(null);
    await h.a.patch('/api/me/profile', { name: 'Anna' }); // anderes Feld lässt die Auswahl stehen
    expect(await quick(h.a)).toEqual(['star', 'task']);
    expect((await h.a.patch('/api/me/profile', { quick: ['gibtsnicht'] })).status).toBe(400);
    expect((await h.a.patch('/api/me/profile', { quick: [] })).status).toBe(400);
    await h.a.patch('/api/me/profile', { quick: null });
    expect(await quick(h.a)).toBe(null);
  });

  it('Untere Leiste je Person wählbar, sortierbar, zurücksetzbar', async () => {
    expect((await h.a.get('/api/me')).body.user.navBar).toBe(null);
    expect((await h.a.patch('/api/me/profile', { navBar: ['meals', 'shopping', 'dashboard'] })).status).toBe(200);
    expect((await h.a.get('/api/me')).body.user.navBar).toEqual(['meals', 'shopping', 'dashboard']);
    expect((await h.b.get('/api/me')).body.user.navBar).toBe(null);
    expect((await h.a.patch('/api/me/profile', { navBar: ['meals', 'tasks', 'shopping', 'calendar', 'waste', 'board'] })).status).toBe(400);
    expect((await h.a.patch('/api/me/profile', { navBar: ['gibtsnicht'] })).status).toBe(400);
    expect((await h.a.patch('/api/me/profile', { navBar: null })).status).toBe(200);
    expect((await h.a.get('/api/me')).body.user.navBar).toBe(null);
  });

  it('Sitzungs-Cookie ist HttpOnly und SameSite', async () => {
    const c = new Client(h.app);
    const r = await c.post('/api/auth/login', { username: 'anna', password: PW_A });
    expect(r.status).toBe(200);
    const sc = String(r.headers['set-cookie']);
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Lax/i);
  });

  it('falsches Passwort wird abgelehnt', async () => {
    const c = new Client(h.app);
    const r = await c.post('/api/auth/login', { username: 'anna', password: 'falsch-falsch-falsch' });
    expect(r.status).toBe(401);
  });

  it('Anfragen von fremden Seiten (CSRF) werden abgelehnt', async () => {
    const r = await h.a.post('/api/shopping', { name: 'Milch', via: 'manual' }, { 'sec-fetch-site': 'cross-site', origin: 'https://boese.example' });
    expect(r.status).toBe(403);
  });

  it('Wandtablet: keine persönlichen Funktionen, PIN für Finanzen', async () => {
    expect((await h.wall.post('/api/invites')).status).toBe(403);
    expect((await h.wall.get('/api/finance/tx')).status).toBe(403);
    h.wall.acting = h.aId;
    const bad = await h.wall.post('/api/wall/elevate', { userId: h.aId, pin: '0000' });
    expect(bad.status).toBe(403);
    const ok = await h.wall.post('/api/wall/elevate', { userId: h.aId, pin: '1234' });
    expect(ok.status).toBe(200);
    expect((await h.wall.get('/api/finance/tx')).status).toBe(200);
    await h.wall.post('/api/wall/lock');
    expect((await h.wall.get('/api/finance/tx')).status).toBe(403);
    h.wall.acting = null;
  });

  it('Wandtablet-Sitzung bleibt bestehen (lange Laufzeit)', async () => {
    const me = await h.wall.get('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.kind).toBe('wall');
    expect(me.body.members).toHaveLength(2);
  });

  it('PIN wird nach 5 Fehlversuchen gesperrt', async () => {
    h.wall.acting = h.bId;
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await h.wall.post('/api/wall/elevate', { userId: h.bId, pin: '0000' })).status;
    expect(last).toBe(429);
    const right = await h.wall.post('/api/wall/elevate', { userId: h.bId, pin: '5678' });
    expect(right.status).toBe(429);
    h.wall.acting = null;
  });

  it('Passwortbestätigung für Wiederherstellen/Löschen wird wirklich geprüft', async () => {
    const r = await h.b.post('/api/me/delete', { password: 'falsches-passwort', confirm: 'LÖSCHEN' });
    expect(r.status).toBe(401);
  });

  it('Gleiche Anfrage mit Idempotency-Key wird nur einmal ausgeführt', async () => {
    const key = 'idem-test-0001';
    const r1 = await h.a.post('/api/shopping', { name: 'Hafermilch', via: 'manual' }, { 'idempotency-key': key });
    const r2 = await h.a.post('/api/shopping', { name: 'Hafermilch', via: 'manual' }, { 'idempotency-key': key });
    expect(r1.status).toBe(200);
    expect(r2.body.item?.id ?? r2.body.id).toBe(r1.body.item?.id ?? r1.body.id);
    const list = await h.a.get('/api/shopping');
    const items = (list.body.items ?? list.body).filter((i: { name: string }) => i.name === 'Hafermilch');
    expect(items).toHaveLength(1);
    expect(items[0].qty ?? 1).toBe(1);
  });
});
