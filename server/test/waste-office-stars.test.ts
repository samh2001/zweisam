import { describe, it, expect, beforeAll } from 'vitest';
import { household, type Household } from './helpers';
import { wasteJobs } from '../src/services/scheduler';
import { runCaseReminders } from '../src/routes/office';

let h: Household;
beforeAll(async () => {
  h = await household();
});

const notes = async (c: Household['a']) => (await c.get('/api/notifications')).body.items as Array<{ title: string; body: string; type: string }>;

describe('Müllkalender', () => {
  let rest = '';
  let bio = '';

  it('Abfuhrarten, Rhythmus, Ausnahmen und Feiertagsverschiebung', async () => {
    const t = await h.a.post('/api/waste/types', {
      name: 'Restmüll',
      color: '#5b6472',
      icon: 'trash-2',
      responsible: { mode: 'rotate', order: [h.aId, h.bId] },
      autoTask: true,
      reminders: { eve: true, day: false, custom: [] },
    });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    rest = t.body.id;
    // Freitags, alle 2 Wochen ab 04.12.2026
    const s = await h.a.post('/api/waste/schedules', { typeId: rest, rule: { freq: 'week', interval: 2, start: '2026-12-04' } });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const b = await h.a.post('/api/waste/types', { name: 'Bio', color: '#4c9a2a', icon: 'leaf', reminders: { eve: false, day: true, custom: [] } });
    bio = b.body.id;
    await h.a.post('/api/waste/schedules', { typeId: bio, dates: ['2026-12-10', '2026-12-17'] });

    // Feiertagsverschiebung aktivieren (NRW, ganze Woche)
    const p = await h.a.patch('/api/settings/household', { waste: { shift: { enabled: true, state: 'NW', mode: 'week' } } });
    expect(p.status, JSON.stringify(p.body)).toBe(200);

    const w = await h.b.get('/api/waste?from=2026-12-01&to=2027-01-10');
    const restDates = w.body.pickups.filter((x: { typeId: string }) => x.typeId === rest);
    // 04.12., 18.12., 01.01.2027 (Neujahr → Samstag 02.01.)
    expect(restDates.map((x: { date: string }) => x.date)).toEqual(['2026-12-04', '2026-12-18', '2027-01-02']);
    const ny = restDates[2];
    expect(ny.original).toBe('2027-01-01');
    expect(ny.reason).toBe('holiday');
    expect(ny.holiday).toMatch(/Neujahr/);
    // Zuständigkeit wechselt je Abholung
    expect(restDates[0].responsible).not.toBe(restDates[1].responsible);
    expect([h.aId, h.bId]).toContain(restDates[0].responsible);

    // Ausnahme: Bio am 17.12. auf 19.12. verschoben, Sondertermin am 23.12.
    await h.a.post('/api/waste/exceptions', { typeId: bio, date: '2026-12-17', kind: 'move', to: '2026-12-19', note: 'Ausweichtermin' });
    await h.a.post('/api/waste/exceptions', { typeId: bio, date: '2026-12-23', kind: 'extra' });
    const w2 = await h.a.get('/api/waste?from=2026-12-01&to=2026-12-31');
    const bioDates = w2.body.pickups.filter((x: { typeId: string }) => x.typeId === bio).map((x: { date: string }) => x.date);
    expect(bioDates).toEqual(['2026-12-10', '2026-12-19', '2026-12-23']);
  });

  it('Erinnerung am Vorabend an die zuständige Person, automatische Aufgabe genau einmal', async () => {
    // Donnerstag 17.12.2026, 19:30 Uhr Berlin = 18:30 UTC → Vorabend der Abholung am 18.12.
    const now = Date.parse('2026-12-17T18:30:00Z');
    wasteJobs(now);
    wasteJobs(now + 60_000);
    const w = await h.a.get('/api/waste?from=2026-12-18&to=2026-12-18');
    const pick = w.body.pickups.find((x: { typeId: string }) => x.typeId === rest);
    const resp = pick.responsible as string;
    const respClient = resp === h.aId ? h.a : h.b;
    const otherClient = resp === h.aId ? h.b : h.a;
    const mine = (await notes(respClient)).filter((n) => n.type === 'waste');
    expect(mine).toHaveLength(1);
    expect(mine[0].title).toMatch(/Morgen: Restmüll/);
    expect(mine[0].body).toBe('Du bist dran');
    expect((await notes(otherClient)).filter((n) => n.type === 'waste')).toHaveLength(0);
    // automatische Aufgabe existiert genau einmal
    const tasks = (await h.a.get('/api/tasks')).body.filter((t: { title: string }) => t.title === 'Restmüll rausbringen');
    expect(tasks).toHaveLength(1);
    expect(tasks[0].assignee).toBe(resp);
    expect(pick.taskId).toBe(tasks[0].id);
  });

  it('Erledigt-Markierung stoppt weitere Erinnerungen und erledigt die Aufgabe', async () => {
    const r = await h.wall.post('/api/waste/done', { typeId: rest, date: '2026-12-18', done: true });
    expect(r.status).toBe(200);
    const before = (await notes(h.a)).length + (await notes(h.b)).length;
    // eigene Erinnerung am Abholtag selbst würde jetzt greifen – darf aber nicht mehr kommen
    await h.a.patch(`/api/waste/types/${rest}`, { reminders: { eve: true, day: true, custom: [] } });
    wasteJobs(Date.parse('2026-12-18T06:00:00Z'));
    const after = (await notes(h.a)).length + (await notes(h.b)).length;
    expect(after).toBe(before);
    const t = (await h.a.get('/api/tasks')).body.find((x: { title: string }) => x.title === 'Restmüll rausbringen');
    expect(t.status).toBe('done');
  });

  it('Bio-Erinnerung am Abholtag geht an beide (keine Zuständigkeit)', async () => {
    wasteJobs(Date.parse('2026-12-19T06:00:00Z'));
    expect((await notes(h.a)).filter((n) => n.title.includes('Bio'))).toHaveLength(1);
    expect((await notes(h.b)).filter((n) => n.title.includes('Bio'))).toHaveLength(1);
  });
});

