/** Runde 17: Standort-Verlauf und Hintergrund-Sender, Anrufe, Zwei-Faktor-Anmeldung, Versuchs-Begrenzung */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { Client, household, PW_A, PW_B, today, upload, type Household } from './helpers';
import { resetAllLimits } from '../src/lib/auth';
import { totpAt, totpStep } from '../src/lib/totp';
import { sweepCalls, RING_MS, SILENT_MS } from '../src/routes/calls';
import { db } from '../src/db/db';
import { config } from '../src/config';
import { iceServers } from '../src/services/turn';
import { cleanup } from '../src/services/scheduler';

let h: Household;
beforeAll(async () => {
  h = await household();
});
beforeEach(() => resetAllLimits());

const basic = (pw: string) => ({ authorization: `Basic ${Buffer.from(`zweisam:${pw}`).toString('base64')}` });
const sec = (minAgo: number) => Math.floor(Date.now() / 1000) - minAgo * 60;
const route = async (c: Client, day = today()) => (await c.get(`/api/location/route?day=${day}`)).body.people as Array<{ userId: string; points: Array<{ lat: number; at: string; until: string }> }>;

describe('Standort: Route und Hintergrund', () => {
  it('Route nur, wenn die Person sie selbst einschaltet; Halte werden zusammengefasst; Ausschalten löscht', async () => {
    expect((await h.a.put('/api/location/history', { on: true })).status).toBe(403);
    await h.a.put('/api/location/sharing', { on: true });
    await h.a.post('/api/location', { lat: 52.5, lon: 13.4, accuracy: 10 });
    expect((await route(h.b)).find((p) => p.userId === h.aId)).toBeUndefined();
    await h.a.put('/api/location/history', { on: true });
    for (const lat of [52.5, 52.50005, 52.51]) await h.a.post('/api/location', { lat, lon: 13.4, accuracy: 10 });
    await h.a.post('/api/location', { lat: 52.9, lon: 13.4, accuracy: 900 }); // Funkzelle → nicht in die Route
    const seen = (await route(h.b)).find((p) => p.userId === h.aId)!;
    expect(seen.points.map((p) => p.lat)).toEqual([52.5, 52.51]);
    expect((await h.wall.get(`/api/location/route?day=${today()}`)).status).toBe(403);
    await h.a.put('/api/location/history', { on: false });
    expect((await route(h.a)).find((p) => p.userId === h.aId)!.points).toEqual([]);
  });

  it('OwnTracks: eigener Schlüssel, nur Melden; Nachgereichtes überschreibt die neuere Position nicht', async () => {
    await h.a.put('/api/location/history', { on: true });
    const s = (await h.a.post('/api/location/sender')).body;
    expect(s.url).toMatch(/\/api\/location\/track$/);
    const anon = new Client(h.app);
    const msg = (o: object) => ({ _type: 'location', lat: 48.1, lon: 11.5, acc: 12, batt: 55, bs: 1, tst: sec(1), ...o });
    expect((await anon.post('/api/location/track', msg({}))).status).toBe(401);
    expect((await anon.post('/api/location/track', msg({}), basic('falsch'))).status).toBe(401);
    const db0 = db().prepare('SELECT token_hash FROM location_senders').get() as { token_hash: string };
    expect(db0.token_hash).not.toContain(s.password);
    expect((db().prepare("SELECT COUNT(*) n FROM idempotency WHERE body LIKE ?").get(`%${s.password}%`) as { n: number }).n).toBe(0);
    // die frühere Meldung von oben zurücksetzen
    await h.a.put('/api/location/sharing', { on: false });
    await h.a.put('/api/location/sharing', { on: true });
    await h.a.put('/api/location/history', { on: true });
    const ok = await anon.post('/api/location/track', msg({}), basic(s.password));
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual([]);
    await anon.post('/api/location/track', msg({ lat: 48.0, tst: sec(3) }), basic(s.password));
    const me = (await h.b.get('/api/location')).body.people.find((p: { userId: string }) => p.userId === h.aId);
    expect(me.position.lat).toBe(48.1);
    expect(me.position.battery).toBe(0.55);
    expect(me.background.lastAt).toBeTruthy();
    // der Schlüssel öffnet sonst nichts
    expect((await anon.get('/api/location', basic(s.password))).status).toBe(401);
    // andere Meldungsarten und „Teilen aus“: angenommen, aber verworfen
    expect((await anon.post('/api/location/track', { _type: 'status' }, basic(s.password))).status).toBe(200);
    await h.a.put('/api/location/sharing', { on: false });
    expect((await anon.post('/api/location/track', msg({}), basic(s.password))).status).toBe(200);
    expect(db().prepare('SELECT COUNT(*) n FROM locations WHERE user_id = ?').get(h.aId)).toEqual({ n: 0 });
    await h.a.del('/api/location/sender');
    expect((await anon.post('/api/location/track', msg({}), basic(s.password))).status).toBe(401);
  });

  it('Verlauf wird nach 14 Tagen gelöscht', async () => {
    const old = new Date(Date.now() - 15 * 86400_000).toISOString();
    db().prepare('INSERT INTO location_points (user_id, lat, lon, at, until) VALUES (?, 1, 1, ?, ?)').run(h.bId, old, old);
    cleanup();
    expect(db().prepare('SELECT COUNT(*) n FROM location_points WHERE user_id = ?').get(h.bId)).toEqual({ n: 0 });
  });
});

