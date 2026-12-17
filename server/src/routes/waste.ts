import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { actor, auth, badRequest, idParam, notFound, parse, requireSensitive, zColor, zDate, zIcon, zId, zRule, zTime } from '../lib/http';
import { householdTz } from '../lib/settings';
import { safeFetchText } from '../lib/netguard';
import { logActivity } from '../lib/activity';
import { partnerDid } from '../services/activity';
import { anchorOf, isDone, loadWaste, pickupsBetween, responsibleFor } from '../services/waste';
import { parseIcs } from '../services/ics';
import { cancelPending } from '../services/notify';
import { addDays, todayIn } from '@shared/dates';
import { matchWasteType } from '@shared/waste';
import { validateRule } from '@shared/recurrence';
import type { WasteData } from '@shared/types';

const zResponsible = z.object({
  mode: z.enum(['none', 'fixed', 'rotate', 'both']),
  userId: zId.nullable().optional().default(null),
  order: z.array(zId).max(4).optional().default([]),
});
const zReminders = z.object({
  eve: z.boolean(),
  day: z.boolean(),
  custom: z.array(z.object({ daysBefore: z.number().int().min(0).max(14), time: zTime })).max(5).default([]),
});
const zType = z.object({
  name: z.string().trim().min(1).max(40),
  color: zColor,
  icon: zIcon,
  active: z.boolean().optional(),
  sort: z.number().int().optional(),
  responsible: zResponsible.optional(),
  autoTask: z.boolean().optional(),
  reminders: zReminders.optional(),
});

