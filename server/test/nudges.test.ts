import { describe, it, expect, beforeAll } from 'vitest';
import { household, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});

describe('Anstupsen & Anfragen', () => {
  it('Anstupsen: poppt beim anderen auf, „Okay“ erledigt es; landet in den Hinweisen', async () => {
    const r = await h.a.post('/api/nudges', { kind: 'nudge', emoji: '👀', text: 'Schau mal aufs Handy' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.to).toBe(h.bId);
    const inc = (await h.b.get('/api/nudges')).body.incoming;
    expect(inc).toHaveLength(1);
    expect(inc[0].text).toBe('Schau mal aufs Handy');
    expect((await h.a.get('/api/nudges')).body.incoming).toHaveLength(0);
    const notes = (await h.b.get('/api/notifications')).body.items as Array<{ type: string; title: string }>;
    expect(notes.some((n) => n.type === 'nudge' && n.title.includes('stupst dich an'))).toBe(true);
    // nur die Empfängerin darf antworten; beim Stupsen zählt jede Antwort als „gesehen“
    expect((await h.a.post(`/api/nudges/${r.body.id}/answer`, { answer: 'yes' })).status).toBe(404);
    const ans = await h.b.post(`/api/nudges/${r.body.id}/answer`, { answer: 'yes' });
    expect(ans.body.answer).toBe('seen');
    expect((await h.b.get('/api/nudges')).body.incoming).toHaveLength(0);
    // beim Absender kein Antwort-Popup für einen einfachen Stupser
    expect((await h.a.get('/api/nudges')).body.answers).toHaveLength(0);
  });

  it('Anfrage: Antwort poppt beim Absender auf, bis er sie gesehen hat', async () => {
    expect((await h.a.post('/api/nudges', { kind: 'request', text: '' })).status).toBe(400);
    const r = await h.a.post('/api/nudges', { kind: 'request', emoji: '🍕', text: 'Was zu essen holen?' });
    expect(r.status).toBe(200);
    await h.b.post(`/api/nudges/${r.body.id}/answer`, { answer: 'later' });
    const mine = (await h.a.get('/api/nudges')).body;
    const a = mine.answers.find((x: { id: string }) => x.id === r.body.id);
    expect(a.answer).toBe('later');
    expect((await h.b.post(`/api/nudges/${r.body.id}/seen`, {})).status).toBe(404);
    expect((await h.a.post(`/api/nudges/${r.body.id}/seen`, {})).status).toBe(200);
    expect((await h.a.get('/api/nudges')).body.answers.find((x: { id: string }) => x.id === r.body.id)).toBeUndefined();
    const notes = (await h.a.get('/api/notifications')).body.items as Array<{ title: string }>;
    expect(notes.some((n) => n.title.includes('Später'))).toBe(true);
  });

  it('Wandtablet darf nicht stupsen; zu oft hintereinander wird gebremst', async () => {
    expect((await h.wall.post('/api/nudges', { kind: 'nudge' })).status).toBe(403);
    let last = 200;
    for (let i = 0; i < 14 && last === 200; i++) last = (await h.b.post('/api/nudges', { kind: 'nudge' })).status;
    expect(last).toBe(400);
  });
});

describe('Bereichs-Punkte', () => {
  it('ungelesene Hinweise je Bereich; Bereich öffnen setzt nur diesen zurück', async () => {
    await h.b.post('/api/tasks', { title: 'Punkt-Probe', assignee: 'both' });
    const u = (await h.a.get('/api/notifications/unread')).body;
    expect(u.byModule.tasks).toBeGreaterThan(0);
    expect(u.byModule.partner).toBeUndefined();
    expect((await h.a.post('/api/notifications/read-module', { module: 'nix' })).body.changed).toBe(0);
    const before = u.unread;
    expect((await h.a.post('/api/notifications/read-module', { module: 'tasks' })).status).toBe(200);
    const v = (await h.a.get('/api/notifications/unread')).body;
    expect(v.byModule.tasks).toBeUndefined();
    expect(v.unread).toBe(before - u.byModule.tasks);
  });
});
