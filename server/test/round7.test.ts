import { describe, it, expect, beforeAll } from 'vitest';
import { household, today, addDays, upload, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});

const preview = (c: Household['a'], type: string, id: string) => c.get(`/api/chat/ref?type=${type}&id=${encodeURIComponent(id)}`);

describe('Chat: auf alles antworten – Verweise auf weitere Bereiche', () => {
  it('Ganzer Einkaufszettel: offene Artikel live, nur die eine ID', async () => {
    const empty = await preview(h.a, 'list', 'einkauf');
    expect(empty.status, JSON.stringify(empty.body)).toBe(200);
    expect(empty.body.sub).toBe('Alles erledigt');
    for (const name of ['Milch', 'Brot', 'Eier', 'Butter']) expect((await h.a.post('/api/shopping', { name })).status).toBe(200);
    const sent = await h.a.post('/api/chat', { id: 'r7-list', kind: 'ref', ref: { type: 'list', id: 'einkauf' }, text: 'Fehlt noch was?' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.ref).toMatchObject({ title: 'Einkaufszettel', state: 'open', link: '/einkauf' });
    expect(sent.body.ref.sub).toBe('4 offen · Milch, Brot, Eier +1');
    expect(sent.body.text).toBe('Fehlt noch was?');
    expect((await preview(h.a, 'list', 'anderer')).status).toBe(404);
    // Antworten auf den Verweis
    const rep = await h.b.post('/api/chat', { id: 'r7-list-re', kind: 'text', text: 'Kaffee!', replyTo: 'r7-list' });
    expect(rep.body.replyTo).toBe('r7-list');
  });

  it('Countdown: nächster Termin (jährlich) und Link zum Öffnen', async () => {
    const d = addDays(today(), 10);
    const c = await h.a.post('/api/countdowns', { title: 'Urlaub', date: d, kind: 'vacation' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const r = await preview(h.b, 'countdown', c.body.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.title).toBe('Urlaub');
    expect(r.body.sub).toMatch(/^in 10 Tagen · /);
    expect(r.body.link).toBe(`/pinnwand/countdowns?c=${c.body.id}`);
    const last = addDays(today(), -3);
    const y = Number(last.slice(0, 4)) - 30;
    const b = await h.a.post('/api/countdowns', { title: 'Geburtstag Oma', date: `${y}${last.slice(4)}`, kind: 'birthday', yearly: true });
    const rb = await preview(h.a, 'countdown', b.body.id);
    expect(rb.body.state).toBe('open');
    expect(rb.body.sub).toMatch(/^in 36[23] Tagen/);
  });

  it('Dokument: geteilt sichtbar, privates nicht teilbar und für die andere Person verborgen', async () => {
    const f = await upload(h.a, '/api/files', {}, { name: 'ausweis.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n%%EOF\n') });
    const shared = await h.a.post('/api/documents', { title: 'Mietvertrag', category: 'Wohnung', fileId: f.body.id, validUntil: '2030-12-31' });
    expect(shared.status, JSON.stringify(shared.body)).toBe(200);
    const r = await preview(h.b, 'doc', shared.body.id);
    expect(r.body.title).toBe('Mietvertrag');
    expect(r.body.sub).toContain('Wohnung');
    expect(r.body.sub).toContain('gültig bis');
    const f2 = await upload(h.a, '/api/files', {}, { name: 'geheim.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n%%EOF\n') });
    const priv = await h.a.post('/api/documents', { title: 'Arbeitsvertrag', category: 'Verträge', fileId: f2.body.id, visibility: 'private' });
    const p = await preview(h.a, 'doc', priv.body.id);
    expect(p.status).toBe(400);
    expect(p.body.error).toBe('ref_private');
  });

  it('Buchung: Betrag + Kategorie, private Buchung nicht teilbar, Storno als erledigt', async () => {
    const d = today();
    const tx = await h.a.post('/api/finance/tx', { kind: 'expense', date: d, amount: 4599, description: 'Wocheneinkauf', payer: h.aId, split: { mode: 'equal' } });
    expect(tx.status, JSON.stringify(tx.body)).toBe(200);
    const sent = await h.a.post('/api/chat', { id: 'r7-tx-msg', kind: 'ref', ref: { type: 'tx', id: tx.body.id }, text: 'Teilen wir?' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.ref.title).toBe('Wocheneinkauf');
    expect(sent.body.ref.sub).toMatch(/^45,99\s€/);
    expect(sent.body.ref.link).toBe(`/finanzen/buchungen?b=${tx.body.id}`);
    expect((await h.a.post(`/api/finance/tx/${tx.body.id}/cancel`, { cancelled: true })).status).toBe(200);
    const after = (await h.b.get('/api/chat?limit=50')).body.messages.find((m: { id: string }) => m.id === 'r7-tx-msg');
    expect(after.ref.state).toBe('done');
    const priv = await h.a.post('/api/finance/tx', { kind: 'expense', date: d, amount: 1000, description: 'Geschenk', visibility: 'private', split: { mode: 'equal' } });
    expect(priv.status, JSON.stringify(priv.body)).toBe(200);
    expect((await preview(h.a, 'tx', priv.body.id)).body.error).toBe('ref_private');
  });

  it('Sparziel: Fortschritt live', async () => {
    const g = await h.a.post('/api/finance/goals', { name: 'Neues Sofa', target: 80000, color: '#3d74c5', icon: 'piggy-bank' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    await h.a.post(`/api/finance/goals/${g.body.id}/entries`, { entryId: 'r7-goal-e1', amount: 20000 });
    const r = await preview(h.b, 'goal', g.body.id);
    expect(r.body.title).toBe('Neues Sofa');
    expect(r.body.sub).toMatch(/200,00\s€ von 800,00\s€ · 25 %/);
    expect(r.body.state).toBe('open');
  });

  it('Müllabholung: Datum, „rausgestellt“ live, ungültige ID', async () => {
    const t = await h.a.post('/api/waste/types', { name: 'Papier', color: '#3d74c5', icon: 'trash-2', reminders: { eve: false, day: false, custom: [] } });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const d = addDays(today(), 2);
    const id = `${t.body.id}:${d}`;
    const sent = await h.a.post('/api/chat', { id: 'r7-waste', kind: 'ref', ref: { type: 'waste', id } });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.ref).toMatchObject({ title: 'Papier', state: 'open', link: '/muell' });
    expect(sent.body.ref.sub).toMatch(/· in 2 Tagen$/);
    await h.b.post('/api/waste/done', { typeId: t.body.id, date: d, done: true });
    expect((await preview(h.a, 'waste', id)).body.state).toBe('done');
    expect((await preview(h.a, 'waste', `${t.body.id}:kein-datum`)).status).toBe(404);
  });
});

describe('Runde 8: Hinweise stapeln sich nicht', () => {
  it('Chat landet nur als Push, nicht in der Hinweis-Liste', async () => {
    const before = (await h.b.get('/api/notifications')).body.items.length as number;
    expect((await h.a.post('/api/chat', { id: 'r8-chat-note', kind: 'text', text: 'Hallo du' })).status).toBe(200);
    const list = (await h.b.get('/api/notifications')).body.items as Array<{ type: string }>;
    expect(list.length).toBe(before);
    const all = (await h.b.get('/api/notifications?all=1')).body.items as Array<{ type: string; body: string }>;
    expect(all.some((n) => n.type === 'chat' && n.body.includes('Hallo du'))).toBe(true);
  });

  it('Gezeigte Hinweise als gelesen, Liste leeren nur eigene', async () => {
    await h.a.post('/api/notify/test', { channel: 'app' });
    await h.b.post('/api/notify/test', { channel: 'app' });
    const items = (await h.a.get('/api/notifications')).body.items as Array<{ id: string; readAt: string | null }>;
    const ids = items.filter((n) => !n.readAt).map((n) => n.id);
    expect(ids.length).toBeGreaterThan(0);
    expect((await h.a.post('/api/notifications/read-all', { ids })).status).toBe(200);
    expect((await h.a.get('/api/notifications/unread')).body.unread).toBe(0);
    // fremde IDs ändern nichts
    const bIds = ((await h.b.get('/api/notifications')).body.items as Array<{ id: string }>).map((n) => n.id);
    await h.a.post('/api/notifications/read-all', { ids: bIds });
    expect((await h.b.get('/api/notifications/unread')).body.unread).toBeGreaterThan(0);
    expect((await h.a.del('/api/notifications')).status).toBe(200);
    expect((await h.a.get('/api/notifications')).body.items.length).toBe(0);
    expect((await h.b.get('/api/notifications')).body.items.length).toBeGreaterThan(0);
  });
});

describe('Runde 8: Aufräumen', () => {
  it('Gelesenes nach 14 Tagen, alles nach 30 Tagen weg', async () => {
    const { db } = await import('../src/db/db');
    const { cleanup } = await import('../src/services/scheduler');
    const uid = h.bId;
    const ins = db().prepare(`INSERT INTO notifications (id, user_id, type, title, body, link, dedupe, created_at, read_at, in_app) VALUES (?, ?, 'system', ?, '', NULL, ?, ?, ?, 1)`);
    const ago = (d: number) => new Date(Date.now() - d * 86400_000).toISOString();
    ins.run('r8-old-read', uid, 'alt gelesen', 'r8-a', ago(20), ago(19));
    ins.run('r8-old-unread', uid, 'alt ungelesen', 'r8-b', ago(20), null);
    ins.run('r8-very-old', uid, 'sehr alt', 'r8-c', ago(40), null);
    ins.run('r8-new-read', uid, 'neu gelesen', 'r8-d', ago(2), ago(1));
    cleanup();
    const left = (db().prepare("SELECT id FROM notifications WHERE id LIKE 'r8-%'").all() as Array<{ id: string }>).map((r) => r.id).sort();
    expect(left).toEqual(['r8-new-read', 'r8-old-unread']);
  });
});

describe('Runde 8: Ausblenden je Person', () => {
  it('speichert nur bekannte Schlüssel, nur für die eigene Person', async () => {
    expect((await h.a.get('/api/me')).body.hidden).toEqual([]);
    const r = await h.a.put('/api/me/hidden', { hidden: ['meals', 'chat.draw', 'chat.draw', 'office.finance'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.hidden).toEqual(['meals', 'chat.draw', 'office.finance']);
    expect((await h.a.get('/api/me')).body.hidden).toEqual(['meals', 'chat.draw', 'office.finance']);
    expect((await h.b.get('/api/me')).body.hidden).toEqual([]);
    expect((await h.a.put('/api/me/hidden', { hidden: ['settings'] })).status).toBe(400);
    expect((await h.a.put('/api/me/hidden', { hidden: ['gibtsnicht'] })).status).toBe(400);
    expect((await h.wall.put('/api/me/hidden', { hidden: ['meals'] })).status).toBe(403);
    // Funktion bleibt: ausgeblendetes Essen ist weiter erreichbar
    expect((await h.a.get(`/api/meals?from=${today()}&to=${today()}`)).status).toBe(200);
    expect((await h.a.put('/api/me/hidden', { hidden: [] })).body.hidden).toEqual([]);
    expect((await h.a.get('/api/me')).body.hidden).toEqual([]);
  });
});

describe('Runde 8: Abhaken mit Foto/Notiz', () => {
  it('verlangter Nachweis, freiwillig nachreichen, Verlauf, Serie übernimmt Pflicht', async () => {
    const t = await h.a.post('/api/tasks', { title: 'Filter wechseln', needPhoto: true, needNote: true, repeat: { rule: { freq: 'week', interval: 1, start: today() }, basis: 'schedule' } });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect(t.body).toMatchObject({ needPhoto: true, needNote: true, doneNote: null, donePhoto: null });
    const no = await h.b.post(`/api/tasks/${t.body.id}/complete`, {});
    expect(no.status).toBe(400);
    expect(no.body.error).toBe('proof_required');
    expect((await h.b.post(`/api/tasks/${t.body.id}/complete`, { note: 'Erledigt, alter Filter im Müll' })).body.error).toBe('proof_required');
    const f = await upload(h.b, '/api/files', {}, { name: 'filter.png', type: 'image/png', data: Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex') });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    const ok = await h.b.post(`/api/tasks/${t.body.id}/complete`, { note: 'Erledigt, alter Filter im Müll', photo: f.body.id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.task).toMatchObject({ status: 'done', doneNote: 'Erledigt, alter Filter im Müll', donePhoto: f.body.id });
    expect(ok.body.next).toMatchObject({ needPhoto: true, needNote: true, status: 'open' });
    const hist = (await h.a.get(`/api/activity/task/${t.body.id}`)).body as Array<{ action: string; summary: string; proof: { note: string; photo: string } | null }>;
    const c = hist.find((e) => e.action === 'complete')!;
    expect(c.summary).toContain('„Erledigt, alter Filter im Müll“');
    expect(c.proof).toEqual({ note: 'Erledigt, alter Filter im Müll', photo: f.body.id });
    // Wieder öffnen leert den Nachweis an der Aufgabe, der Verlauf bleibt
    const re = await h.b.post(`/api/tasks/${t.body.id}/reopen`, {});
    expect(re.body.task).toMatchObject({ status: 'open', doneNote: null, donePhoto: null });
    expect(((await h.a.get(`/api/activity/task/${t.body.id}`)).body as Array<{ action: string }>).some((e) => e.action === 'complete')).toBe(true);
  });

  it('ohne Pflicht: sofort abhaken, Notiz/Foto freiwillig nachreichen', async () => {
    const t = await h.a.post('/api/tasks', { title: 'Blumen gießen' });
    const done = await h.a.post(`/api/tasks/${t.body.id}/complete`, {});
    expect(done.body.task.status).toBe('done');
    const add = await h.a.post(`/api/tasks/${t.body.id}/complete`, { note: 'Auch die auf dem Balkon' });
    expect(add.body.task.doneNote).toBe('Auch die auf dem Balkon');
    const hist = (await h.a.get(`/api/activity/task/${t.body.id}`)).body as Array<{ action: string; summary: string }>;
    expect(hist.find((e) => e.action === 'proof')?.summary).toContain('Auch die auf dem Balkon');
    expect((await h.a.post(`/api/tasks/${t.body.id}/complete`, { photo: 'gibtesnicht-123' })).status).toBe(400);
  });

  it('Verlauf privater Aufgaben nur für die Besitzerin', async () => {
    const p = await h.a.post('/api/tasks', { title: 'Geschenk kaufen', visibility: 'private' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect((await h.a.get(`/api/activity/task/${p.body.id}`)).status).toBe(200);
    expect((await h.b.get(`/api/activity/task/${p.body.id}`)).status).toBe(404);
  });
});
