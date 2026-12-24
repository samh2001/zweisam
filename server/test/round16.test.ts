/** Runde 16: Rauchen (Einträge, Ziele, Strafen), erledigte Aufgabe am Termin, Mitteilungen ohne Verzögerung. */
import { beforeAll, describe, expect, it, vi } from 'vitest';
const net = vi.hoisted(() => ({ sent: [] as Array<{ to: string; at: number; title: string }>, slow: new Set<string>(), fail: new Map<string, number>() }));
vi.mock('web-push', () => ({
  generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
  setVapidDetails: () => undefined,
  sendNotification: async (s: { endpoint: string }, body: string) => {
    const n = net.fail.get(s.endpoint) ?? 0;
    if (n > 0) {
      net.fail.set(s.endpoint, n - 1);
      throw Object.assign(new Error('weg'), { statusCode: 503 });
    }
    if (net.slow.has(s.endpoint)) await new Promise((r) => setTimeout(r, 1500));
    net.sent.push({ to: s.endpoint, at: Date.now(), title: JSON.parse(body).body });
  },
}));
import { household, today, addDays, type Household } from './helpers';
import { noticeDelay } from '../src/services/activity';
import { notify, processDeliveries } from '../src/services/notify';
import { db } from '../src/db/db';
import { smokeGoalTitle, freeDays, sinceText } from '@shared/smoke';
import type { SmokeData } from '@shared/types';

let h: Household;
beforeAll(async () => {
  h = await household();
});
const data = async (c = h.a) => (await c.get<SmokeData>('/api/smoke')).body;
const hints = async (c: Household['a'], type: string) => ((await c.get('/api/notifications')).body.items as Array<{ type: string; title: string; body: string }>).filter((n) => n.type === type);

