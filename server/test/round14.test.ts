/** Runde 14: Regeln, Ziele, Monatsbudget, Ersteller am Termin, Mitteilungen (Kategorie oben, ohne Emojis), Stern-Push. */
import { beforeAll, describe, expect, it, vi } from 'vitest';

const pushed: Array<Record<string, any>> = [];
vi.mock('web-push', () => ({
  generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
  setVapidDetails: () => undefined,
  sendNotification: async (_s: unknown, body: string) => void pushed.push(JSON.parse(body)),
}));

import { addDays, household, today, type Household } from './helpers';
import { saveSubscription } from '../src/services/push';
import { processDeliveries } from '../src/services/notify';
import { goalReminders } from '../src/routes/goals';
import { db } from '../src/db/db';
import { zonedToUtc } from '@shared/dates';

let h: Household;
const EMOJI = /\p{Extended_Pictographic}/u;
const hints = async (c: Household['a'], type: string) => ((await c.get('/api/notifications')).body.items as Array<{ title: string; body: string; type: string }>).filter((n) => n.type === type);

beforeAll(async () => {
  h = await household();
  saveSubscription(h.aId, { endpoint: 'https://push.example/a', keys: { p256dh: 'x', auth: 'y' } }, 'test');
  saveSubscription(h.bId, { endpoint: 'https://push.example/b', keys: { p256dh: 'x', auth: 'y' } }, 'test');
});

