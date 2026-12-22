/** Runde 15: Regeln „Eingehalten“, Termin-Kategorien in eigener Reihenfolge. */
import { beforeAll, describe, expect, it } from 'vitest';
import { household, today, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});

describe('Regeln: Eingehalten', () => {
  let id = '';
  const kept = async () => (await h.b.get('/api/rules')).body.rules.find((r: { id: string }) => r.id === id).kept;
  it('je Person und Tag einmal, zurücknehmbar', async () => {
    id = (await h.a.post('/api/rules', { title: 'Kein Handy am Esstisch', icon: 'scale', color: '#3d74c5', who: 'both' })).body.id;
    expect(await kept()).toEqual({});
    await h.a.post(`/api/rules/${id}/keep`, { userIds: [h.aId], kept: true });
    const r = await h.a.post(`/api/rules/${id}/keep`, { userIds: [h.aId, h.bId], kept: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await kept()).toEqual({ [h.aId]: { n: 1, last: today() }, [h.bId]: { n: 1, last: today() } });
    await h.a.post(`/api/rules/${id}/keep`, { userIds: [h.aId], kept: false });
    expect(Object.keys(await kept())).toEqual([h.bId]);
  });
  it('Verstoß am selben Tag hebt „eingehalten“ auf und sperrt es', async () => {
    await h.a.post(`/api/rules/${id}/breaks`, { userId: h.bId });
    expect(await kept()).toEqual({});
    expect((await h.b.post(`/api/rules/${id}/keep`, { userIds: [h.bId], kept: true })).status).toBe(400);
  });
  it('nur für Personen, für die die Regel gilt', async () => {
    const r = await h.a.post('/api/rules', { title: 'Schuhe wegräumen', icon: 'scale', color: '#3d74c5', who: h.bId });
    expect((await h.a.post(`/api/rules/${r.body.id}/keep`, { userIds: [h.aId], kept: true })).status).toBe(400);
    expect((await h.a.post(`/api/rules/${r.body.id}/keep`, { userIds: ['fremd-1'], kept: true })).status).toBe(400);
    expect((await h.a.post('/api/rules/gibt-es-nicht/keep', { userIds: [h.aId], kept: true })).status).toBe(404);
  });
});

it('Termin-Kategorien: Reihenfolge bleibt wie gespeichert', async () => {
  const cats = (await h.a.get('/api/me')).body.household.calendar.categories as Array<{ id: string }>;
  const next = [cats[2], cats[0], cats[1], ...cats.slice(3)];
  expect((await h.a.patch('/api/settings/household', { calendar: { categories: next } })).status).toBe(200);
  expect((await h.b.get('/api/me')).body.household.calendar.categories.map((c: { id: string }) => c.id)).toEqual(next.map((c) => c.id));
});