describe('Rauchen', () => {
  let goal = '';
  it('ein Tipp = ein Eintrag für einen selbst, doppelt gesendet zählt einmal', async () => {
    expect((await h.a.post('/api/smoke', { id: 'smoke-1', kind: 'cig' })).status).toBe(200);
    await h.a.post('/api/smoke', { id: 'smoke-1', kind: 'cig' });
    await h.a.post('/api/smoke', { kind: 'joint' });
    await h.b.post('/api/smoke', { kind: 'cig' });
    const d = await data(h.b);
    expect(d.days.find((x) => x.userId === h.aId)).toMatchObject({ date: today(), cig: 1, joint: 1 });
    expect(d.days.find((x) => x.userId === h.bId)).toMatchObject({ cig: 1, joint: 0 });
    expect(d.recent).toHaveLength(3);
    expect((await h.a.post('/api/smoke', { kind: 'pfeife' })).status).toBe(400);
    h.wall.acting = null;
    const w = await h.wall.post('/api/smoke', { kind: 'cig' });
    expect(w.status).toBe(403);
    expect(JSON.stringify(w.body)).toContain('person_required');
  });

  it('löschen nur eigene', async () => {
    expect((await h.b.del('/api/smoke/smoke-1')).status).toBe(403);
    expect((await h.a.del('/api/smoke/smoke-1')).status).toBe(200);
    expect((await data()).recent).toHaveLength(2);
  });

  it('Ziel überschritten → eine Strafe je Zeitraum, der andere erfährt es', async () => {
    const r = await h.a.post('/api/smoke/goals', { kind: 'cig', max: 2, period: 'day', penalty: 'Küche putzen' });
    goal = r.body.id;
    expect((await hints(h.b, 'smoke'))[0].title).toBe('Neues Ziel von Anna: Höchstens 2 Zigaretten am Tag');
    for (const id of ['cig-1', 'cig-2']) expect((await h.a.post('/api/smoke', { id: `${id}xx`, kind: 'cig' })).body.over).toEqual([]);
    await h.a.post('/api/smoke', { kind: 'joint' });
    expect((await data()).fines).toHaveLength(0);
    expect((await h.a.post('/api/smoke', { id: 'cig-3xx', kind: 'cig' })).body.over).toEqual([{ title: 'Höchstens 2 Zigaretten am Tag', penalty: 'Küche putzen' }]);
    await h.a.post('/api/smoke', { id: 'cig-4xx', kind: 'cig' });
    const d = await data();
    expect(d.fines).toHaveLength(1);
    expect(d.goals[0]).toMatchObject({ used: 4, max: 2, streak: 0 });
    expect((await hints(h.b, 'smoke')).filter((n) => n.title.includes('überschritten'))).toHaveLength(1);
  });

  it('zurückgenommen und wieder im Ziel → offene Strafe weg; erledigte bleibt', async () => {
    await h.a.del('/api/smoke/cig-4xx');
    await h.a.del('/api/smoke/cig-3xx');
    expect((await data()).fines).toHaveLength(0);
    await h.a.post('/api/smoke', { id: 'cig-5xx', kind: 'cig' });
    const f = (await data()).fines[0];
    expect((await h.b.post(`/api/smoke/fines/${f.id}/settle`, { done: true })).status).toBe(200);
    expect((await data()).fines[0].settledAt).toBeTruthy();
    await h.a.del('/api/smoke/cig-5xx');
    expect((await data()).fines).toHaveLength(1);
  });

  it('Serie: abgeschlossene Tage im Ziel, zählt ab Zielbeginn', async () => {
    db().prepare('UPDATE smoke_goals SET start_date = ? WHERE id = ?').run(addDays(today(), -5), goal);
    const ins = db().prepare("INSERT INTO smokes (id, user_id, kind, at, date, created_at) VALUES (?, ?, 'cig', ?, ?, ?)");
    for (let i = 0; i < 3; i++) ins.run(`alt-${i}`, h.aId, `${addDays(today(), -4)}T10:0${i}:00.000Z`, addDays(today(), -4), 'x');
    expect((await data()).goals[0].streak).toBe(3);
  });

  it('nur eigene Ziele ändern; löschen und wiederherstellen', async () => {
    expect((await h.b.patch(`/api/smoke/goals/${goal}`, { max: 9 })).status).toBe(403);
    expect((await h.a.patch(`/api/smoke/goals/${goal}`, { max: 0, kind: 'all' })).status).toBe(200);
    expect(smokeGoalTitle((await data()).goals[0])).toBe('Rauchfrei');
    await h.a.del(`/api/smoke/goals/${goal}`);
    expect((await data()).goals).toHaveLength(0);
    await h.a.post(`/api/smoke/goals/${goal}/restore`);
    expect((await data()).goals).toHaveLength(1);
  });

  it('Texte und rauchfreie Tage', () => {
    expect(smokeGoalTitle({ kind: 'joint', max: 1, period: 'week' })).toBe('Höchstens 1 Joint pro Woche');
    expect(sinceText(190 * 60_000)).toBe('3 Std. 10 Min.');
    const days = [{ userId: 'a', date: '2026-03-02', cig: 1, joint: 0 }];
    expect(freeDays(days, 'a', '2026-03-01', '2026-03-07', '2026-03-02')).toBe(5);
    expect(freeDays(days, 'b', '2026-03-01', '2026-03-07', undefined)).toBe(0);
  });
});

it('Termin zeigt, von wem und wann die verknüpfte Aufgabe erledigt wurde', async () => {
  const ev = await h.a.post('/api/calendar/events', { title: 'Geburtstag', startDate: addDays(today(), 3), startTime: '15:00', endTime: '18:00' });
  const evId = ev.body.key ?? ev.body.event?.key ?? `l:${ev.body.id}`;
  const t = await h.a.post('/api/tasks', { title: 'Kuchen backen' });
  expect((await h.a.post('/api/links', { from: { type: 'event', id: evId }, to: { type: 'task', id: t.body.id } })).status).toBe(200);
  const ref = async () => (await h.a.get(`/api/links?type=event&id=${encodeURIComponent(evId)}`)).body.items[0].ref;
  expect(await ref()).toMatchObject({ state: 'open' });
  expect((await ref()).done).toBeUndefined();
  await h.b.post(`/api/tasks/${t.body.id}/complete`);
  expect(await ref()).toMatchObject({ state: 'done', done: { by: h.bId, at: expect.stringMatching(/^\d{4}-/) } });
});

