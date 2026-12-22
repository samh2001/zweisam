import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import { household, today, type Household } from './helpers';
import { config } from '../src/config';
import { digests } from '../src/services/scheduler';
import { processDeliveries } from '../src/services/notify';

let h: Household;
let mock: http.Server;
const sent: Array<{ to: string; template: string; params: string[] }> = [];

beforeAll(async () => {
  mock = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const b = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (req.headers.authorization !== 'Bearer wa-test-token') {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 190, message: 'Invalid OAuth access token' } }));
    }
    sent.push({ to: b.to, template: b.template.name, params: (b.template.components?.[0]?.parameters ?? []).map((p: { text: string }) => p.text) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }));
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
  config.whatsapp.apiBase = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
  h = await household();
});
afterAll(async () => {
  await new Promise((r) => mock.close(r));
});

type N = { id: string; type: string; title: string; body: string; readAt: string | null; deliveries: Array<{ channel: string; status: string; error: string | null }> };
const list = async (c: Household['a']) => (await c.get('/api/notifications')).body as { items: N[]; unread: number };

async function setPrefs(c: Household['a'], patch: (p: any) => void) {
  const p = (await c.get('/api/notify/prefs')).body;
  patch(p);
  const r = await c.put('/api/notify/prefs', p);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

describe('Benachrichtigungen', () => {
  // Standard-Ruhezeit (22–7 Uhr) abschalten, damit die Tests nicht von der Uhrzeit abhängen;
  // die Ruhezeit selbst prüft ein eigener Test weiter unten.
  beforeAll(async () => {
    for (const c of [h.a, h.b]) await setPrefs(c, (p) => (p.quiet.enabled = false));
  });

  it('Benachrichtigungszentrale: ungelesen, gelesen, alle gelesen', async () => {
    await h.b.post('/api/stars', { to: h.aId, reason: 'Müll rausgebracht' });
    let l = await list(h.a);
    expect(l.unread).toBe(1);
    expect(l.items[0].type).toBe('star');
    await h.a.post(`/api/notifications/${l.items[0].id}/read`);
    expect((await list(h.a)).unread).toBe(0);
    await h.b.post('/api/stars', { to: h.aId, reason: 'Kaffee' });
    await h.b.post('/api/stars', { to: h.aId, reason: 'Wäsche' });
    expect((await h.a.get('/api/notifications/unread')).body.unread).toBe(2);
    await h.a.post('/api/notifications/read-all');
    expect((await list(h.a)).unread).toBe(0);
  });

  it('Push ohne angemeldetes Gerät: ehrlicher Status „übersprungen“ mit Grund statt „gesendet“', async () => {
    const l = await list(h.a);
    const d = l.items[0].deliveries.find((x) => x.channel === 'push')!;
    expect(d.status).toBe('skipped');
    expect(d.error).toBeTruthy();
    // Test-Push wird mit klarer Meldung abgelehnt
    const t = await h.a.post('/api/notify/test', { channel: 'push' });
    expect(t.status).toBe(400);
    expect(t.body.error).toBe('no_push');
  });

  it('WhatsApp nicht eingerichtet: Zustellung wird als fehlgeschlagen angezeigt', async () => {
    const r = await h.a.put('/api/me/whatsapp', { phone: '0151 2345678', consent: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await setPrefs(h.a, (p) => (p.types.star.channels.whatsapp = true));
    await h.b.post('/api/stars', { to: h.aId, reason: 'Pflanzen gegossen' });
    await processDeliveries();
    const n = (await list(h.a)).items.find((x) => x.body === 'Pflanzen gegossen')!;
    const wa = n.deliveries.find((x) => x.channel === 'whatsapp')!;
    expect(wa.status).toBe('failed');
    expect(wa.error).toBe('WhatsApp ist nicht eingerichtet');
    expect((await h.a.post('/api/notify/test', { channel: 'whatsapp' })).body.error).toBe('no_whatsapp');
  });

  it('WhatsApp ohne Einwilligung wird nicht gespeichert', async () => {
    const r = await h.b.put('/api/me/whatsapp', { phone: '+49 151 9999999', consent: false });
    expect(r.status).toBe(400);
  });

  it('WhatsApp eingerichtet: Testnachricht per Vorlage, Status per Webhook (signiert)', async () => {
    const s = await h.a.put('/api/settings/integrations/whatsapp', {
      phoneNumberId: '1234567890',
      token: 'wa-test-token',
      appSecret: 'wa-app-secret',
      verifyToken: 'verify-token-123',
    });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    // Geheimnisse kommen nie zurück
    const ig = await h.a.get('/api/settings/integrations');
    expect(JSON.stringify(ig.body)).not.toContain('wa-test-token');
    expect(JSON.stringify(ig.body)).not.toContain('wa-app-secret');

    const t = await h.a.post('/api/notify/test', { channel: 'whatsapp' });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect(t.body.deliveries[0].status).toBe('sent');
    const msg = sent.at(-1)!;
    expect(msg.to).toBe('491512345678');
    expect(msg.template).toBe('zweisam_hinweis');
    // oben die Kategorie, darunter der Inhalt
    expect(msg.params[0]).toBe('Zweisam');
    expect(msg.params[1]).toContain('Testnachricht');

    // Webhook-Prüfung durch Meta
    const v = await h.app.inject({ method: 'GET', url: '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-token-123&hub.challenge=4711' });
    expect(v.body).toBe('4711');
    const bad = await h.app.inject({ method: 'GET', url: '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=falsch&hub.challenge=1' });
    expect(bad.statusCode).toBe(403);

    // Zustellstatus „delivered“
    const payload = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: `wamid.${sent.length}`, status: 'delivered' }] } }] }] });
    const sig = 'sha256=' + crypto.createHmac('sha256', 'wa-app-secret').update(payload).digest('hex');
    const forged = await h.app.inject({ method: 'POST', url: '/api/whatsapp/webhook', payload, headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' } });
    expect(forged.statusCode).toBe(401);
    const ok = await h.app.inject({ method: 'POST', url: '/api/whatsapp/webhook', payload, headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig } });
    expect(ok.statusCode).toBe(200);
    const n = (await h.a.get(`/api/notifications/${t.body.id}`)).body as N;
    expect(n.deliveries[0].status).toBe('delivered');
    const ch = await h.a.get('/api/notify/channels');
    expect(ch.body.whatsapp.verified).toBeTruthy();
  });

  it('Vertrauliche Inhalte reduziert senden', async () => {
    await setPrefs(h.a, (p) => {
      p.reduceSensitive = true;
      p.types.case.channels.whatsapp = true;
    });
    const typeId = ((await h.b.get('/api/forms')).body as Array<{ id: string; key: string }>).find((f) => f.key === 'repair')!.id;
    await h.b.post('/api/cases', { typeId, data: { object: 'Duschkopf', defect: 'verkalkt' }, to: h.aId });
    await processDeliveries();
    const msg = sent.at(-1)!;
    expect(msg.params.join(' ')).not.toContain('Duschkopf');
    expect(msg.params[0]).toBe('Büro');
  });

  it('Ruhezeit: Push/WhatsApp warten bis zum Ende, App-Hinweis sofort', async () => {
    await setPrefs(h.a, (p) => (p.quiet = { enabled: true, from: '00:00', to: '23:59' }));
    const before = sent.length;
    await h.b.post('/api/stars', { to: h.aId, reason: 'Nachts' });
    await processDeliveries();
    expect(sent.length).toBe(before);
    const n = (await list(h.a)).items.find((x) => x.body === 'Nachts')!;
    expect(n).toBeTruthy();
    expect(n.deliveries.find((x) => x.channel === 'whatsapp')!.status).toBe('queued');
    await setPrefs(h.a, (p) => (p.quiet = { enabled: false, from: '22:00', to: '07:00' }));
  });

  it('Stummschalten: Zustellung wird übersprungen (und so angezeigt)', async () => {
    await h.a.post('/api/notify/mute', { until: new Date(Date.now() + 3600_000).toISOString() });
    await h.b.post('/api/stars', { to: h.aId, reason: 'Leise' });
    const n = (await list(h.a)).items.find((x) => x.body === 'Leise')!;
    expect(n.deliveries.every((x) => x.status === 'skipped')).toBe(true);
    await h.a.post('/api/notify/mute', { until: null });
  });

  it('Abgeschaltete Art erzeugt keine Benachrichtigung', async () => {
    await setPrefs(h.b, (p) => (p.types.star.enabled = false));
    const before = (await list(h.b)).items.length;
    await h.a.post('/api/stars', { to: h.bId, reason: 'Still' });
    expect((await list(h.b)).items.length).toBe(before);
  });

  it('Tagesübersicht nur, wenn es etwas gibt – und höchstens einmal am Tag', async () => {
    await setPrefs(h.b, (p) => {
      p.digest.enabled = true;
      p.digest.time = '07:00';
      p.digest.channels = { app: true, push: false, whatsapp: false };
    });
    // 03.03.2027, 07:30 Berlin – nichts geplant
    digests(Date.parse('2027-03-03T06:30:00Z'));
    let d = (await list(h.b)).items.filter((x) => x.type === 'digest');
    expect(d).toHaveLength(0);
    // Aufgabe für den 04.03. → Übersicht kommt, aber nur einmal
    await h.a.post('/api/tasks', { title: 'Reifen wechseln', dueDate: '2027-03-04', assignee: h.bId });
    digests(Date.parse('2027-03-04T06:30:00Z'));
    digests(Date.parse('2027-03-04T07:00:00Z'));
    d = (await list(h.b)).items.filter((x) => x.type === 'digest');
    expect(d).toHaveLength(1);
    expect(d[0].body).toContain('Reifen wechseln');
  });

  it('Am Wandtablet: Benachrichtigungen nur mit PIN der Person', async () => {
    h.wall.acting = h.aId;
    expect((await h.wall.get('/api/notifications')).status).toBe(403);
    await h.wall.post('/api/wall/elevate', { userId: h.aId, pin: '1234' });
    expect((await h.wall.get('/api/notifications')).status).toBe(200);
    await h.wall.post('/api/wall/lock');
    h.wall.acting = null;
  });
});