describe('Haushaltsbüro', () => {
  const formId = async (key: string) => ((await h.a.get('/api/forms')).body as Array<{ id: string; key: string }>).find((f) => f.key === key)!.id;

  it('Reparaturauftrag: Erinnerungen bis zum Abschluss, dann Stopp', async () => {
    const typeId = await formId('repair');
    const c = await h.a.post('/api/cases', { typeId, data: { object: 'Wasserhahn Küche', defect: 'tropft' }, to: h.bId });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.assignee).toBe(h.bId);
    const id = c.body.id;
    const t0 = Date.now();
    runCaseReminders(t0 + 25 * 3600_000);
    runCaseReminders(t0 + 25 * 3600_000); // gleiche Zeit → keine Doppelung
    let rem = (await notes(h.b)).filter((n) => n.type === 'case_reminder');
    expect(rem).toHaveLength(1);
    runCaseReminders(t0 + 74 * 3600_000);
    rem = (await notes(h.b)).filter((n) => n.type === 'case_reminder');
    expect(rem).toHaveLength(2);

    // Status „erledigt“ (abgeschlossen) → keine weiteren Erinnerungen
    const s = await h.b.post(`/api/cases/${id}/status`, { status: 'done', comment: 'Dichtung getauscht' });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    runCaseReminders(t0 + 200 * 3600_000);
    runCaseReminders(t0 + 400 * 3600_000);
    expect((await notes(h.b)).filter((n) => n.type === 'case_reminder')).toHaveLength(2);
    // Anna bekommt die Statusmeldung
    expect((await notes(h.a)).some((n) => n.title.includes('Reparatur'))).toBe(true);
    const detail = await h.a.get(`/api/cases/${id}`);
    expect(detail.body.history.length).toBeGreaterThanOrEqual(3);
  });

  it('Erinnerungen pausieren', async () => {
    const typeId = await formId('repair');
    const c = await h.a.post('/api/cases', { typeId, data: { object: 'Lampe Flur', defect: 'flackert' }, to: h.bId });
    const until = new Date(Date.now() + 500 * 3600_000).toISOString();
    await h.b.post(`/api/cases/${c.body.id}/reminder`, { pausedUntil: until });
    const before = (await notes(h.b)).filter((n) => n.type === 'case_reminder').length;
    runCaseReminders(Date.now() + 100 * 3600_000);
    expect((await notes(h.b)).filter((n) => n.type === 'case_reminder').length).toBe(before);
  });

  it('Lobmeldung mit Stern: genau ein Stern, auch bei Wiederholung', async () => {
    const typeId = await formId('praise');
    const id = '7b1d3f6e-2f4a-4c55-9c1e-0a1b2c3d4e5f';
    const body = { id, typeId, data: { occasion: 'Bad geputzt', star: true }, to: h.bId };
    await h.a.post('/api/cases', body);
    await h.a.post('/api/cases', body);
    await h.a.post(`/api/cases/${id}/star`);
    const s = await h.a.get('/api/stars');
    const fromPraise = s.body.stars.filter((x: { reason: string | null }) => x.reason?.includes('Bad geputzt'));
    expect(fromPraise).toHaveLength(1);
    expect(s.body.totals[h.bId]).toBe(1);
  });

  it('Eigenes Formular: neue Version lässt alte Vorgänge unverändert', async () => {
    const def = {
      name: 'Urlaubsantrag',
      icon: 'plane',
      color: '#3d74c5',
      fields: [{ id: 'ziel', label: 'Ziel', type: 'text', required: true }],
      statuses: [
        { key: 'open', label: 'Eingereicht', kind: 'open', color: '#888888' },
        { key: 'ok', label: 'Genehmigt', kind: 'closed', stamp: 'GENEHMIGT', color: '#2e7d32' },
      ],
      defaultAssignee: 'recipient',
      reminder: { enabled: false, firstAfterHours: 24, intervalHours: 24, maxCount: 1 },
    };
    const f = await h.a.post('/api/forms', { def });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    const c1 = await h.b.post('/api/cases', { typeId: f.body.id, data: { ziel: 'Ostsee' }, to: h.aId });
    expect(c1.status, JSON.stringify(c1.body)).toBe(200);
    const def2 = { ...def, fields: [...def.fields, { id: 'tage', label: 'Tage', type: 'number', required: true }] };
    const f2 = await h.a.put(`/api/forms/${f.body.id}`, { def: def2, baseVersion: 1 });
    expect(f2.body.version).toBe(2);
    // veraltete Version → Konflikt
    expect((await h.b.put(`/api/forms/${f.body.id}`, { def, baseVersion: 1 })).status).toBe(409);
    // neuer Vorgang braucht das neue Pflichtfeld
    expect((await h.b.post('/api/cases', { typeId: f.body.id, data: { ziel: 'Alpen' }, to: h.aId })).status).toBe(400);
    const old = await h.a.get(`/api/cases/${c1.body.id}`);
    expect(old.body.case.typeVersion ?? old.body.case.version).toBeTruthy();
    expect(old.body.case.def?.fields?.length ?? 1).toBe(1);
    // Stempel beim Abschluss
    const done = await h.a.post(`/api/cases/${c1.body.id}/status`, { status: 'ok' });
    expect(JSON.stringify(done.body)).toContain('GENEHMIGT');
  });

  it('Wandtablet: Antrag nur mit ausgewählter Person', async () => {
    const typeId = await formId('repair');
    h.wall.acting = null;
    expect((await h.wall.post('/api/cases', { typeId, data: { object: 'Tür', defect: 'quietscht' }, to: h.aId })).status).toBe(403);
    h.wall.acting = h.bId;
    const r = await h.wall.post('/api/cases', { typeId, data: { object: 'Tür', defect: 'quietscht' }, to: h.aId });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.fromUser ?? r.body.from).toBe(h.bId);
    h.wall.acting = null;
  });
});

