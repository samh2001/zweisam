import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { household, today, addDays, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});
afterAll(async () => {
  await h.app.close();
});

const uuid = () => crypto.randomUUID();

describe('Echtzeit', () => {
  it('Änderung von Anna erscheint bei Ben ohne Neuladen (Live-Kanal)', async () => {
    await h.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (h.app.server.address() as { port: number }).port;
    const got = await new Promise<string>((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/stream', headers: { cookie: h.b.cookie } }, (res) => {
        expect(res.statusCode).toBe(200);
        let buf = '';
        res.on('data', async (chunk: Buffer) => {
          buf += chunk.toString();
          if (buf.includes('event: hello') && !buf.includes('"shopping"')) {
            if (!(res as unknown as { sent?: boolean }).sent) {
              (res as unknown as { sent?: boolean }).sent = true;
              await h.a.post('/api/shopping', { name: 'Brot', via: 'manual' });
            }
          }
          if (buf.includes('"shopping"')) {
            req.destroy();
            resolve(buf);
          }
        });
      });
      req.on('error', (e) => (String(e).includes('socket hang up') ? null : reject(e)));
      setTimeout(() => reject(new Error('kein Ereignis')), 5000);
    });
    expect(got).toMatch(/data: \{"t":\["shopping"\]/);
    // Der Kanal überträgt keine Inhalte, nur Bereiche
    expect(got).not.toContain('Brot');
  });

  it('ohne Anmeldung kein Live-Kanal', async () => {
    const r = await h.app.inject({ method: 'GET', url: '/api/stream' });
    expect(r.statusCode).toBe(401);
  });
});