describe('Dashboard-Layouts', () => {
  it('Widget entfernen löscht keine Daten, Zurücksetzen stellt Standard her', async () => {
    await h.a.post('/api/shopping', { name: 'Kaffee', via: 'manual' });
    const l = (await h.a.get('/api/layouts')).body;
    expect(l.wall.custom).toBe(false);
    const widgets = l.wall.layout.widgets.filter((w: { type: string }) => w.type !== 'shopping');
    expect(widgets.length).toBeLessThan(l.wall.layout.widgets.length);
    const p = await h.a.put('/api/layouts/wall', { layout: { widgets }, baseVersion: l.wall.version });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.layout.widgets.some((w: { type: string }) => w.type === 'shopping')).toBe(false);
    // Daten sind noch da
    expect((await h.b.get('/api/shopping')).body.some((i: { name: string }) => i.name === 'Kaffee')).toBe(true);
    // gleichzeitige Änderung von anderem Gerät → Konflikt
    expect((await h.b.put('/api/layouts/wall', { layout: { widgets: [] }, baseVersion: l.wall.version })).status).toBe(409);
    // Zurücksetzen
    const r = await h.a.del('/api/layouts/wall');
    expect(r.body.custom).toBe(false);
    expect(r.body.layout.widgets.some((w: { type: string }) => w.type === 'shopping')).toBe(true);
  });

  it('Handy-Layout getrennt vom Wand-Layout, persönliches Layout nur für sich', async () => {
    const l = (await h.a.get('/api/layouts')).body;
    const one = [l.phone.layout.widgets[0]];
    await h.b.put(`/api/layouts/user:${h.bId}`, { layout: { widgets: one } });
    const lb = (await h.b.get('/api/layouts')).body;
    expect(lb.personal.layout.widgets).toHaveLength(1);
    expect((await h.a.get('/api/layouts')).body.personal).toBeNull();
    expect((await h.a.put(`/api/layouts/user:${h.bId}`, { layout: { widgets: [] } })).status).toBe(403);
    // Wand-Layout bleibt unverändert
    expect(lb.wall.layout.widgets.length).toBe(l.wall.layout.widgets.length);
  });

  it('Unbekannte Widget-Art wird abgelehnt', async () => {
    const r = await h.a.put('/api/layouts/phone', { layout: { widgets: [{ id: 'x1', type: 'hack', size: 'm' }] } });
    expect(r.status).toBe(400);
  });

  it('Wandtablet darf das Wand-Layout nur mit PIN ändern', async () => {
    const l = (await h.wall.get('/api/layouts')).body;
    expect((await h.wall.put('/api/layouts/wall', { layout: l.wall.layout })).status).toBe(403);
  });

  it('heute', () => expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/));
});