export async function wasteRoutes(app: FastifyInstance) {
  app.get('/api/waste', async (req) => {
    auth(req);
    const q = parse(z.object({ from: zDate.optional(), to: zDate.optional() }), req.query);
    const today = todayIn(householdTz());
    const from = q.from ?? today;
    const to = q.to ?? addDays(from, 70);
    if (to < from || to > addDays(from, 800)) throw badRequest('Zeitraum ungültig');
    const data = loadWaste();
    const anchors = new Map(data.types.map((t) => [t.id, anchorOf(t, data)]));
    const pickups = pickupsBetween(from, to, data).map((p) => {
      const type = data.types.find((t) => t.id === p.typeId)!;
      const task = db().prepare('SELECT id FROM tasks WHERE source = ? AND deleted_at IS NULL').get(`waste:${p.typeId}:${p.date}`) as
        | { id: string }
        | undefined;
      return { ...p, responsible: responsibleFor(type, p.date, anchors.get(type.id)!, data), done: isDone(p.typeId, p.date), taskId: task?.id ?? null };
    });
    const out: WasteData = { ...data, pickups };
    return out;
  });

  app.post('/api/waste/types', async (req) => {
    requireSensitive(req, 'settings');
    const b = parse(zType, req.body);
    const id = uuid();
    const now = nowIso();
    const sort = (db().prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM waste_types').get() as { n: number }).n;
    db()
      .prepare(
        `INSERT INTO waste_types (id, name, color, icon, active, sort, responsible, auto_task, reminders, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        b.name,
        b.color,
        b.icon,
        b.sort ?? sort,
        JSON.stringify(b.responsible ?? { mode: 'none', userId: null, order: [] }),
        b.autoTask ? 1 : 0,
        JSON.stringify(b.reminders ?? { eve: true, day: false, custom: [] }),
        now,
        now,
      );
    emit(['waste']);
    return { id };
  });

  app.patch('/api/waste/types/:id', async (req) => {
    requireSensitive(req, 'settings');
    const { id } = parse(idParam, req.params);
    const b = parse(zType.partial(), req.body);
    const cur = db().prepare('SELECT * FROM waste_types WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!cur) throw notFound();
    db()
      .prepare(
        `UPDATE waste_types SET name = ?, color = ?, icon = ?, active = ?, sort = ?, responsible = ?, auto_task = ?, reminders = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        b.name ?? cur.name,
        b.color ?? cur.color,
        b.icon ?? cur.icon,
        b.active === undefined ? cur.active : b.active ? 1 : 0,
        b.sort ?? cur.sort,
        b.responsible ? JSON.stringify(b.responsible) : cur.responsible,
        b.autoTask === undefined ? cur.auto_task : b.autoTask ? 1 : 0,
        b.reminders ? JSON.stringify(b.reminders) : cur.reminders,
        nowIso(),
        id,
      );
    emit(['waste']);
    return { ok: true };
  });

  app.delete('/api/waste/types/:id', async (req) => {
    requireSensitive(req, 'settings');
    const { id } = parse(idParam, req.params);
    tx(() => {
      db().prepare('DELETE FROM waste_schedules WHERE type_id = ?').run(id);
      db().prepare('DELETE FROM waste_exceptions WHERE type_id = ?').run(id);
      db().prepare('DELETE FROM waste_types WHERE id = ?').run(id);
    })();
    emit(['waste']);
    return { ok: true };
  });

  const zSchedule = z.object({ typeId: zId, rule: zRule.nullable().default(null), dates: z.array(zDate).max(500).default([]) });

  app.post('/api/waste/schedules', async (req) => {
    requireSensitive(req, 'settings');
    const b = parse(zSchedule, req.body);
    if (!db().prepare('SELECT 1 FROM waste_types WHERE id = ?').get(b.typeId)) throw notFound('Müllart nicht gefunden');
    if (b.rule) {
      const e = validateRule(b.rule);
      if (e) throw badRequest(e);
    }
    if (!b.rule && !b.dates.length) throw badRequest('Regel oder Termine angeben');
    const id = uuid();
    db()
      .prepare('INSERT INTO waste_schedules (id, type_id, rule, dates, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, b.typeId, b.rule ? JSON.stringify(b.rule) : null, JSON.stringify([...new Set(b.dates)].sort()), nowIso());
    emit(['waste']);
    return { id };
  });

  app.put('/api/waste/schedules/:id', async (req) => {
    requireSensitive(req, 'settings');
    const { id } = parse(idParam, req.params);
    const b = parse(zSchedule, req.body);
    if (b.rule) {
      const e = validateRule(b.rule);
      if (e) throw badRequest(e);
    }
    const r = db()
      .prepare('UPDATE waste_schedules SET type_id = ?, rule = ?, dates = ? WHERE id = ?')
      .run(b.typeId, b.rule ? JSON.stringify(b.rule) : null, JSON.stringify([...new Set(b.dates)].sort()), id);
    if (!r.changes) throw notFound();
    emit(['waste']);
    return { ok: true };
  });

  app.delete('/api/waste/schedules/:id', async (req) => {
    requireSensitive(req, 'settings');
    const { id } = parse(idParam, req.params);
    db().prepare('DELETE FROM waste_schedules WHERE id = ?').run(id);
    emit(['waste']);
    return { ok: true };
  });

  app.post('/api/waste/exceptions', async (req) => {
    auth(req);
    const b = parse(
      z.object({
        typeId: zId.nullable(),
        date: zDate,
        kind: z.enum(['skip', 'move', 'extra']),
        to: zDate.nullable().optional(),
        note: z.string().trim().max(120).nullable().optional(),
      }),
      req.body,
    );
    if (b.kind === 'move' && !b.to) throw badRequest('Neues Datum fehlt');
    if (b.kind === 'extra' && !b.typeId) throw badRequest('Müllart für Sonderabholung wählen');
    const id = uuid();
    tx(() => {
      // pro Müllart+Tag nur eine Ausnahme (außer Sonderabholung)
      if (b.kind !== 'extra')
        db().prepare("DELETE FROM waste_exceptions WHERE date = ? AND kind <> 'extra' AND COALESCE(type_id, '') = COALESCE(?, '')").run(b.date, b.typeId);
      db()
        .prepare('INSERT INTO waste_exceptions (id, type_id, date, kind, to_date, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, b.typeId, b.date, b.kind, b.kind === 'move' ? b.to : null, b.note ?? null, nowIso());
      logActivity(req, 'waste', b.typeId ?? 'all', 'exception', `Ausnahme ${b.kind} am ${b.date}`);
    })();
    emit(['waste']);
    return { id };
  });

  app.delete('/api/waste/exceptions/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    db().prepare('DELETE FROM waste_exceptions WHERE id = ?').run(id);
    emit(['waste']);
    return { ok: true };
  });

  /** Abholung als „rausgestellt“ markieren (erledigt auch die zugehörige Aufgabe). */
  app.post('/api/waste/done', async (req) => {
    auth(req);
    const b = parse(z.object({ typeId: zId, date: zDate, done: z.boolean() }), req.body);
    const who = actor(req);
    const source = `waste:${b.typeId}:${b.date}`;
    tx(() => {
      if (b.done) {
        db().prepare('INSERT OR IGNORE INTO waste_done (type_id, date, user_id, at) VALUES (?, ?, ?, ?)').run(b.typeId, b.date, who, nowIso());
        db()
          .prepare("UPDATE tasks SET status = 'done', done_at = ?, done_by = ?, version = version + 1, updated_at = ? WHERE source = ? AND status = 'open'")
          .run(nowIso(), who, nowIso(), source);
      } else {
        db().prepare('DELETE FROM waste_done WHERE type_id = ? AND date = ?').run(b.typeId, b.date);
        db()
          .prepare("UPDATE tasks SET status = 'open', done_at = NULL, done_by = NULL, version = version + 1, updated_at = ? WHERE source = ? AND status = 'done'")
          .run(nowIso(), source);
      }
    })();
    if (b.done) {
      cancelPending(`waste:${b.typeId}:${b.date}:`);
      const t = db().prepare('SELECT name FROM waste_types WHERE id = ?').get(b.typeId) as { name: string } | undefined;
      if (t) partnerDid(who, 'waste', t.name);
    }
    emit(['waste', 'tasks']);
    return { ok: true };
  });

  // ------------------------------------------------------------ Kalenderimport (ICS)
  app.post('/api/waste/import/preview', async (req) => {
    requireSensitive(req, 'settings');
    let text = '';
    if (req.isMultipart()) {
      const f = await req.file();
      if (!f) throw badRequest('Keine Datei');
      text = (await f.toBuffer()).toString('utf8');
    } else {
      const b = parse(z.object({ url: z.string().url().optional(), text: z.string().max(2_000_000).optional() }), req.body);
      text = b.text ?? (b.url ? await safeFetchText(b.url) : '');
    }
    if (!text.includes('BEGIN:VCALENDAR')) throw badRequest('Keine gültige Kalenderdatei (.ics)');
    const today = todayIn(householdTz());
    const entries = parseIcs(text, addDays(today, -7), 550);
    const { types } = loadWaste();
    const summaries = [...new Set(entries.map((e) => e.summary))];
    return {
      count: entries.length,
      groups: summaries.map((s) => ({
        summary: s,
        count: entries.filter((e) => e.summary === s).length,
        first: entries.find((e) => e.summary === s)?.date,
        typeId: matchWasteType(s, types),
      })),
      entries,
    };
  });

  app.post('/api/waste/import/apply', async (req) => {
    requireSensitive(req, 'settings');
    const b = parse(
      z.object({
        entries: z.array(z.object({ date: zDate, summary: z.string().max(200) })).max(3000),
        mapping: z.record(z.string(), zId.nullable()),
        replaceFuture: z.boolean().default(false),
      }),
      req.body,
    );
    const byType = new Map<string, string[]>();
    for (const e of b.entries) {
      const t = b.mapping[e.summary];
      if (!t) continue;
      byType.set(t, [...(byType.get(t) ?? []), e.date]);
    }
    let added = 0;
    tx(() => {
      for (const [typeId, dates] of byType) {
        if (!db().prepare('SELECT 1 FROM waste_types WHERE id = ?').get(typeId)) continue;
        const existing = db().prepare('SELECT id, dates FROM waste_schedules WHERE type_id = ? AND rule IS NULL').get(typeId) as
          | { id: string; dates: string }
          | undefined;
        if (b.replaceFuture) db().prepare('DELETE FROM waste_schedules WHERE type_id = ? AND rule IS NOT NULL').run(typeId);
        const prev: string[] = existing ? JSON.parse(existing.dates) : [];
        const merged = [...new Set([...prev, ...dates])].sort();
        added += merged.length - prev.length;
        if (existing) db().prepare('UPDATE waste_schedules SET dates = ? WHERE id = ?').run(JSON.stringify(merged), existing.id);
        else db().prepare('INSERT INTO waste_schedules (id, type_id, rule, dates, created_at) VALUES (?, ?, NULL, ?, ?)').run(uuid(), typeId, JSON.stringify(merged), nowIso());
      }
      logActivity(req, 'waste', 'import', 'import', `Abfuhrkalender importiert (${added} Termine)`);
    })();
    emit(['waste']);
    return { added };
  });
}
