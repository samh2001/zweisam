import { describe, it, expect, beforeAll } from 'vitest';
import { household, type Household } from './helpers';

let h: Household;
type P = { userId: string; sharing: boolean; position: { lat: number; lon: number; battery: number | null } | null };
const people = async (c: Household['a']) => (await c.get('/api/location')).body.people as P[];

beforeAll(async () => {
  h = await household();
});

describe('Standort', () => {
  it('Senden nur mit „teilen“; die andere Person sieht ihn erst dann', async () => {
    expect((await h.a.post('/api/location', { lat: 52.52, lon: 13.405 })).status).toBe(403);
    expect((await h.a.put('/api/location/sharing', { on: true })).status).toBe(200);
    expect((await h.a.post('/api/location', { lat: 52.52, lon: 13.405, accuracy: 12, battery: 0.8, charging: false })).status).toBe(200);
    const seenByB = (await people(h.b)).find((p) => p.userId === h.aId)!;
    expect(seenByB.sharing).toBe(true);
    expect(seenByB.position?.lat).toBe(52.52);
    expect(seenByB.position?.battery).toBe(0.8);
    // B teilt nicht → A sieht keine Position von B
    const bForA = (await people(h.a)).find((p) => p.userId === h.bId)!;
    expect(bForA.sharing).toBe(false);
    expect(bForA.position).toBeNull();
  });

  it('Ausschalten löscht die Position sofort', async () => {
    await h.a.put('/api/location/sharing', { on: false });
    expect((await people(h.b)).find((p) => p.userId === h.aId)!.position).toBeNull();
    expect((await people(h.a)).find((p) => p.userId === h.aId)!.position).toBeNull();
  });

  it('„Wo bist du?“ schickt der anderen Person eine Nachricht', async () => {
    const r = await h.b.post('/api/location/ask', {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const notes = (await h.a.get('/api/notifications?all=1')).body.items as Array<{ type: string; title: string; link: string }>;
    const n = notes.find((x) => x.type === 'location');
    expect(n?.title).toMatch(/möchte wissen, wo du bist/);
    expect(n?.link).toBe('/standort?senden=1');
    expect((await h.b.get('/api/notifications?all=1')).body.items.some((x: { type: string }) => x.type === 'location')).toBe(false);
  });

  it('Wandtablet hat keinen Zugriff; ungültige Werte abgelehnt', async () => {
    expect((await h.wall.get('/api/location')).status).toBe(403);
    await h.b.put('/api/location/sharing', { on: true });
    expect((await h.b.post('/api/location', { lat: 123, lon: 13 })).status).toBe(400);
    expect((await h.b.get('/api/tiles/3/9/1.png')).status).toBe(404);
  });
});
