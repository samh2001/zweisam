/** Anruf klingelt über Push weiter, bis abgelehnt/angenommen ist. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const sent: Array<{ body: Record<string, unknown>; opts: { TTL: number; topic?: string } }> = [];
vi.mock('web-push', () => ({
  generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
  setVapidDetails: () => undefined,
  sendNotification: async (_s: unknown, body: string, opts: { TTL: number; topic?: string }) => {
    sent.push({ body: JSON.parse(body), opts });
  },
}));
import { household, type Household } from './helpers';
import { RING_AGAIN_MS } from '../src/routes/calls';

let h: Household;
beforeAll(async () => {
  h = await household();
});
afterAll(async () => {
  vi.useRealTimers();
  await h.app.close();
});

describe('Klingeln', () => {
  it('wiederholt den Anruf-Push und hört nach dem Ablehnen auf', async () => {
    expect((await h.b.post('/api/push/subscribe', { endpoint: 'https://push.example/b', keys: { p256dh: 'x'.repeat(20), auth: 'y'.repeat(20) } })).status).toBe(200);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const c = (await h.a.post('/api/calls', { video: false })).body;
    expect(sent.length).toBe(1);
    expect(sent[0].body).toMatchObject({ call: c.id, strong: true, body: 'Anruf' });
    // Push-Dienste erlauben höchstens 32 Zeichen
    expect(sent[0].opts.topic).toMatch(/^[\w-]{1,32}$/);
    vi.advanceTimersByTime(RING_AGAIN_MS * 2 + 10);
    expect(sent.length).toBe(3);
    await h.b.post(`/api/calls/${c.id}/end`);
    vi.advanceTimersByTime(RING_AGAIN_MS * 4);
    expect(sent.filter((x) => x.body.call).length).toBe(3);
  });
});
