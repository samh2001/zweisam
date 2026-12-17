import { describe, it, expect, beforeAll } from 'vitest';
import { household, today, addDays, type Household } from './helpers';
import { flushPartner, flushShopping } from '../src/services/activity';
import { defaultNotifyPrefs } from '@shared/settings';

let h: Household;
type N = { type: string; title: string; body: string; deliveries: Array<{ channel: string }> };
const mine = async (c: Household['a'], type: string) => ((await c.get('/api/notifications')).body.items as N[]).filter((n) => n.type === type);

beforeAll(async () => {
  h = await household();
  for (const c of [h.a, h.b]) {
    const p = (await c.get('/api/notify/prefs')).body;
    p.quiet.enabled = false;
    expect((await c.put('/api/notify/prefs', p)).status).toBe(200);
  }
});

describe('Hinweise an die andere Person', () => {
  it('Einkaufsliste: mehrere Einträge → eine Nachricht nur an die andere Person', async () => {
    for (const name of ['Hafermilch', 'Brot', 'Äpfel']) expect((await h.a.post('/api/shopping', { name })).status).toBe(200);
    // schon vorhanden → kein weiterer Eintrag
    await h.a.post('/api/shopping', { name: 'Brot' });
    flushShopping();
    const forB = await mine(h.b, 'shopping');
    expect(forB).toHaveLength(1);
    expect(forB[0].title).toContain('3 Sachen');
    expect(forB[0].body).toBe('Hafermilch, Brot, Äpfel');
    expect(forB[0].deliveries.some((d) => d.channel === 'push')).toBe(true);
    expect(await mine(h.a, 'shopping')).toHaveLength(0);
  });

  it('Einkaufsliste: abschaltbar', async () => {
    const p = (await h.b.get('/api/notify/prefs')).body;
    p.types.shopping.enabled = false;
    await h.b.put('/api/notify/prefs', p);
    await h.a.post('/api/shopping', { name: 'Zimt' });
    flushShopping();
    expect(await mine(h.b, 'shopping')).toHaveLength(1);
    p.types.shopping.enabled = true;
    await h.b.put('/api/notify/prefs', p);
  });

  it('Aufgabe zugewiesen: beim Anlegen und beim Umändern, nicht an sich selbst, nicht privat', async () => {
    await h.a.post('/api/tasks', { title: 'Keller aufräumen', assignee: h.bId });
    await h.a.post('/api/tasks', { title: 'Selbst erledigen', assignee: h.aId });
    const t = await h.a.post('/api/tasks', { title: 'Steuer', dueDate: addDays(today(), 3) });
    await h.a.patch(`/api/tasks/${t.body.id}`, { assignee: h.bId });
    await h.a.post('/api/tasks', { title: 'Geheim', assignee: h.bId, visibility: 'private' });
    const forB = await mine(h.b, 'assigned');
    expect(forB.map((n) => n.body).sort()).toEqual(['Keller aufräumen', 'Steuer']);
    expect(await mine(h.a, 'assigned')).toHaveLength(0);
  });

  it('Neuer gemeinsamer Termin an die andere Person, private nicht', async () => {
    await h.b.post('/api/calendar/events', { title: 'Zahnarzt', startDate: addDays(today(), 5), startTime: '09:30', endTime: '10:00' });
    await h.b.post('/api/calendar/events', { title: 'Überraschung', startDate: addDays(today(), 6), startTime: '09:30', endTime: '10:00', private: true });
    const forA = await mine(h.a, 'partner_event');
    expect(forA).toHaveLength(1);
    expect(forA[0].body).toMatch(/^Zahnarzt · .*09:30 Uhr$/);
    expect(await mine(h.b, 'partner_event')).toHaveLength(0);
  });

  it('Push ab Werk immer sofort: keine Ruhezeit, alle Arten mit Push', () => {
    const d = defaultNotifyPrefs();
    expect(d.quiet.enabled).toBe(false);
    for (const [k, t] of Object.entries(d.types)) if (k !== 'calendar') expect(t.channels.push, k).toBe(true);
  });

  it('Antrag im Haushaltsbüro: Push an die betroffene Person, nicht an sich selbst', async () => {
    const forms = (await h.a.get('/api/forms')).body as Array<{ id: string; def: { key?: string; name: string } }>;
    const repair = forms.find((f) => /Reparatur/.test(f.def.name))!;
    const c = await h.a.post('/api/cases', { typeId: repair.id, data: { object: 'Heizung', defect: 'kalt' }, to: h.bId });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const forB = await mine(h.b, 'case');
    expect(forB).toHaveLength(1);
    expect(forB[0].deliveries.some((d) => d.channel === 'push')).toBe(true);
    expect(await mine(h.a, 'case')).toHaveLength(0);
  });

  it('Was der andere macht: erledigt, eingekauft, Essen geplant – gesammelt, nur an die andere Person', async () => {
    const t1 = await h.a.post('/api/tasks', { title: 'Bad putzen' });
    const t2 = await h.a.post('/api/tasks', { title: 'Blumen gießen' });
    await h.a.post(`/api/tasks/${t1.body.id}/complete`);
    await h.a.post(`/api/tasks/${t2.body.id}/complete`);
    const item = await h.a.post('/api/shopping', { name: 'Kaffee' });
    await h.a.post(`/api/shopping/${item.body.item.id}/check`, { done: true });
    await h.a.post('/api/meals', { date: addDays(today(), 1), title: 'Lasagne' });
    flushPartner();
    flushShopping();
    const forB = await mine(h.b, 'partner');
    const titles = forB.map((n) => n.title);
    expect(titles).toContain('✅ Anna hat 2 Aufgaben erledigt');
    expect(titles.some((t) => t.includes('hat eingekauft'))).toBe(true);
    expect(forB.find((n) => n.title.includes('Essen geplant'))?.body).toMatch(/^Lasagne \(/);
    expect(await mine(h.a, 'partner')).toHaveLength(0);
  });
});
