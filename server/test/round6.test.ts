import http from 'node:http';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { household, today, addDays, upload, type Household } from './helpers';
import { backupSlots, listBackups, pruneBackups } from '../src/services/backup';
import { autoBackup } from '../src/services/scheduler';
import { defaultHousehold } from '@shared/settings';
import { zonedToUtc } from '@shared/dates';

let h: Household;
beforeAll(async () => {
  h = await household();
  for (const c of [h.a, h.b]) {
    const p = (await c.get('/api/notify/prefs')).body;
    p.quiet.enabled = false;
    for (const t of Object.values(p.types) as Array<{ channels: { app: boolean } }>) t.channels.app = true;
    expect((await c.put('/api/notify/prefs', p)).status).toBe(200);
  }
});

const M4A = Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypM4A '), Buffer.alloc(300, 2)]);
const WEBM_AUDIO = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(300, 3)]);

describe('Chat: Verweise, Abstimmung, Anheften, Suche, Sprachnachricht', () => {
  it('Verweis auf Aufgabe: Titel + Status live, private Aufgabe nicht teilbar', async () => {
    const t = (await h.a.post('/api/tasks', { title: 'Steuer machen', assignee: h.bId })).body;
    const r = await h.a.post('/api/chat', { id: 'r6-ref-1', kind: 'ref', ref: { type: 'task', id: t.id }, text: 'Schaffst du das?' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ref.title).toBe('Steuer machen');
    expect(r.body.ref.state).toBe('open');
    expect(r.body.ref.link).toBe(`/aufgaben?t=${t.id}`);
    await h.b.post(`/api/tasks/${t.id}/complete`, {});
    const seen = (await h.b.get('/api/chat')).body.messages.find((m: { id: string }) => m.id === 'r6-ref-1');
    expect(seen.ref.state).toBe('done');
    const priv = (await h.a.post('/api/tasks', { title: 'Geschenk', visibility: 'private' })).body;
    expect((await h.a.post('/api/chat', { id: 'r6-ref-2', kind: 'ref', ref: { type: 'task', id: priv.id } })).status).toBe(400);
    expect((await h.a.post('/api/chat', { id: 'r6-ref-3', kind: 'ref', ref: { type: 'task', id: 'gibt-es-nicht' } })).status).toBe(404);
  });

  it('Vorschau vor dem Teilen: gleiche Prüfungen wie beim Senden, Nachricht dazu als Text', async () => {
    const t = (await h.a.post('/api/tasks', { title: 'Fahrrad reparieren', assignee: h.bId })).body;
    const pv = await h.a.get(`/api/chat/ref?type=task&id=${t.id}`);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.title).toBe('Fahrrad reparieren');
    expect(pv.body.state).toBe('open');
    const priv = (await h.a.post('/api/tasks', { title: 'Überraschung', visibility: 'private' })).body;
    const p2 = await h.a.get(`/api/chat/ref?type=task&id=${priv.id}`);
    expect(p2.status).toBe(400);
    expect(p2.body.error).toBe('ref_private');
    expect((await h.a.get('/api/chat/ref?type=task&id=gibt-es-nicht')).status).toBe(404);
    expect((await h.a.get('/api/chat/ref?type=quatsch&id=x')).status).toBe(400);
    expect((await h.wall.get(`/api/chat/ref?type=task&id=${t.id}`)).status).toBe(403);
    const sent = await h.a.post('/api/chat', { id: 'r6-ref-msg', kind: 'ref', ref: { type: 'task', id: t.id }, text: 'Machst du das am Samstag?' });
    expect(sent.body.text).toBe('Machst du das am Samstag?');
    expect(sent.body.ref.title).toBe('Fahrrad reparieren');
  });

  it('Verweis auf Termin mit Kategorie-Farbe', async () => {
    const d = addDays(today(), 3);
    const ev = await h.a.post('/api/calendar/events', { id: 'r6-ev-1', calendarId: 'local', title: 'Kino', allDay: false, startDate: d, startTime: '20:00', endTime: '22:00', category: 'freunde', color: '#3d74c5' });
    expect(ev.status, JSON.stringify(ev.body)).toBe(200);
    const r = await h.a.post('/api/chat', { id: 'r6-ref-ev', kind: 'ref', ref: { type: 'event', id: 'l:r6-ev-1' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ref.title).toBe('Kino');
    expect(r.body.ref.link).toContain('/kalender?e=');
  });

  it('Ja/Nein-Abstimmung: abstimmen, ändern, beenden (nur Ersteller), Benachrichtigung', async () => {
    const p = await h.a.post('/api/chat', { id: 'r6-poll', kind: 'poll', poll: { question: 'Pizza heute?', options: ['Ja', 'Nein'] } });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect((await h.a.post('/api/chat', { id: 'r6-poll-x', kind: 'poll', poll: { question: 'Doppelt?', options: ['Ja', 'Ja'] } })).status).toBe(400);
    expect((await h.b.post('/api/chat/r6-poll/vote', { option: 0 })).body.poll.votes[h.bId]).toBe(0);
    expect((await h.b.post('/api/chat/r6-poll/vote', { option: 1 })).body.poll.votes[h.bId]).toBe(1);
    expect((await h.b.post('/api/chat/r6-poll/vote', { option: 7 })).status).toBe(400);
    const notes = (await h.a.get('/api/notifications?all=1')).body.items as Array<{ title: string }>;
    expect(notes.some((n) => n.title.includes('abgestimmt'))).toBe(true);
    expect((await h.b.post('/api/chat/r6-poll/close', { closed: true })).status).toBe(403);
    expect((await h.a.post('/api/chat/r6-poll/close', { closed: true })).body.poll.closedAt).toBeTruthy();
    expect((await h.b.post('/api/chat/r6-poll/vote', { option: 0 })).status).toBe(400);
  });

  it('Anheften, Suche, Standort, Löschen löst Anheften', async () => {
    await h.a.post('/api/chat', { id: 'r6-text', kind: 'text', text: 'WLAN-Passwort steht am Router' });
    await h.b.post('/api/chat/r6-text/pin', { pinned: true });
    expect((await h.a.get('/api/chat')).body.pinned.map((m: { id: string }) => m.id)).toContain('r6-text');
    const s = await h.b.get('/api/chat/search?q=router');
    expect(s.body.results.map((m: { id: string }) => m.id)).toContain('r6-text');
    expect((await h.b.get('/api/chat/search?q=%25')).status).toBe(400);
    expect((await h.b.get('/api/chat/search?q=100%25')).body.results).toHaveLength(0);
    const loc = await h.a.post('/api/chat', { id: 'r6-loc', kind: 'location', location: { lat: 52.52, lon: 13.4, accuracy: 12 } });
    expect(loc.body.location).toEqual({ lat: 52.52, lon: 13.4, accuracy: 12 });
    await h.a.del('/api/chat/r6-text');
    expect((await h.a.get('/api/chat')).body.pinned.map((m: { id: string }) => m.id)).not.toContain('r6-text');
  });

  it('Sprachnachricht: Audio hochladen (m4a/webm), als Bild abgelehnt', async () => {
    const up = await upload(h.a, '/api/chat/upload?kind=audio', {}, { name: 'sprache.m4a', type: 'audio/mp4', data: M4A });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.mime).toBe('audio/mp4');
    const up2 = await upload(h.a, '/api/chat/upload?kind=audio', {}, { name: 'sprache.webm', type: 'audio/webm', data: WEBM_AUDIO });
    expect(up2.status, JSON.stringify(up2.body)).toBe(200);
    expect(up2.body.mime).toBe('audio/webm');
    const msg = await h.a.post('/api/chat', { id: 'r6-voice', kind: 'audio', fileId: up.body.id, duration: 4.2 });
    expect(msg.status, JSON.stringify(msg.body)).toBe(200);
    expect(msg.body.duration).toBe(4.2);
    expect((await h.a.post('/api/chat', { id: 'r6-voice-x', kind: 'image', fileId: up.body.id })).status).toBe(400);
    expect((await upload(h.a, '/api/chat/upload', {}, { name: 'sprache.m4a', type: 'audio/mp4', data: M4A })).status).toBe(400);
  });

  it('Seite erlaubt Mikrofon (Sprachnachricht), Kamera und Standort nur für sich selbst', async () => {
    const r = await h.app.inject({ method: 'GET', url: '/' });
    const pp = String(r.headers['permissions-policy']);
    expect(pp).toContain('microphone=(self)');
    expect(pp).toContain('camera=(self)');
    expect(pp).toContain('geolocation=(self)');
  });

  it('Wandtablet hat keinen Chat', async () => {
    expect((await h.wall.post('/api/chat', { id: 'r6-wall', kind: 'text', text: 'x' })).status).toBe(403);
  });
});

describe('Aufgaben ablehnen', () => {
  it('zurück an die erstellende Person mit Grund + Benachrichtigung; Zuweisung ändern löscht Ablehnung', async () => {
    const t = (await h.a.post('/api/tasks', { title: 'Auto waschen', assignee: h.bId })).body;
    expect((await h.a.post(`/api/tasks/${t.id}/decline`, { reason: 'x' })).status).toBe(403);
    const r = await h.b.post(`/api/tasks/${t.id}/decline`, { reason: 'Keine Zeit' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.assignee).toBe(h.aId);
    expect(r.body.declined.by).toBe(h.bId);
    expect(r.body.declined.reason).toBe('Keine Zeit');
    const notes = (await h.a.get('/api/notifications?all=1')).body.items as Array<{ title: string; link: string }>;
    expect(notes.find((n) => n.title.includes('abgelehnt'))?.link).toBe(`/aufgaben?t=${t.id}`);
    const again = await h.a.patch(`/api/tasks/${t.id}`, { assignee: h.bId });
    expect(again.body.declined).toBeNull();
  });
});

describe('Termine: Farbe + Kategorie', () => {
  it('speichern, ändern, ungültige Farbe abgelehnt; privat → andere Person sieht keine Kategorie', async () => {
    const d = addDays(today(), 5);
    const c = await h.a.post('/api/calendar/events', { id: 'r6-ev-2', calendarId: 'local', title: 'Training', allDay: true, startDate: d, category: 'sport' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    let list = (await h.b.get(`/api/calendar/events?from=${d}&to=${d}`)).body as Array<{ key: string; color: string | null; category: string | null }>;
    expect(list.find((e) => e.key === 'l:r6-ev-2')?.category).toBe('sport');
    await h.a.patch('/api/calendar/events/l:r6-ev-2', { title: 'Training', allDay: true, startDate: d, color: '#d9468a', category: null });
    list = (await h.b.get(`/api/calendar/events?from=${d}&to=${d}`)).body;
    const e = list.find((x) => x.key === 'l:r6-ev-2')!;
    expect(e.color).toBe('#d9468a');
    expect(e.category).toBeNull();
    expect((await h.a.post('/api/calendar/events', { calendarId: 'local', title: 'x', allDay: true, startDate: d, color: 'rot' })).status).toBe(400);
    await h.a.post('/api/calendar/events', { id: 'r6-ev-3', calendarId: 'local', title: 'Arzt', allDay: true, startDate: d, category: 'arzt', private: true });
    const b = (await h.b.get(`/api/calendar/events?from=${d}&to=${d}`)).body.find((x: { key: string }) => x.key === 'l:r6-ev-3');
    expect(b.busyOnly).toBe(true);
    expect(b.category).toBeNull();
  });

  it('Kategorien in den Haushaltseinstellungen: prüfen + ersetzen', async () => {
    const cats = [{ id: 'verein', name: 'Verein', color: '#2f9e6b', icon: 'flag' }];
    const r = await h.a.patch('/api/settings/household', { calendar: { categories: cats } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await h.b.get('/api/me')).body.household.calendar.categories).toEqual(cats);
    expect((await h.a.patch('/api/settings/household', { calendar: { categories: [cats[0], cats[0]] } })).status).toBe(400);
    expect((await h.a.patch('/api/settings/household', { calendar: { categories: [{ ...cats[0], id: 'Gross Buchstaben' }] } })).status).toBe(400);
  });
});

describe('Startseite je Person', () => {
  it('setzen, nur für sich, ungültig abgelehnt, zurück auf Übersicht', async () => {
    expect((await h.a.get('/api/me')).body.startPage).toBeNull();
    expect((await h.a.put('/api/me/start', { page: 'calendar' })).status).toBe(200);
    expect((await h.a.get('/api/me')).body.startPage).toBe('calendar');
    expect((await h.b.get('/api/me')).body.startPage).toBeNull();
    expect((await h.a.put('/api/me/start', { page: 'gibtsnicht' })).status).toBe(400);
    expect((await h.wall.put('/api/me/start', { page: 'tasks' })).status).toBe(403);
    await h.a.put('/api/me/start', { page: null });
    expect((await h.a.get('/api/me')).body.startPage).toBeNull();
  });
});

describe('Sicherung nach Plan', () => {
  let dav: http.Server;
  const got: Array<{ method: string; url: string; auth?: string; size: number }> = [];
  let davFail = 0;
  beforeAll(async () => {
    dav = http.createServer((req, res) => {
      let size = 0;
      req.on('data', (c: Buffer) => (size += c.length));
      req.on('end', () => {
        got.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, size });
        res.statusCode = davFail || (req.method === 'PUT' ? 201 : 204);
        res.end();
      });
    });
    await new Promise<void>((r) => dav.listen(0, '127.0.0.1', () => r()));
  });
  afterAll(() => dav.close());

  it('Zeitpunkte: täglich, 2×, sonntags, aus', () => {
    const b = defaultHousehold().backup;
    expect(backupSlots({ ...b, time: '03:30' }, '2026-12-14')).toEqual([210]);
    expect(backupSlots({ ...b, every: 'twice', time: '15:00' }, '2026-12-14')).toEqual([180, 900]);
    expect(backupSlots({ ...b, every: 'weekly' }, '2026-12-14')).toEqual([]);
    expect(backupSlots({ ...b, every: 'weekly' }, '2026-12-20')).toEqual([210]);
    expect(backupSlots({ ...b, auto: false }, '2026-12-14')).toEqual([]);
  });

  it('läuft zur eingestellten Zeit einmal, mit Fotos-ZIP, Kopie per WebDAV mit Passwort', async () => {
    const base = `http://127.0.0.1:${(dav.address() as { port: number }).port}/sicherung`;
    // Server erlaubt nur https – für den Test direkt in die Einstellungen schreiben
    const { setHousehold, getHousehold, setSecret } = await import('../src/lib/settings');
    setHousehold({ ...getHousehold(), backup: { ...getHousehold().backup, time: '02:00', withFiles: 'weekly', offsite: { enabled: true, url: base, user: 'nudel' } } });
    setSecret('backup.offsite.pass', 'geheim-123');
    const day = today();
    const before = zonedToUtc(day, '01:30', 'Europe/Berlin').getTime();
    expect(await autoBackup(before)).toBeNull();
    const at = zonedToUtc(day, '02:05', 'Europe/Berlin').getTime();
    const made = await autoBackup(at);
    expect(made?.map((m) => m.full)).toEqual([false, true]);
    expect(await autoBackup(at + 60_000)).toBeNull(); // nur einmal je Zeitpunkt
    const puts = got.filter((g) => g.method === 'PUT');
    expect(puts.map((p) => p.url.split('/').pop())).toEqual(made!.map((m) => m.name));
    expect(puts[0].auth).toBe(`Basic ${Buffer.from('nudel:geheim-123').toString('base64')}`);
    expect(puts.every((p) => p.size > 0)).toBe(true);
    const st = (await h.a.get('/api/backups')).body;
    expect(st.lastAuto).toBeTruthy();
    expect(st.lastFull).toBeTruthy();
    expect(st.offsite.last).toBeTruthy();
    expect(st.offsite.hasPassword).toBe(true);
    expect(JSON.stringify(st)).not.toContain('geheim-123');
    expect(st.backups.some((b: { full: boolean }) => b.full)).toBe(true);
  });

  it('Fehler beim zweiten Speicher → gemeldet + Benachrichtigung an Inhaber', async () => {
    davFail = 401;
    const r = await h.a.post('/api/backups/offsite-test', {});
    expect(r.status).toBe(400);
    expect(r.body.message).toContain('Zugangsdaten');
    expect((await h.a.get('/api/backups')).body.offsite.error).toContain('Zugangsdaten');
    const day = addDays(today(), 1);
    await autoBackup(zonedToUtc(day, '02:10', 'Europe/Berlin').getTime());
    const notes = (await h.a.get('/api/notifications?all=1')).body.items as Array<{ title: string; body: string }>;
    expect(notes.some((n) => n.title.includes('Sicherung') && n.body.includes('Zugangsdaten'))).toBe(true);
    davFail = 0;
  });

  it('Einstellungen: nur https als Ziel, Passwort nie zurück, Aufräumen behält die neuesten', async () => {
    expect((await h.a.patch('/api/settings/household', { backup: { offsite: { enabled: true, url: 'http://unsicher.example', user: '' } } })).status).toBe(400);
    expect((await h.a.patch('/api/settings/household', { backup: { keepDays: 1 } })).status).toBe(400);
    expect((await h.a.put('/api/backups/offsite-password', { password: 'neu-456' })).status).toBe(200);
    expect(JSON.stringify((await h.a.get('/api/backups')).body)).not.toContain('neu-456');
    const full = await h.a.post('/api/backups', { full: true });
    expect(full.status).toBe(200);
    expect(full.body.name).toMatch(/\.zip$/);
    const dl = await h.app.inject({ method: 'GET', url: `/api/backups/${full.body.name}`, headers: { cookie: h.a.cookie } });
    expect(dl.headers['content-type']).toBe('application/zip');
    const n = listBackups().length;
    pruneBackups(3);
    expect(listBackups().length).toBe(n); // alles jünger als 3 Tage
  });
});
