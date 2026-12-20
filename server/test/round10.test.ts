import { describe, it, expect, beforeAll } from 'vitest';
import { household, upload, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});

const pdf = () => ({ name: 'rechnung.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n%%EOF\n') });

describe('Abhaken: gemeinsame Aufgaben + Dokument', () => {
  it('„Nur ich“ hakt den eigenen Teil ab – die Aufgabe bleibt offen, bis die andere Person auch fertig ist', async () => {
    const t = await h.a.post('/api/tasks', { title: 'Keller aufräumen', assignee: 'both' });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const p1 = await h.a.post(`/api/tasks/${t.body.id}/complete`, { scope: 'me', note: 'Regal links fertig' });
    expect(p1.status, JSON.stringify(p1.body)).toBe(200);
    expect(p1.body.partial).toBe(true);
    expect(p1.body.task.status).toBe('open');
    expect(p1.body.task.doneParts.map((p: any) => p.by)).toEqual([h.aId]);
    // nochmal „nur ich“ von derselben Person ändert nichts am Status
    expect((await h.a.post(`/api/tasks/${t.body.id}/complete`, { scope: 'me' })).body.task.status).toBe('open');
    // andere Person hakt ihren Teil ab → erledigt
    const p2 = await h.b.post(`/api/tasks/${t.body.id}/complete`, { scope: 'me' });
    expect(p2.body.partial).toBeUndefined();
    expect(p2.body.task.status).toBe('done');
    expect(p2.body.task.doneParts).toEqual([]);
    expect(p2.body.task.doneNote).toBe('Regal links fertig');
    const hist = (await h.a.get(`/api/activity/task/${t.body.id}`)).body as Array<{ action: string; summary: string }>;
    expect(hist.some((e) => e.action === 'part')).toBe(true);
    expect(hist.find((e) => e.action === 'complete')?.summary).toContain('gemeinsam');
  });

  it('„Wir beide“ erledigt sofort; eigener Teil lässt sich zurücknehmen', async () => {
    const t = await h.a.post('/api/tasks', { title: 'Fenster putzen', assignee: 'both' });
    expect((await h.b.post(`/api/tasks/${t.body.id}/complete`, { scope: 'both' })).body.task.status).toBe('done');
    const u = await h.a.post('/api/tasks', { title: 'Garage', assignee: 'both' });
    await h.a.post(`/api/tasks/${u.body.id}/complete`, { scope: 'me' });
    const back = await h.a.post(`/api/tasks/${u.body.id}/reopen`, {});
    expect(back.body.task.status).toBe('open');
    expect(back.body.task.doneParts).toEqual([]);
    // Aufgabe nur für eine Person: „nur ich“ wird ignoriert, sie ist erledigt
    const v = await h.a.post('/api/tasks', { title: 'Brief abschicken', assignee: h.aId });
    expect((await h.a.post(`/api/tasks/${v.body.id}/complete`, { scope: 'me' })).body.task.status).toBe('done');
  });

  it('Dokument als Nachweis: gespeichert, im Verlauf, beim Wiederöffnen geleert, unbekannte Datei → 400', async () => {
    const f = await upload(h.a, '/api/files', {}, pdf());
    const t = await h.a.post('/api/tasks', { title: 'Strom ablesen' });
    const c = await h.a.post(`/api/tasks/${t.body.id}/complete`, { file: f.body.id });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.task.doneFile).toMatchObject({ id: f.body.id, name: 'rechnung.pdf', mime: 'application/pdf' });
    const hist = (await h.b.get(`/api/activity/task/${t.body.id}`)).body as Array<{ action: string; proof: any }>;
    expect(hist.find((e) => e.action === 'complete')?.proof.file).toBe(f.body.id);
    expect((await h.a.post(`/api/tasks/${t.body.id}/reopen`, {})).body.task.doneFile).toBeNull();
    expect((await h.a.post(`/api/tasks/${t.body.id}/complete`, { file: 'gibtesnicht-1' })).status).toBe(400);
  });
});