describe('Anrufe', () => {
  const cur = async (c: Client) => (await c.get('/api/calls/current')).body.call;

  it('klingelt nur bei der anderen Person, Verbindungsdaten gehen nur an die Gegenseite, Auflegen beendet', async () => {
    const c = (await h.a.post('/api/calls', { video: true })).body;
    expect(c).toMatchObject({ role: 'caller', state: 'ringing', video: true });
    expect(await cur(h.a)).toBeNull();
    expect((await cur(h.b)).id).toBe(c.id);
    expect((await h.wall.get('/api/calls/current')).status).toBe(403);
    expect((await h.wall.get(`/api/calls/${c.id}`)).status).toBe(403);
    expect((await h.a.post(`/api/calls/${c.id}/accept`)).status).toBe(403);
    // Der Anrufer legt sein Angebot schon beim Klingeln ab; heraus gibt es das erst dem Gerät, das annimmt
    expect((await h.a.post(`/api/calls/${c.id}/signal`, { data: '{"x":0}' })).status).toBe(200);
    expect((await h.b.get(`/api/calls/${c.id}`)).body).toMatchObject({ call: { state: 'ringing' }, signals: [], next: 0 });
    expect((await h.b.post(`/api/calls/${c.id}/signal`, { data: '{}' })).status).toBe(409);
    expect((await h.b.post(`/api/calls/${c.id}/accept`)).body).toMatchObject({ state: 'active', role: 'callee', signals: ['{"x":0}'], next: 1 });
    // zweites Gerät von Ben: hört auf zu klingeln, bekommt nichts und kann nichts senden
    const b2 = new Client(h.app);
    await b2.post('/api/auth/login', { username: 'ben', password: PW_B });
    expect((await b2.get(`/api/calls/${c.id}`)).body).toMatchObject({ call: { state: 'ended', end: 'elsewhere' }, signals: [] });
    expect((await b2.post(`/api/calls/${c.id}/signal`, { data: '{}' })).status).toBe(409);
    expect((await b2.post(`/api/calls/${c.id}/end`)).status).toBe(409);
    await h.a.post(`/api/calls/${c.id}/signal`, { data: '{"x":1}' });
    await h.a.post(`/api/calls/${c.id}/signal`, { data: '{"x":2}' });
    expect((await h.b.get(`/api/calls/${c.id}?after=2`)).body).toMatchObject({ signals: ['{"x":2}'], next: 3 });
    expect((await h.a.get(`/api/calls/${c.id}`)).body.signals).toEqual([]);
    await h.b.post(`/api/calls/${c.id}/end`);
    expect((await h.a.get(`/api/calls/${c.id}`)).body.call).toMatchObject({ state: 'ended', end: 'hangup' });
  });

  it('beide rufen gleichzeitig an → verbunden; Abreißen, Ablehnen und Verpassen', async () => {
    const c = (await h.a.post('/api/calls', { video: false })).body;
    expect((await h.b.post('/api/calls', { video: false })).body).toMatchObject({ id: c.id, role: 'callee', state: 'active' });
    sweepCalls(Date.now() + SILENT_MS + 1000);
    expect((await h.a.get(`/api/calls/${c.id}`)).body.call.end).toBe('lost');
    const d = (await h.a.post('/api/calls', { video: false })).body;
    await h.b.post(`/api/calls/${d.id}/end`);
    expect((await h.a.get(`/api/calls/${d.id}`)).body.call.end).toBe('declined');
    const e = (await h.a.post('/api/calls', { video: true })).body;
    sweepCalls(Date.now() + RING_MS + 1000);
    expect((await h.a.get(`/api/calls/${e.id}`)).body.call.end).toBe('missed');
    expect((await h.b.get('/api/notifications')).body.items.some((n: { title: string }) => n.title === 'Verpasster Videoanruf von Anna')).toBe(true);
  });
});

