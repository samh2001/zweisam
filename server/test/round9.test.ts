import { describe, it, expect, beforeAll } from 'vitest';
import { household, today, addDays, upload, type Household } from './helpers';
import { db } from '../src/db/db';
import { cleanup } from '../src/services/scheduler';

let h: Household;
beforeAll(async () => {
  h = await household();
});

const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f4a8a80000000049454e44ae426082', 'hex');

describe('Verknüpfungen', () => {
  it('Notiz ↔ Termin: beidseitig sichtbar, an der Pinnwand mitgeliefert, lösbar', async () => {
    const ev = await h.a.post('/api/calendar/events', { title: 'Zahnarzt', startDate: addDays(today(), 3), startTime: '09:00', endTime: '10:00' });
    expect(ev.status, JSON.stringify(ev.body)).toBe(200);
    const pin = await h.a.post('/api/pins', { text: 'Bonusheft mitnehmen' });
    expect(pin.status, JSON.stringify(pin.body)).toBe(200);
    const l = await h.a.post('/api/links', { from: { type: 'pin', id: pin.body.id }, to: { type: 'event', id: ev.body.key } });
    expect(l.status, JSON.stringify(l.body)).toBe(200);
    // doppelt verknüpfen ändert nichts
    await h.a.post('/api/links', { from: { type: 'event', id: ev.body.key }, to: { type: 'pin', id: pin.body.id } });
    const fromPin = (await h.b.get(`/api/links?type=pin&id=${pin.body.id}`)).body.items;
    expect(fromPin.map((x: any) => x.ref.title)).toEqual(['Zahnarzt']);
    const fromEv = await h.b.get(`/api/links?type=event&id=${encodeURIComponent(ev.body.key)}`);
    expect(fromEv.body.items.map((x: any) => x.ref.title)).toEqual(['Bonusheft mitnehmen']);
    const pins = await h.b.get('/api/pins');
    expect(pins.body.find((p: any) => p.id === pin.body.id).links.map((r: any) => r.title)).toEqual(['Zahnarzt']);
    expect((await h.b.del(`/api/links/${fromPin[0].id}`)).status).toBe(200);
    expect((await h.a.get(`/api/links?type=pin&id=${pin.body.id}`)).body.items).toEqual([]);
  });

  it('Private Aufgabe der anderen Person bleibt verborgen und lässt sich nicht verknüpfen', async () => {
    const priv = await h.a.post('/api/tasks', { title: 'Geschenk für Ben', visibility: 'private' });
    const pub = await h.a.post('/api/tasks', { title: 'Geschenkpapier kaufen' });
    expect((await h.a.post('/api/links', { from: { type: 'task', id: pub.body.id }, to: { type: 'task', id: priv.body.id } })).status).toBe(200);
    expect((await h.b.get(`/api/links?type=task&id=${pub.body.id}`)).body.items).toEqual([]);
    expect((await h.a.get(`/api/links?type=task&id=${pub.body.id}`)).body.items.length).toBe(1);
    const other = await h.b.post('/api/tasks', { title: 'Karte schreiben' });
    expect((await h.b.post('/api/links', { from: { type: 'task', id: other.body.id }, to: { type: 'task', id: priv.body.id } })).status).toBe(404);
    expect((await h.b.post('/api/links', { from: { type: 'task', id: other.body.id }, to: { type: 'task', id: other.body.id } })).status).toBe(400);
  });
});

