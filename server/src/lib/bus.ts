/**
 * Live-Synchronisierung per Server-Sent Events: Der Server meldet nur, welche Bereiche sich geändert haben;
 * die Geräte laden diese Bereiche neu. So gibt es keine Teil-Zustände und keine Datenlecks über den Kanal.
 */
import type { FastifyReply } from 'fastify';

interface Client {
  id: number;
  reply: FastifyReply;
  sessionId: string;
  userId: string | null;
}

const clients = new Map<number, Client>();
let nextId = 1;
let seq = 0;
const MAX_PER_SESSION = 6;

export function addClient(reply: FastifyReply, sessionId: string, userId: string | null): () => void {
  // Hängende Verbindungen (Standby) verdrängen: pro Sitzung höchstens 6
  const mine = [...clients.values()].filter((c) => c.sessionId === sessionId);
  while (mine.length >= MAX_PER_SESSION) {
    const old = mine.shift()!;
    try {
      old.reply.raw.end();
    } catch {
      /* egal */
    }
    clients.delete(old.id);
  }
  const id = nextId++;
  clients.set(id, { id, reply, sessionId, userId });
  return () => clients.delete(id);
}

export function emit(topics: string[], extra: Record<string, unknown> = {}) {
  if (!topics.length) return;
  seq++;
  const data = `data: ${JSON.stringify({ t: topics, seq, ...extra })}\n\n`;
  for (const c of clients.values()) {
    try {
      c.reply.raw.write(data);
    } catch {
      clients.delete(c.id);
    }
  }
}

/** Ereignis nur an bestimmte Sitzungen einer Person (z. B. neue Benachrichtigung) – ohne Inhalt. */
export function emitTo(userId: string, topics: string[], extra: Record<string, unknown> = {}) {
  seq++;
  const data = `data: ${JSON.stringify({ t: topics, seq, ...extra })}\n\n`;
  for (const c of clients.values()) {
    if (c.userId && c.userId !== userId) continue;
    try {
      c.reply.raw.write(data);
    } catch {
      clients.delete(c.id);
    }
  }
}

/** Nur an die eigenen Geräte der Person (nie ans Wandtablet) – für Anrufe und Standort-Anfragen. Liefert, ob ein Gerät verbunden ist. */
export function emitPersonal(userId: string, extra: Record<string, unknown>): boolean {
  seq++;
  const data = `data: ${JSON.stringify({ t: [], seq, ...extra })}\n\n`;
  let n = 0;
  for (const c of clients.values()) {
    if (c.userId !== userId) continue;
    try {
      c.reply.raw.write(data);
      n++;
    } catch {
      clients.delete(c.id);
    }
  }
  return n > 0;
}

/** Sitzungen sofort trennen (Abmelden, Gerät entfernt). */
export function dropSession(sessionId: string) {
  for (const c of clients.values()) {
    if (c.sessionId !== sessionId) continue;
    try {
      c.reply.raw.end();
    } catch {
      /* egal */
    }
    clients.delete(c.id);
  }
}

export function heartbeat() {
  for (const c of clients.values()) {
    try {
      c.reply.raw.write(`event: ping\ndata: ${Date.now()}\n\n`);
    } catch {
      clients.delete(c.id);
    }
  }
}

export function clientCount() {
  return clients.size;
}

export function currentSeq() {
  return seq;
}