describe('Anmeldung absichern', () => {
  it('Zwei-Faktor: ohne Code kein Einlass, Code nur einmal, Notfallcode nur einmal, Ausschalten nur mit Passwort', async () => {
    expect((await h.b.post('/api/me/2fa/start', { password: 'falsch' })).status).toBe(403);
    const s = (await h.b.post('/api/me/2fa/start', { password: PW_B })).body;
    expect((await h.b.post('/api/me/2fa/confirm', { code: '000000' })).status).toBe(400);
    const step = totpStep();
    const { recovery } = (await h.b.post('/api/me/2fa/confirm', { code: totpAt(s.secret, step) })).body;
    expect(recovery).toHaveLength(8);
    expect((await h.b.get('/api/me')).body.twoFactor).toBe(true);
    const raw = db().prepare('SELECT totp_secret, totp_recovery FROM users WHERE id = ?').get(h.bId) as { totp_secret: string; totp_recovery: string };
    expect(raw.totp_secret).toMatch(/^enc:/);
    expect(raw.totp_recovery).not.toContain(recovery[0].replace('-', ''));
    const c = new Client(h.app);
    const login = (code?: string, password = PW_B) => c.post('/api/auth/login', { username: 'ben', password, ...(code ? { code } : {}) });
    expect((await login()).body.error).toBe('code_required');
    expect((await login(undefined, 'falsch')).body.error).toBe('unauthorized');
    expect(c.cookie).toBe('');
    expect((await login(totpAt(s.secret, step))).body.error).toBe('bad_code'); // schon benutzt
    expect((await login(totpAt(s.secret, step + 1))).status).toBe(200);
    expect((await login(recovery[0].toLowerCase())).status).toBe(200);
    expect((await login(recovery[0])).status).toBe(401);
    // Wandtablet zurückwandeln umgeht den zweiten Faktor nicht
    expect((await h.wall.post('/api/wall/leave', { username: 'ben', password: PW_B })).body.error).toBe('code_required');
    expect((await h.b.post('/api/me/2fa/off', { password: 'falsch' })).status).toBe(403);
    expect((await h.b.post('/api/me/2fa/off', { password: PW_B })).status).toBe(200);
    expect((await login()).status).toBe(200);
  });

  it('Viele Versuche gleichzeitig und am Wandtablet werden gebremst', async () => {
    const c = new Client(h.app);
    const r = await Promise.all(Array.from({ length: 20 }, () => c.post('/api/auth/login', { username: 'anna', password: 'falsch' })));
    expect(r.filter((x) => x.status === 401)).toHaveLength(8);
    expect(r.filter((x) => x.status === 429)).toHaveLength(12);
    expect((await h.wall.post('/api/wall/leave', { username: 'anna', password: PW_A })).status).toBe(429);
  }, 20000);

  it('Neue Anmeldung wird gemeldet', async () => {
    const c = new Client(h.app);
    await c.post('/api/auth/login', { username: 'anna', password: PW_A });
    const n = (await h.a.get('/api/notifications')).body.items.find((x: { title: string }) => x.title === 'Neue Anmeldung');
    expect(n.link).toBe('/einstellungen/sitzungen');
  });
});

it('Sprachnachricht als WAV wird angenommen', async () => {
  const wav = Buffer.alloc(100);
  wav.write('RIFF', 0);
  wav.write('WAVEfmt ', 8);
  const r = await upload(h.a, '/api/chat/upload?kind=audio', {}, { name: 'a.wav', type: 'audio/wav', data: wav });
  expect(r.body.mime).toBe('audio/wav');
});

it('Anruf-Vermittler: beide Wege (443/UDP und 3478) mit kurzlebigen Zugangsdaten', () => {
  const before = { ...config.turn };
  Object.assign(config.turn, { host: 'zuhause.example', port: 3478, altPort: 443 });
  const [stun, turn] = iceServers(60);
  Object.assign(config.turn, before);
  expect(stun.urls).toEqual(['stun:zuhause.example:443']);
  expect(turn.urls).toEqual(['turn:zuhause.example:443?transport=udp', 'turn:zuhause.example:3478?transport=udp', 'turn:zuhause.example:3478?transport=tcp']);
  expect(Number(turn.username!.split(':')[0])).toBeLessThan(Date.now() / 1000 + 61);
});
