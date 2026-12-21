import { describe, it, expect, beforeAll } from 'vitest';
import { household, type Household } from './helpers';
import { autoSplit } from '@shared/shopping';

let h: Household;
beforeAll(async () => {
  h = await household();
});

describe('Einkaufsmodus', () => {
  it('automatisch aufteilen: Laden-Reihenfolge bleibt, beide etwa gleich viel', () => {
    const s = autoSplit(
      [
        ['Obst & Gemüse', 4],
        ['Backwaren', 1],
        ['Kühlregal', 3],
        ['Getränke', 2],
      ],
      'a',
      'b',
    );
    expect(s).toEqual({ 'Obst & Gemüse': 'a', Backwaren: 'a', Kühlregal: 'b', Getränke: 'b' });
    expect(autoSplit([], 'a', 'b')).toEqual({});
  });

  it('aufteilen → beide sehen dieselbe Aufteilung, die andere Person bekommt einen Hinweis; beenden', async () => {
    expect((await h.a.get('/api/shopping/trip')).body.trip).toBeNull();
    const r = await h.a.post('/api/shopping/trip', { mode: 'split', split: { Getränke: h.bId, Backwaren: h.aId, Fremd: 'x'.repeat(10) } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.trip.split).toEqual({ Getränke: h.bId, Backwaren: h.aId });
    const seen = (await h.b.get('/api/shopping/trip')).body.trip;
    expect(seen.mode).toBe('split');
    const notes = (await h.b.get('/api/notifications')).body.items as Array<{ title: string; body: string }>;
    expect(notes.some((n) => n.title.includes('aufgeteilt') && n.body.includes('Getränke'))).toBe(true);
    // umverteilen
    const p = await h.b.patch('/api/shopping/trip', { split: { Getränke: h.aId } });
    expect(p.body.trip.split).toEqual({ Getränke: h.aId });
    // neuer Einkauf ersetzt den alten
    await h.b.post('/api/shopping/trip', { mode: 'together' });
    expect((await h.a.get('/api/shopping/trip')).body.trip.mode).toBe('together');
    expect((await h.a.post('/api/shopping/trip/end', {})).status).toBe(200);
    expect((await h.a.get('/api/shopping/trip')).body.trip).toBeNull();
    expect((await h.a.patch('/api/shopping/trip', { mode: 'split' })).status).toBe(404);
  });
});