describe('Aufgaben', () => {
  it('Wiederkehrende Aufgabe mit Rotation: Erledigen erzeugt genau eine Folgeaufgabe für die andere Person', async () => {
    const due = today();
    const t = await h.a.post('/api/tasks', {
      title: 'Bad putzen',
      dueDate: due,
      assignee: h.aId,
      repeat: { rule: { freq: 'week', interval: 1, start: due }, basis: 'schedule', rotation: [h.aId, h.bId] },
    });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const c1 = await h.a.post(`/api/tasks/${t.body.id}/complete`);
    expect(c1.status).toBe(200);
    expect(c1.body.next.assignee).toBe(h.bId);
    expect(c1.body.next.dueDate).toBe(addDays(due, 7));
    // doppelt erledigen (z. B. Wand + Handy gleichzeitig) → keine zweite Folgeaufgabe
    const c2 = await h.b.post(`/api/tasks/${t.body.id}/complete`);
    expect(c2.body.next.id).toBe(c1.body.next.id);
    const open = (await h.a.get('/api/tasks')).body.filter((x: { title: string; status: string }) => x.title === 'Bad putzen' && x.status === 'open');
    expect(open).toHaveLength(1);
    // Rotation geht weiter: Ben erledigt → wieder Anna
    const c3 = await h.b.post(`/api/tasks/${c1.body.next.id}/complete`);
    expect(c3.body.next.assignee).toBe(h.aId);
    expect(c3.body.next.dueDate).toBe(addDays(due, 14));
  });

  it('Rückgängig (wieder öffnen) entfernt die Folgeaufgabe', async () => {
    const due = today();
    const t = await h.a.post('/api/tasks', { title: 'Blumen gießen', dueDate: due, assignee: 'both', repeat: { rule: { freq: 'day', interval: 3, start: due } } });
    const c = await h.a.post(`/api/tasks/${t.body.id}/complete`);
    expect(c.body.next).toBeTruthy();
    const r = await h.a.post(`/api/tasks/${t.body.id}/reopen`);
    expect(r.body.removedNext).toBe(c.body.next.id);
    const open = (await h.a.get('/api/tasks')).body.filter((x: { title: string; status: string }) => x.title === 'Blumen gießen' && x.status === 'open');
    expect(open).toHaveLength(1);
    expect(open[0].id).toBe(t.body.id);
  });

  it('Wiederholung „ab Erledigung“ rechnet vom Erledigungstag', async () => {
    const t = await h.a.post('/api/tasks', {
      title: 'Kühlschrank abtauen',
      dueDate: addDays(today(), -10),
      assignee: h.bId,
      repeat: { rule: { freq: 'day', interval: 30, start: addDays(today(), -10) }, basis: 'completion' },
    });
    const c = await h.b.post(`/api/tasks/${t.body.id}/complete`);
    expect(c.body.next.dueDate).toBe(addDays(today(), 30));
  });

  it('Private Aufgaben sieht die andere Person nicht', async () => {
    const t = await h.a.post('/api/tasks', { title: 'Überraschung planen', visibility: 'private', assignee: h.aId });
    expect(t.status).toBe(200);
    const list = (await h.b.get('/api/tasks')).body;
    expect(list.some((x: { id: string }) => x.id === t.body.id)).toBe(false);
    expect((await h.b.get(`/api/tasks/${t.body.id}`)).status).toBe(404);
    expect((await h.b.post(`/api/tasks/${t.body.id}/complete`)).status).toBe(404);
  });

  it('Gleichzeitige Bearbeitung: veraltete Version gibt Konflikt statt stillem Überschreiben', async () => {
    const t = await h.a.post('/api/tasks', { title: 'Steuer', assignee: h.aId });
    const v = t.body.version;
    expect((await h.a.patch(`/api/tasks/${t.body.id}`, { title: 'Steuererklärung', baseVersion: v })).status).toBe(200);
    const stale = await h.b.patch(`/api/tasks/${t.body.id}`, { title: 'Steuer 2026', baseVersion: v });
    expect(stale.status).toBe(409);
  });

  it('Löschen ist rückgängig machbar und bleibt in der Historie', async () => {
    const t = await h.a.post('/api/tasks', { title: 'Löschtest' });
    expect((await h.a.del(`/api/tasks/${t.body.id}`)).status).toBe(200);
    expect((await h.a.get('/api/tasks')).body.some((x: { id: string }) => x.id === t.body.id)).toBe(false);
    expect((await h.a.post(`/api/tasks/${t.body.id}/restore`)).status).toBe(200);
    expect((await h.a.get('/api/tasks')).body.some((x: { id: string }) => x.id === t.body.id)).toBe(true);
    const act = await h.a.get(`/api/activity/task/${t.body.id}`);
    expect(act.status).toBe(200);
    expect(act.body.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Einkaufsliste und Scanner', () => {
  it('Unbekannter Barcode: keine erfundenen Produktdaten, Zuordnung wird gemerkt', async () => {
    const s1 = uuid();
    const r = await h.wall.post('/api/scan', { scanId: s1, barcode: '4006381333931', source: 'wall' });
    expect(r.status).toBe(200);
    expect(r.body.result).toBe('unknown');
    expect(r.body.product).toBeNull();
    expect(r.body.item).toBeNull();
    const unknown = (await h.a.get('/api/scan/unknown')).body;
    expect(unknown.some((u: { barcode: string }) => u.barcode === '4006381333931')).toBe(true);

    const as = await h.a.post(`/api/scan/${s1}/assign`, { name: 'Textmarker', category: 'Haushalt' });
    expect(as.status, JSON.stringify(as.body)).toBe(200);
    expect(as.body.item.name).toBe('Textmarker');
    expect((await h.a.get('/api/scan/unknown')).body.some((u: { barcode: string }) => u.barcode === '4006381333931')).toBe(false);

    // nächster Scan desselben Codes wird erkannt
    const r2 = await h.b.post('/api/scan', { scanId: uuid(), barcode: '4006381333931', source: 'phone' });
    expect(r2.body.result).toBe('incremented');
    expect(r2.body.product.name).toBe('Textmarker');
  });

  const qty = async () =>
    (await h.a.get('/api/shopping')).body.find((i: { name: string; status: string }) => i.name === 'Textmarker' && i.status === 'open').qty;

  it('Gleicher Scan (gleiche Scan-ID, z. B. Wiederholung nach Verbindungsabbruch) zählt genau einmal', async () => {
    const id = uuid();
    const a = await h.b.post('/api/scan', { scanId: id, barcode: '4006381333931', source: 'phone', deliberate: true });
    expect(a.body.result).toBe('incremented');
    const b = await h.b.post('/api/scan', { scanId: id, barcode: '4006381333931', source: 'phone', deliberate: true });
    expect(b.body.result).toBe('incremented');
    expect(await qty()).toBe(3);
  });

  it('Doppelerkennung desselben Codes innerhalb von 2 s wird nicht doppelt gezählt', async () => {
    const r = await h.b.post('/api/scan', { scanId: uuid(), barcode: '4006381333931', source: 'phone' });
    expect(r.body.result).toBe('duplicate');
    expect(await qty()).toBe(3);
    // bewusst erneut gescannt → zählt
    const d = await h.b.post('/api/scan', { scanId: uuid(), barcode: '4006381333931', source: 'phone', deliberate: true });
    expect(d.body.result).toBe('incremented');
    expect(await qty()).toBe(4);
  });

  it('Scan rückgängig machen', async () => {
    const id = uuid();
    const r = await h.b.post('/api/scan', { scanId: id, barcode: '4006381333931', source: 'phone', deliberate: true });
    expect(r.body.result).toBe('incremented');
    const before = r.body.item.qty;
    await h.b.post(`/api/scan/${id}/undo`);
    const item = (await h.a.get('/api/shopping')).body.find((i: { name: string; status: string }) => i.name === 'Textmarker' && i.status === 'open');
    expect(item.qty).toBe(before - 1);
  });

  it('Testscan in den Einstellungen verändert die Liste nicht', async () => {
    const before = (await h.a.get('/api/shopping')).body.length;
    const r = await h.a.post('/api/scan', { scanId: uuid(), barcode: '4006381333931', source: 'test' });
    expect(r.status).toBe(200);
    expect((await h.a.get('/api/shopping')).body.length).toBe(before);
  });

  it('Manuell hinzugefügter gleicher Artikel wird zusammengeführt statt doppelt', async () => {
    const a = await h.a.post('/api/shopping', { name: 'Äpfel', via: 'manual' });
    const b = await h.b.post('/api/shopping', { name: 'äpfel', via: 'quick' });
    expect(b.body.merged).toBe(true);
    expect(b.body.item.id).toBe(a.body.item.id);
  });

  it('Abhaken und rückgängig', async () => {
    const it = await h.a.post('/api/shopping', { name: 'Senf', via: 'manual' });
    const c = await h.wall.post(`/api/shopping/${it.body.item.id}/check`, { done: true });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    let row = (await h.a.get('/api/shopping')).body.find((i: { id: string }) => i.id === it.body.item.id);
    expect(row.status).toBe('done');
    await h.wall.post(`/api/shopping/${it.body.item.id}/check`, { done: false });
    row = (await h.a.get('/api/shopping')).body.find((i: { id: string }) => i.id === it.body.item.id);
    expect(row.status).toBe('open');
  });
});