describe('Aufgaben: erst nach … und aufschieben', () => {
  it('Wartende Aufgabe: Kreis verboten, Hinweis an die andere Person, sobald die erste erledigt ist', async () => {
    const first = await h.a.post('/api/tasks', { title: 'Farbe kaufen' });
    const then = await h.a.post('/api/tasks', { title: 'Wand streichen', assignee: h.bId, afterTask: first.body.id });
    expect(then.status, JSON.stringify(then.body)).toBe(200);
    expect(then.body.after).toEqual({ id: first.body.id, title: 'Farbe kaufen', done: false });
    const loop = await h.a.patch(`/api/tasks/${first.body.id}`, { afterTask: then.body.id, baseVersion: first.body.version });
    expect(loop.status).toBe(400);
    expect((await h.a.post(`/api/tasks/${first.body.id}/complete`, {})).status).toBe(200);
    const n = await h.b.get('/api/notifications');
    expect(n.body.items.some((x: any) => x.title === 'Jetzt dran: Wand streichen')).toBe(true);
    const cur = await h.b.get(`/api/tasks/${then.body.id}`);
    expect(cur.body.task.after.done).toBe(true);
  });

  it('Aufschieben: morgen, Wunschtag, Zähler; Vergangenheit und Erledigtes abgelehnt', async () => {
    const t = await h.a.post('/api/tasks', { title: 'Steuer machen', dueDate: today() });
    const p1 = await h.a.post(`/api/tasks/${t.body.id}/postpone`, {});
    expect(p1.status, JSON.stringify(p1.body)).toBe(200);
    expect(p1.body).toMatchObject({ dueDate: addDays(today(), 1), postponed: 1 });
    const p2 = await h.a.post(`/api/tasks/${t.body.id}/postpone`, { to: addDays(today(), 7) });
    expect(p2.body).toMatchObject({ dueDate: addDays(today(), 7), postponed: 2 });
    expect((await h.a.post(`/api/tasks/${t.body.id}/postpone`, { to: addDays(today(), -1) })).status).toBe(400);
    await h.a.post(`/api/tasks/${t.body.id}/complete`, {});
    expect((await h.a.post(`/api/tasks/${t.body.id}/postpone`, {})).status).toBe(400);
  });
});

describe('Termin mit Foto', () => {
  it('Foto am lokalen Termin speichern, ändern und entfernen', async () => {
    const f = await upload(h.a, '/api/files', {}, { name: 'karte.png', type: 'image/png', data: png });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    const ev = await h.a.post('/api/calendar/events', { title: 'Konzert', startDate: addDays(today(), 5), allDay: true, photo: f.body.id });
    expect(ev.status, JSON.stringify(ev.body)).toBe(200);
    expect(ev.body.photo).toBe(f.body.id);
    const d = addDays(today(), 5);
    const list = await h.b.get(`/api/calendar/events?from=${d}&to=${d}`);
    expect(list.body.find((e: any) => e.title === 'Konzert')?.photo).toBe(f.body.id);
    const off = await h.a.patch(`/api/calendar/events/${encodeURIComponent(ev.body.key)}`, { allDay: true, photo: null, baseVersion: ev.body.version });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.photo ?? null).toBeNull();
    expect((await h.a.post('/api/calendar/events', { title: 'X', startDate: d, allDay: true, photo: 'gibt-es-nicht' })).status).toBe(400);
  });
});