describe('Regeln', () => {
  let ruleId = '';
  it('anlegen: für beide, mit Strafe – die andere Person bekommt Bescheid', async () => {
    const r = await h.a.post('/api/rules', { title: 'Kein Handy am Esstisch', icon: 'scale', color: '#3d74c5', who: 'both', penalty: 'Abwasch machen' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    ruleId = r.body.id;
    expect((await h.b.get('/api/rules')).body.rules).toHaveLength(1);
    expect((await hints(h.b, 'rule'))[0].title).toContain('Kein Handy am Esstisch');
    expect(await hints(h.a, 'rule')).toHaveLength(0);
    expect((await h.a.post('/api/rules', { title: 'x', icon: 'scale', color: '#3d74c5', who: 'fremd-1' })).status).toBe(400);
  });
  it('Verstoß merkt sich die Strafe von damals und bleibt offen, bis er abgehakt ist', async () => {
    const b = await h.a.post(`/api/rules/${ruleId}/breaks`, { userId: h.bId, note: 'beim Frühstück' });
    expect(b.status).toBe(200);
    expect(b.body).toMatchObject({ penalty: 'Abwasch machen', settledAt: null, userId: h.bId });
    await h.a.patch(`/api/rules/${ruleId}`, { penalty: '5 € in die Kasse' });
    expect((await h.b.get('/api/rules')).body.breaks[0].penalty).toBe('Abwasch machen');
    const s = await h.b.post(`/api/rules/breaks/${b.body.id}/settle`, { done: true });
    expect(s.body.settledAt).toBeTruthy();
    expect((await hints(h.a, 'rule'))[0].title).toBe('Strafe erledigt: Abwasch machen');
  });
  it('Regel nur für eine Person: Verstoß der anderen geht nicht', async () => {
    const r = await h.a.post('/api/rules', { title: 'Schuhe wegräumen', icon: 'scale', color: '#3d74c5', who: h.bId });
    expect((await h.a.post(`/api/rules/${r.body.id}/breaks`, { userId: h.aId })).status).toBe(400);
    // ohne Strafe gibt es nichts abzuhaken
    expect((await h.a.post(`/api/rules/${r.body.id}/breaks`, { userId: h.bId })).body.settledAt).toBeTruthy();
  });
  it('löschen → Papierkorb → wieder da', async () => {
    expect((await h.a.del(`/api/rules/${ruleId}`)).status).toBe(200);
    expect((await h.a.get('/api/rules')).body.rules.some((r: { id: string }) => r.id === ruleId)).toBe(false);
    expect((await h.a.get('/api/trash')).body.items.some((i: { type: string; id: string }) => i.type === 'rule' && i.id === ruleId)).toBe(true);
    expect((await h.a.post(`/api/rules/${ruleId}/restore`)).status).toBe(200);
    expect((await h.a.get('/api/rules')).body.rules.some((r: { id: string }) => r.id === ruleId)).toBe(true);
  });
});

describe('Ziele', () => {
  const base = { icon: 'target', color: '#2f9e6b' };
  it('zählbares Ziel: Fortschritt, erreicht ab Zielwert, wieder darunter = offen', async () => {
    const g = await h.a.post('/api/goals', { ...base, title: 'Bücher lesen', who: 'both', target: 3, unit: 'Bücher', remind: 'off' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect((await h.a.post(`/api/goals/${g.body.id}/progress`, { value: 2 })).body.doneAt).toBeNull();
    expect((await h.a.post(`/api/goals/${g.body.id}/progress`, { value: 3 })).body.doneAt).toBeTruthy();
    expect((await hints(h.b, 'goal'))[0].title).toBe('Ziel erreicht: Bücher lesen');
    expect((await h.a.post(`/api/goals/${g.body.id}/progress`, { value: 2 })).body.doneAt).toBeNull();
    expect((await h.a.post('/api/goals', { ...base, title: 'x', who: 'both', remind: 'weekly', remindDay: 9 })).status).toBe(400);
  });
  it('Erinnerung: nur am gewählten Tag zur Uhrzeit, einmal, nur an die Person, nicht nach Erreichen', async () => {
    const g = await h.a.post('/api/goals', { ...base, title: 'Mehr trinken', who: h.bId, remind: 'daily', remindTime: '12:00' });
    db().prepare("UPDATE life_goals SET created_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(g.body.id);
    const day = addDays(today(), 1);
    const at = zonedToUtc(day, '12:00', 'Europe/Berlin').getTime();
    const count = async (c: Household['a']) => (await hints(c, 'goal')).filter((n) => n.title === 'Mehr trinken').length;
    goalReminders(at - 60_000);
    expect(await count(h.b)).toBe(0);
    goalReminders(at + 60_000);
    goalReminders(at + 120_000);
    expect(await count(h.b)).toBe(1);
    expect(await count(h.a)).toBe(0);
    await h.b.post(`/api/goals/${g.body.id}/done`, { done: true });
    goalReminders(at + 24 * 3600_000 + 60_000);
    expect(await count(h.b)).toBe(1);
  });
  it('Aufpoppen stellt jede Person für sich ein, am Wandtablet gibt es keins', async () => {
    expect((await h.a.get('/api/goals')).body.popup).toBe('daily');
    expect((await h.a.put('/api/goals/popup', { mode: 'off' })).status).toBe(200);
    expect((await h.a.get('/api/goals')).body.popup).toBe('off');
    expect((await h.b.get('/api/goals')).body.popup).toBe('daily');
    expect((await h.wall.get('/api/goals')).body.popup).toBe('off');
    expect((await h.wall.put('/api/goals/popup', { mode: 'always' })).status).toBe(403);
  });
  it('Regel und Ziel lassen sich im Chat teilen', async () => {
    const g = (await h.a.get('/api/goals')).body.goals.find((x: { title: string }) => x.title === 'Bücher lesen');
    const p = await h.a.get(`/api/chat/ref?type=aim&id=${g.id}`);
    expect(p.body).toMatchObject({ title: 'Bücher lesen', link: `/ziele?z=${g.id}` });
    expect(p.body.sub).toContain('2 von 3 Bücher');
  });
});

describe('Monatsbudget', () => {
  it('gesamt und je Kategorie festlegen, bei 80 % und beim Überschreiten je einmal melden', async () => {
    const cat = ((await h.a.get('/api/finance/categories')).body as Array<{ id: string; kind: string }>).find((c) => c.kind === 'expense')!;
    const r = await h.a.put('/api/finance/budget', { total: 10_000, categories: { [cat.id]: 5000 } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const sum = async () => (await h.b.get('/api/finance/summary')).body;
    expect(await sum()).toMatchObject({ total: 10_000, spent: 0 });
    const spend = async (amount: number) => {
      const t = await h.a.post('/api/finance/tx', { kind: 'expense', amount, description: 'Einkauf', date: today(), payer: h.aId, split: { mode: 'equal' } });
      expect(t.status, JSON.stringify(t.body)).toBe(200);
    };
    const titles = async () => (await hints(h.b, 'finance')).map((n) => n.title).filter((t) => t.startsWith('Monatsbudget'));
    await spend(5000);
    expect(await titles()).toEqual([]);
    await spend(3500);
    expect(await titles()).toEqual(['Monatsbudget fast aufgebraucht']);
    await spend(3000);
    await spend(100);
    expect((await titles()).sort()).toEqual(['Monatsbudget fast aufgebraucht', 'Monatsbudget überschritten']);
    await h.a.put('/api/finance/budget', { total: null });
    expect((await sum()).total).toBeNull();
    expect((await sum()).budgets).toHaveLength(1);
    // Am Wandtablet ohne PIN weder ändern noch Beträge sehen
    expect((await h.wall.put('/api/finance/budget', { total: 1 })).status).toBe(403);
    expect((await h.wall.get('/api/finance/summary')).body.total).toBeUndefined();
  });
});

it('Termin zeigt, wer ihn angelegt hat – „Beschäftigt“ verrät es nicht', async () => {
  const d = addDays(today(), 2);
  await h.b.post('/api/calendar/events', { calendarId: 'local', title: 'Kino', allDay: true, startDate: d });
  const list = (await h.a.get(`/api/calendar/events?from=${d}&to=${d}`)).body as Array<{ title: string; creator: { userId: string; at: string } | null }>;
  const kino = list.find((e) => e.title === 'Kino')!;
  expect(kino.creator?.userId).toBe(h.bId);
  expect(kino.creator?.at).toBeTruthy();
});

describe('Mitteilungen am Handy', () => {
  it('Stern: Kategorie oben, Inhalt darunter, meldet sich immer', async () => {
    await processDeliveries();
    pushed.length = 0;
    await h.a.post('/api/stars', { to: h.bId, reason: 'Hat gekocht' });
    await h.a.post('/api/stars', { to: h.bId, reason: 'Hat geputzt' });
    await processDeliveries();
    const stars = pushed.filter((p) => p.group === 'stars');
    expect(stars).toHaveLength(2);
    expect(stars[0].title).toBe('Gute Nudel');
    expect(stars[0].body).toBe('Anna hat dir einen Stern gegeben\nHat gekocht');
    expect(stars.every((p) => p.alert === true)).toBe(true);
  });
  it('kein Titel und keine Vorschau enthält ein Emoji', async () => {
    pushed.length = 0;
    expect((await h.a.post('/api/pins', { text: 'Milch ist leer', color: 'yellow' })).status).toBe(200);
    const cr = await h.a.post('/api/chat', { id: crypto.randomUUID(), kind: 'text', text: 'Hallo' });
    expect(cr.status, JSON.stringify(cr.body)).toBe(200);
    await h.a.post('/api/nudges', { id: crypto.randomUUID(), kind: 'request', emoji: '🍕', text: 'Was zu essen holen?' });
    await processDeliveries();
    await vi.waitFor(() => expect(pushed.length).toBeGreaterThanOrEqual(3));
    for (const p of pushed) expect(`${p.title} ${p.body} ${p.line}`).not.toMatch(EMOJI);
    expect(pushed.map((p) => p.title)).toEqual(expect.arrayContaining(['Pinnwand', 'Chat', 'Anfrage']));
    const all = ((await h.b.get('/api/notifications')).body.items as Array<{ title: string }>).map((n) => n.title);
    expect(all.filter((t) => EMOJI.test(t))).toEqual([]);
  });
});
