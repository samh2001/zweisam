/** Spicy-Tresor: Server sieht nur Verschlüsseltes, PIN-Versuche begrenzt, nichts davon am Wandtablet oder im Export */
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/db';
import { filePath } from '../src/lib/files';
import { limitReset } from '../src/lib/auth';
import { household, PW_A, upload, type Household } from './helpers';

const hex = (n = 32) => randomBytes(n).toString('hex');
const box = (n = 60) => randomBytes(n).toString('base64');
const dev = () => ({ id: hex(16), auth: hex(), share: hex() });
let h: Household;
beforeAll(async () => {
  h = await household();
});
beforeEach(() => {
  for (const t of ['spicy_vault', 'spicy_devices', 'spicy_items', 'spicy_wishes', 'notifications']) db().prepare(`DELETE FROM ${t}`).run();
});
const item = (c = h.a, id = hex(16), data = randomBytes(5000)) => upload(c, '/api/spicy/items', { id, metaBox: box(), thumbBox: box(900) }, { name: 'box', type: 'application/octet-stream', data });

describe('Spicy', () => {
  it('Tresor gibt es einmal; der Server-Teil des Schlüssels kommt nur mit richtiger PIN', async () => {
    const d = dev();
    expect((await h.a.get('/api/spicy')).body).toEqual({ exists: false, checkBox: null });
    expect((await item()).status).toBe(400);
    const check = box();
    expect((await h.a.post('/api/spicy/vault', { checkBox: check, device: d })).status).toBe(200);
    expect((await h.b.post('/api/spicy/vault', { checkBox: box(), device: dev() })).status).toBe(409);
    expect((await h.b.get('/api/spicy')).body).toEqual({ exists: true, checkBox: check });
    expect((await h.a.post('/api/spicy/unlock', { id: d.id, auth: d.auth })).body.share).toBe(d.share);
    // die andere Person kommt mit dieser Gerätekennung nicht weiter
    expect((await h.b.post('/api/spicy/unlock', { id: d.id, auth: d.auth })).status).toBe(404);
    // in der Datenbank weder Nachweis noch Teil lesbar, auch nicht in gespeicherten Antworten
    const k = 'spicy-idem-1';
    await h.a.post('/api/spicy/unlock', { id: d.id, auth: d.auth }, { 'idempotency-key': k });
    const dump = JSON.stringify([db().prepare('SELECT * FROM spicy_devices').all(), db().prepare('SELECT * FROM idempotency').all()]);
    expect(dump).not.toContain(d.share);
    expect(dump).not.toContain(d.auth);
  });

  it('nach zehn falschen PINs ist der Server-Teil vernichtet', async () => {
    const d = dev();
    await h.a.post('/api/spicy/vault', { checkBox: box(), device: d });
    for (let i = 1; i <= 10; i++) {
      const r = await h.a.post('/api/spicy/unlock', { id: d.id, auth: hex() });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe(i < 10 ? 'bad_pin' : 'device_gone');
      if (i === 5) {
        // schnelles Durchprobieren wird gebremst – auch die richtige PIN wartet dann
        expect((await h.a.post('/api/spicy/unlock', { id: d.id, auth: d.auth })).status).toBe(429);
        limitReset(`spicy:${d.id}`);
      }
    }
    limitReset(`spicy:${d.id}`);
    expect((await h.a.post('/api/spicy/unlock', { id: d.id, auth: d.auth })).status).toBe(404);
    expect(db().prepare('SELECT COUNT(*) AS n FROM spicy_devices').get()).toEqual({ n: 0 });
  });

  it('Datei liegt genau so da, wie sie kam; Löschen entfernt sie sofort', async () => {
    await h.a.post('/api/spicy/vault', { checkBox: box(), device: dev() });
    const id = hex(16);
    const data = randomBytes(70_000);
    expect((await item(h.a, id, data)).status).toBe(200);
    expect((await item(h.a, id, data)).status).toBe(409);
    expect(fs.readFileSync(filePath(id)).equals(data)).toBe(true);
    expect((await h.b.get('/api/spicy/items')).body).toHaveLength(1);
    // Titel/Details ändern: nur verschlüsselt
    const meta = box(200);
    expect((await h.b.patch(`/api/spicy/items/${id}`, { metaBox: meta })).body.metaBox).toBe(meta);
    expect((await h.b.patch(`/api/spicy/items/${id}`, { metaBox: '{"title":"offen lesbar"}' })).status).toBe(400);
    expect((await h.b.patch(`/api/spicy/items/${hex(16)}`, { metaBox: meta })).status).toBe(404);
    // nicht über die normalen Dateien erreichbar
    expect((await h.b.get(`/api/files/${id}`)).status).toBe(404);
    const raw = await h.app.inject({ method: 'GET', url: `/api/spicy/items/${id}/box`, headers: { cookie: h.b.cookie } });
    expect(raw.rawPayload.equals(data)).toBe(true);
    expect(raw.headers['cache-control']).toBe('no-store');
    expect((await upload(h.a, '/api/spicy/items', { id: hex(16), metaBox: '{"kind":"image"}' }, { name: 'x', type: 'image/png', data })).status).toBe(400);
    expect((await h.b.del(`/api/spicy/items/${id}`)).status).toBe(200);
    expect(fs.existsSync(filePath(id))).toBe(false);
  });

  it('Kategorien: nur verschlüsselt, kein stilles Überschreiben, nach dem Leeren weg', async () => {
    expect((await h.a.put('/api/spicy/cats', { box: box(), rev: 0 })).status).toBe(400);
    await h.a.post('/api/spicy/vault', { checkBox: box(), device: dev() });
    expect((await h.a.get('/api/spicy/cats')).body).toEqual({ box: null, rev: 0 });
    const b = box();
    expect((await h.a.put('/api/spicy/cats', { box: b, rev: 0 })).body).toEqual({ box: b, rev: 1 });
    expect((await h.b.put('/api/spicy/cats', { box: box(), rev: 0 })).status).toBe(409);
    expect((await h.b.put('/api/spicy/cats', { box: 'Klartext', rev: 1 })).status).toBe(400);
    expect((await h.b.get('/api/spicy/cats')).body).toEqual({ box: b, rev: 1 });
    expect((await h.wall.get('/api/spicy/cats')).status).toBe(403);
  });

  it('im Chat steht nur ein Hinweis – auch auf dem Sperrbildschirm', async () => {
    await h.a.post('/api/spicy/vault', { checkBox: box(), device: dev() });
    const id = (await item()).body.id;
    expect((await h.a.post('/api/chat', { id: hex(16), kind: 'spicy', spicyId: hex(16) })).status).toBe(400);
    expect((await h.a.post('/api/chat', { id: hex(16), kind: 'spicy', spicyId: id, text: 'offen' })).status).toBe(400);
    const m = await h.a.post('/api/chat', { id: hex(16), kind: 'spicy', spicyId: id });
    expect(m.body).toMatchObject({ kind: 'spicy', text: null, file: null, spicy: { id, gone: false } });
    const n = db().prepare("SELECT title, body FROM notifications WHERE type = 'chat' ORDER BY created_at DESC LIMIT 1").get() as { title: string; body: string };
    expect(`${n.title} ${n.body}`.toLowerCase()).not.toContain('spicy');
    await h.a.del(`/api/spicy/items/${id}`);
    expect((await h.b.get('/api/chat')).body.messages.at(-1).spicy).toEqual({ id, gone: true });
  });

  it('Wünsche: nur wer schreibt, ändert; nur der andere antwortet; Mitteilung verrät nichts', async () => {
    await h.a.post('/api/spicy/vault', { checkBox: box(), device: dev() });
    const id = 'wunsch-0001';
    expect((await h.a.post('/api/spicy/wishes', { id, bodyBox: 'Klartext mit Leerzeichen und so weiter' })).status).toBe(400);
    expect((await h.a.post('/api/spicy/wishes', { id, bodyBox: box() })).status).toBe(200);
    expect((await h.b.patch(`/api/spicy/wishes/${id}`, { bodyBox: box() })).status).toBe(403);
    expect((await h.a.patch(`/api/spicy/wishes/${id}`, { replyBox: box() })).status).toBe(403);
    expect((await h.b.del(`/api/spicy/wishes/${id}`)).status).toBe(403);
    const reply = box();
    expect((await h.b.patch(`/api/spicy/wishes/${id}`, { replyBox: reply })).body.replyBox).toBe(reply);
    expect((await h.b.patch(`/api/spicy/wishes/${id}`, { done: true })).body.doneAt).toBeTruthy();
    const n = db().prepare("SELECT title, body FROM notifications WHERE link = '/spicy'").all() as Array<{ title: string; body: string }>;
    expect(n.map((x) => x.title).sort()).toEqual(['Anna', 'Ben']);
    expect(JSON.stringify(n.map((x) => [x.title, x.body])).toLowerCase()).not.toContain('spicy');
  });

  it('nie am Wandtablet, nie im Export; Leeren nur mit Passwort', async () => {
    await h.a.post('/api/spicy/vault', { checkBox: box(), device: dev() });
    const id = (await item()).body.id;
    h.wall.acting = h.aId;
    for (const u of ['/api/spicy', '/api/spicy/items', `/api/spicy/items/${id}/box`, '/api/spicy/wishes']) expect((await h.wall.get(u)).status).toBe(403);
    const ex = await h.a.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: h.a.cookie } });
    expect(ex.statusCode).toBe(200);
    for (const s of ['spicy_vault', 'spicy_devices', 'spicy_items', 'totp_recovery']) expect(ex.body).not.toContain(s);
    expect((await h.b.post('/api/spicy/wipe', { password: 'falsch-falsch' })).status).toBe(403);
    expect(fs.existsSync(filePath(id))).toBe(true);
    expect((await h.a.post('/api/spicy/wipe', { password: PW_A })).status).toBe(200);
    expect(fs.existsSync(filePath(id))).toBe(false);
    expect((await h.b.get('/api/spicy')).body.exists).toBe(false);
  });
});