describe('Papierkorb', () => {
  it('Gelöschtes aus allen Bereichen, Wiederherstellen über die Bereichsroute, Privates nur für die eigene Person', async () => {
    const task = await h.a.post('/api/tasks', { title: 'Alte Aufgabe' });
    const priv = await h.a.post('/api/tasks', { title: 'Geheime Aufgabe', visibility: 'private' });
    const pin = await h.a.post('/api/pins', { text: 'Zettel\nzweite Zeile' });
    const dish = await h.a.post('/api/dishes', { name: 'Linsensuppe' });
    expect(dish.status, JSON.stringify(dish.body)).toBe(200);
    const ev = await h.a.post('/api/calendar/events', { title: 'Abgesagt', startDate: addDays(today(), 2), allDay: true, rule: { freq: 'week', interval: 1, start: addDays(today(), 2) } });
    expect(ev.status, JSON.stringify(ev.body)).toBe(200);
    expect((await h.a.del(`/api/tasks/${task.body.id}`)).status).toBe(200);
    expect((await h.a.del(`/api/tasks/${priv.body.id}`)).status).toBe(200);
    expect((await h.a.del(`/api/pins/${pin.body.id}`)).status).toBe(200);
    expect((await h.a.del(`/api/dishes/${dish.body.id}`)).status).toBe(200);
    const evDel = await h.a.call('DELETE', `/api/calendar/events/${encodeURIComponent(ev.body.key)}?scope=all`);
    expect(evDel.status, JSON.stringify(evDel.body)).toBe(200);

    const a = await h.a.get('/api/trash');
    expect(a.status).toBe(200);
    expect(a.body.days).toBe(30);
    const titles = a.body.items.map((i: any) => `${i.type}:${i.title}`);
    expect(titles).toEqual(expect.arrayContaining(['task:Alte Aufgabe', 'task:Geheime Aufgabe', 'pin:Zettel', 'dish:Linsensuppe', 'event:Abgesagt']));
    expect(a.body.items.find((i: any) => i.type === 'pin').area).toBe('board');
    const b = await h.b.get('/api/trash');
    expect(b.body.items.some((i: any) => i.title === 'Geheime Aufgabe')).toBe(false);
    expect(b.body.items.some((i: any) => i.title === 'Alte Aufgabe')).toBe(true);
    // Wandtablet hat keinen Papierkorb
    expect((await h.wall.get('/api/trash')).status).toBe(403);

    // Wiederherstellen (wie die Einstellungen es tun)
    expect((await h.b.post(`/api/tasks/${task.body.id}/restore`)).status).toBe(200);
    expect((await h.a.post(`/api/calendar/events/${encodeURIComponent(`l:${ev.body.key.split(':')[1]}`)}/restore`, { scope: 'all' })).status).toBe(200);
    const after = await h.a.get('/api/trash');
    expect(after.body.items.some((i: any) => i.title === 'Alte Aufgabe' || i.title === 'Abgesagt')).toBe(false);

    // Endgültig löschen: fremdes Privates nicht, eigenes schon
    expect((await h.b.del(`/api/trash/task/${priv.body.id}`)).status).toBe(404);
    expect((await h.a.del(`/api/trash/task/${priv.body.id}`)).status).toBe(200);
    expect(db().prepare('SELECT 1 FROM tasks WHERE id = ?').get(priv.body.id)).toBeUndefined();
    // Nicht Gelöschtes lässt sich nicht endgültig löschen
    expect((await h.a.del(`/api/trash/task/${task.body.id}`)).status).toBe(404);
    expect(db().prepare('SELECT 1 FROM tasks WHERE id = ?').get(task.body.id)).toBeTruthy();

    // Leeren: nur, was die Person sieht
    const secret = await h.b.post('/api/tasks', { title: 'Bens Geheimnis', visibility: 'private' });
    await h.b.del(`/api/tasks/${secret.body.id}`);
    const emptied = await h.a.del('/api/trash');
    expect(emptied.status).toBe(200);
    expect((await h.a.get('/api/trash')).body.items).toEqual([]);
    expect((await h.b.get('/api/trash')).body.items.map((i: any) => i.title)).toEqual(['Bens Geheimnis']);
  });

  it('Nach 30 Tagen räumt der Scheduler endgültig auf (auch Rezepte, Vorgänge, Buchungen)', async () => {
    const dish = await h.a.post('/api/dishes', { name: 'Altes Rezept' });
    await h.a.del(`/api/dishes/${dish.body.id}`);
    const pin = await h.a.post('/api/pins', { text: 'Alter Zettel' });
    await h.a.del(`/api/pins/${pin.body.id}`);
    const old = new Date(Date.now() - 31 * 86400_000).toISOString();
    db().prepare('UPDATE dishes SET deleted_at = ? WHERE id = ?').run(old, dish.body.id);
    cleanup();
    expect(db().prepare('SELECT 1 FROM dishes WHERE id = ?').get(dish.body.id)).toBeUndefined();
    expect(db().prepare('SELECT 1 FROM pins WHERE id = ?').get(pin.body.id)).toBeTruthy();
    expect((await h.a.get('/api/trash')).body.items.map((i: any) => i.title)).toEqual(['Alter Zettel']);
  });
});
