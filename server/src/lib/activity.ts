import type { FastifyRequest } from 'fastify';
import { db, json, nowIso } from '../db/db';
import { uuid } from './crypto';
import type { ActivityEntry } from '@shared/types';

/** Nachvollziehbare Historie (Aufgaben, Vorgänge, Buchungen …). */
export function logActivity(
  req: FastifyRequest | null,
  entityType: string,
  entityId: string,
  action: string,
  summary: string,
  data?: unknown,
  userOverride?: string | null,
) {
  const a = req?.auth;
  db()
    .prepare(
      `INSERT INTO activity (id, at, user_id, device_id, entity_type, entity_id, action, summary, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      uuid(),
      nowIso(),
      userOverride !== undefined ? userOverride : (a?.acting ?? null),
      a?.deviceId ?? null,
      entityType,
      entityId,
      action,
      summary.slice(0, 500),
      data === undefined ? null : JSON.stringify(data),
    );
}

export function activityFor(entityType: string, entityId: string, limit = 100): ActivityEntry[] {
  const rows = db()
    .prepare(
      `SELECT id, at, user_id, entity_type, entity_id, action, summary, data FROM activity
       WHERE entity_type = ? AND entity_id = ? ORDER BY at DESC LIMIT ?`,
    )
    .all(entityType, entityId, limit) as Array<Record<string, string>>;
  return rows.map((r) => {
    // Nur der Nachweis (Foto/Notiz) geht nach außen, sonstige Protokolldaten nicht
    const d = r.data ? json<{ proof?: { note?: unknown; photo?: unknown; file?: unknown } }>(r.data, {}) : {};
    const p = d.proof;
    return {
      id: r.id,
      at: r.at,
      userId: r.user_id,
      entityType: r.entity_type,
      entityId: r.entity_id,
      action: r.action,
      summary: r.summary,
      proof: p
        ? { note: typeof p.note === 'string' ? p.note : null, photo: typeof p.photo === 'string' ? p.photo : null, ...(typeof p.file === 'string' ? { file: p.file } : {}) }
        : null,
    };
  });
}