describe('Mitteilungen sofort', () => {
  const sub = (c: Household['a'], n: string) => c.post('/api/push/subscribe', { endpoint: `https://push.example/${n}`, keys: { p256dh: 'x'.repeat(20), auth: 'y'.repeat(16) } });
  const to = (n: string) => net.sent.filter((s) => s.to.endsWith(`/${n}`));
  it('ein langsames Gerät hält weder die andere Person noch das zweite Gerät auf', async () => {
    await sub(h.a, 'a-alt');
    await sub(h.a, 'a-neu');
    await sub(h.b, 'b');
    net.slow.add('https://push.example/a-alt');
    const t0 = Date.now();
    notify({ userId: h.aId, type: 'board', title: 'Für A', body: '', link: '/', dedupe: 'live-a' });
    await new Promise((r) => setTimeout(r, 50));
    notify({ userId: h.bId, type: 'board', title: 'Für B', body: '', link: '/', dedupe: 'live-b' });
    await processDeliveries();
    expect(to('b').find((s) => s.title === 'Für B')!.at - t0).toBeLessThan(700);
    expect(to('a-neu').find((s) => s.title === 'Für A')!.at - t0).toBeLessThan(700);
    expect(to('a-alt').some((s) => s.title === 'Für A')).toBe(true);
    net.slow.clear();
  });
  it('mehr als fünf auf einmal: alle in einem Durchgang; „Bündeln“ verzögert nicht', async () => {
    for (let i = 0; i < 8; i++) notify({ userId: h.bId, type: 'board', title: `Nr ${i}`, body: '', link: '/', dedupe: `viele-${i}` });
    await processDeliveries();
    expect(to('b').filter((s) => s.title.startsWith('Nr '))).toHaveLength(8);
    const p = (await h.b.get('/api/notify/prefs')).body;
    await h.b.put('/api/notify/prefs', { ...p, bundle: true });
    notify({ userId: h.bId, type: 'board', title: 'gebündelt sofort', body: '', link: '/', dedupe: 'bund' });
    await processDeliveries();
    expect(to('b').some((s) => s.title === 'gebündelt sofort')).toBe(true);
    await h.b.put('/api/notify/prefs', { ...p, bundle: false });
  });
  it('Push-Dienst kurz weg → gleich noch einmal, länger weg → bleibt eingeplant statt verloren', async () => {
    net.fail.set('https://push.example/b', 1);
    notify({ userId: h.bId, type: 'board', title: 'zweiter Versuch', body: '', link: '/', dedupe: 'retry-1' });
    await processDeliveries();
    expect(to('b').some((s) => s.title === 'zweiter Versuch')).toBe(true);
    net.fail.set('https://push.example/b', 2);
    const r = notify({ userId: h.bId, type: 'board', title: 'später', body: '', link: '/', dedupe: 'retry-2' });
    await processDeliveries();
    const d = db().prepare('SELECT status, not_before FROM deliveries WHERE notification_id = ?').get(r.id) as { status: string; not_before: string };
    expect(d.status).toBe('queued');
    expect(Date.parse(d.not_before) - Date.now()).toBeLessThan(6000);
  });
  it('Einkauf/„was der andere macht“: das Erste nach wenigen Sekunden', () => {
    expect(noticeDelay('neu')).toBeLessThanOrEqual(3000);
  });
});

describe('Belegerkennung', () => {
  it('beschädigtes Bild gibt einen Fehler und reißt den Server nicht mit', async () => {
    const { recognizeReceipt, shutdownOcr } = await import('../src/services/ocr');
    const broken = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAHklEQVR4nGP8z8DAQApgIkn1qIZRDaMaRjUMKw0ANGQBH2V6OlYAAAAASUVORK5CYII=', 'base64');
    await expect(recognizeReceipt(broken, 'image/png', 'local')).rejects.toThrow('nicht gelesen');
    await shutdownOcr();
  }, 30_000);
});
