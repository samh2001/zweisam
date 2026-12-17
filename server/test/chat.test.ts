import { describe, it, expect, beforeAll } from 'vitest';
import { household, upload, PNG_1PX, type Household } from './helpers';

let h: Household;
type N = { type: string; title: string; body: string };
const chatNotes = async (c: Household['a']) => ((await c.get('/api/notifications?all=1')).body.items as N[]).filter((n) => n.type === 'chat');

// Kleinstes „MP4“: ftyp-Kopf genügt für die Typprüfung
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(200, 1)]);

beforeAll(async () => {
  h = await household();
  for (const c of [h.a, h.b]) {
    const p = (await c.get('/api/notify/prefs')).body;
    p.quiet.enabled = false;
    p.types.chat.channels.app = true; // in Tests über die Liste prüfbar
    expect((await c.put('/api/notify/prefs', p)).status).toBe(200);
  }
});

describe('Chat', () => {
  it('Text senden (idempotent), ungelesen zählen, lesen', async () => {
    const id = 'chat-msg-0001';
    const r = await h.a.post('/api/chat', { id, kind: 'text', text: 'Hallo Ben 👋' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await h.a.post('/api/chat', { id, kind: 'text', text: 'Hallo Ben 👋' });
    const list = await h.b.get('/api/chat');
    expect(list.body.messages).toHaveLength(1);
    expect(list.body.messages[0].from).toBe(h.aId);
    expect((await h.b.get('/api/chat/unread')).body.unread).toBe(1);
    expect((await h.a.get('/api/chat/unread')).body.unread).toBe(0);
    expect(await chatNotes(h.b)).toHaveLength(1);
    expect(await chatNotes(h.a)).toHaveLength(0);
    await h.b.post('/api/chat/read', { active: false });
    expect((await h.b.get('/api/chat/unread')).body.unread).toBe(0);
  });

  it('Kein Push, solange der Chat bei der anderen Person offen ist', async () => {
    await h.b.post('/api/chat/read', { active: true });
    await h.a.post('/api/chat', { id: 'chat-msg-0002', kind: 'text', text: 'Bist du da?' });
    expect(await chatNotes(h.b)).toHaveLength(1);
    await h.b.post('/api/chat/read', { active: false });
    await h.a.post('/api/chat', { id: 'chat-msg-0003', kind: 'text', text: 'Jetzt weg?' });
    expect(await chatNotes(h.b)).toHaveLength(2);
  });

  it('Bild, Zeichnung und Video; Video lässt sich in Teilen laden', async () => {
    const img = await upload(h.b, '/api/chat/upload', {}, { name: 'z.png', type: 'image/png', data: PNG_1PX });
    expect(img.status, JSON.stringify(img.body)).toBe(200);
    expect((await h.b.post('/api/chat', { id: 'chat-draw-01', kind: 'drawing', fileId: img.body.id })).status).toBe(200);
    // Bild als Video ausgeben → abgelehnt
    expect((await h.b.post('/api/chat', { id: 'chat-bad-01', kind: 'video', fileId: img.body.id })).status).toBe(400);
    const vid = await upload(h.b, '/api/chat/upload', {}, { name: 'clip.mp4', type: 'video/mp4', data: MP4 });
    expect(vid.status, JSON.stringify(vid.body)).toBe(200);
    expect(vid.body.mime).toBe('video/mp4');
    expect((await h.b.post('/api/chat', { id: 'chat-vid-01', kind: 'video', fileId: vid.body.id, text: 'Schau mal' })).status).toBe(200);
    const part = await h.a.get(`/api/files/${vid.body.id}`, { range: 'bytes=0-15' });
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 0-15/${MP4.length}`);
    // größeres Video (über dem normalen Upload-Limit von 2 MB für Anfragen)
    const big = Buffer.concat([MP4.subarray(0, 12), Buffer.alloc(6 * 1024 * 1024, 7)]);
    const bv = await upload(h.b, '/api/chat/upload', {}, { name: 'lang.mov', type: 'video/mp4', data: big });
    expect(bv.status, JSON.stringify(bv.body)).toBe(200);
    expect(bv.body.size).toBe(big.length);
        // anderes Format → abgelehnt
    const txt = await upload(h.b, '/api/chat/upload', {}, { name: 'x.txt', type: 'text/plain', data: Buffer.from('nur ein Text, kein Bild!') });
    expect(txt.status).toBe(400);
  });

  it('Reaktion, Bearbeiten und Löschen nur eigener Nachrichten', async () => {
    expect((await h.b.post('/api/chat/chat-msg-0001/react', { emoji: '❤️' })).body.reactions[h.bId]).toBe('❤️');
    expect((await h.b.patch('/api/chat/chat-msg-0001', { text: 'fremd' })).status).toBe(403);
    expect((await h.a.patch('/api/chat/chat-msg-0001', { text: 'Hallo Ben!' })).body.editedAt).toBeTruthy();
    expect((await h.b.del('/api/chat/chat-msg-0001')).status).toBe(403);
    expect((await h.a.del('/api/chat/chat-msg-0001')).status).toBe(200);
    const m = (await h.b.get('/api/chat')).body.messages.find((x: { id: string }) => x.id === 'chat-msg-0001');
    expect(m.deletedAt).toBeTruthy();
    expect(m.text).toBe(null);
  });

  it('Wandtablet sieht den Chat nicht', async () => {
    expect((await h.wall.get('/api/chat')).status).toBe(403);
    expect((await h.wall.post('/api/chat', { id: 'chat-wall-01', kind: 'text', text: 'hi' })).status).toBe(403);
  });
});