describe('Gute Nudel Board', () => {
  it('Stern für sich selbst ist nicht möglich', async () => {
    const r = await h.a.post('/api/stars', { to: h.aId, reason: 'Ich bin toll' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('self_star');
  });

  it('Stern vergeben (idempotent), korrigieren, Zähler stimmt', async () => {
    const id = '1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5';
    const s1 = await h.b.post('/api/stars', { id, to: h.aId, reason: 'Frühstück gemacht' });
    await h.b.post('/api/stars', { id, to: h.aId, reason: 'Frühstück gemacht' });
    expect(s1.status).toBe(200);
    let s = await h.a.get('/api/stars');
    expect(s.body.totals[h.aId]).toBe(1);
    expect((await notes(h.a)).filter((n) => n.type === 'star')).toHaveLength(1);
    await h.b.post(`/api/stars/${id}/revoke`, { note: 'aus Versehen' });
    s = await h.a.get('/api/stars');
    expect(s.body.totals[h.aId] ?? 0).toBe(0);
    // bleibt in der Historie sichtbar
    expect(s.body.stars.find((x: { id: string }) => x.id === id).revokedAt).toBeTruthy();
  });

  it('Stern nachträglich bearbeiten', async () => {
    const r = await h.a.post('/api/stars', { to: h.bId, reason: 'Gekocht' });
    const p = await h.a.patch(`/api/stars/${r.body.id}`, { reason: 'Lecker gekocht', message: 'Danke!' });
    expect(p.status).toBe(200);
    expect(p.body.reason).toBe('Lecker gekocht');
    expect(p.body.message).toBe('Danke!');
  });

  it('Zwischenziel: Benachrichtigung genau beim Erreichen', async () => {
    const have = (await h.a.get('/api/stars')).body.totals[h.bId] ?? 0;
    const p = await h.a.patch('/api/settings/household', { stars: { milestones: [{ at: have + 2, label: 'Kino nach Wahl' }], milestoneScope: 'total' } });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const goal = async () => (await notes(h.b)).filter((n) => n.body === 'Kino nach Wahl');
    // erster weiterer Stern: noch nichts, zweiter: Ziel erreicht
    await h.a.post('/api/stars', { to: h.bId, reason: 'Aufgeräumt' });
    expect(await goal()).toHaveLength(0);
    await h.a.post('/api/stars', { to: h.bId, reason: 'Mitgedacht' });
    expect(await goal()).toHaveLength(1);
    expect((await notes(h.a)).filter((n) => n.body === 'Kino nach Wahl')).toHaveLength(1);
    await h.a.post('/api/stars', { to: h.bId, reason: 'Gekocht' });
    expect(await goal()).toHaveLength(1);
  });
});
