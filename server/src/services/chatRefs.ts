/**
 * Verweise im Chat auf Einträge der App (Aufgabe, Termin, Rezept, Einkauf, Notiz, Antrag).
 * Werden beim Lesen für die betrachtende Person aufgelöst (Privates bleibt privat, Gelöschtes wird als solches gezeigt).
 */
import { db } from '../db/db';
import { memberName } from '../lib/auth';
import { householdTz } from '../lib/settings';
import { defOf } from '../routes/office';
import { fmtDate, zonedParts } from '@shared/dates';
import type { ChatRef, ChatRefType } from '@shared/types';

export const REF_TYPES: ChatRefType[] = ['task', 'event', 'dish', 'shopping', 'pin', 'case'];

const REF_LABEL: Record<ChatRefType, string> = {
  task: 'Aufgabe',
  event: 'Termin',
  dish: 'Rezept',
  shopping: 'Einkauf',
  pin: 'Notiz',
  case: 'Antrag',
};
export const refLabel = (t: ChatRefType) => REF_LABEL[t];

const when = (date: string | null, time: string | null) =>
  date ? `${fmtDate(date, { weekday: true, short: true })}${time ? `, ${time}` : ''}` : null;

function who(a: string | null): string | null {
  if (!a) return null;
  if (a === 'both') return 'für beide';
  const n = memberName(a);
  return n ? `für ${n}` : null;
}

function gone(type: ChatRefType, id: string, title: string): ChatRef {
  return { type, id, title, sub: null, state: 'gone', link: null, color: null, image: null };
}
function hidden(type: ChatRefType, id: string, title: string): ChatRef {
  return { type, id, title, sub: 'Privat', state: 'hidden', link: null, color: null, image: null };
}

/**
 * Löst einen Verweis auf. `snapshot` = Titel zur Zeit des Teilens (für Gelöschtes/Privates).
 * Gibt null zurück, wenn der Typ unbekannt ist.
 */
export function resolveRef(type: ChatRefType, id: string, viewer: string, snapshot = ''): ChatRef | null {
  const d = db();
  switch (type) {
    case 'task': {
      const r = d.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as
        | { title: string; status: string; due_date: string | null; due_time: string | null; assignee: string | null; visibility: string; owner_id: string | null; deleted_at: string | null; declined_by: string | null }
        | undefined;
      if (!r || r.deleted_at) return gone(type, id, snapshot || 'Aufgabe');
      if (r.visibility === 'private' && r.owner_id !== viewer) return hidden(type, id, snapshot || 'Private Aufgabe');
      const sub = [when(r.due_date, r.due_time), r.declined_by ? `abgelehnt von ${memberName(r.declined_by)}` : who(r.assignee)].filter(Boolean).join(' · ');
      return { type, id, title: r.title, sub: sub || null, state: r.status === 'done' ? 'done' : 'open', link: `/aufgaben?t=${id}`, color: null, image: null };
    }
    case 'event': {
      if (id.startsWith('l:')) {
        const [, lid, date] = id.split(':');
        const base = d.prepare('SELECT * FROM local_events WHERE id = ?').get(lid) as
          | { title: string; all_day: number; start_date: string; start_time: string | null; location: string | null; private: number; owner_id: string | null; deleted_at: string | null; color: string | null }
          | undefined;
        if (!base || base.deleted_at) return gone(type, id, snapshot || 'Termin');
        if (base.private && base.owner_id !== viewer) return hidden(type, id, 'Privater Termin');
        const day = date || base.start_date;
        const sub = [when(day, base.all_day ? null : base.start_time) ?? '', base.location ?? ''].filter(Boolean).join(' · ');
        return { type, id, title: base.title, sub: sub || null, state: 'open', link: `/kalender?e=${encodeURIComponent(id)}`, color: base.color, image: null };
      }
      const r = d.prepare('SELECT e.*, c.owner_id AS cal_owner, c.partner_visibility AS vis, c.color AS cal_color FROM cal_events e JOIN calendars c ON c.id = e.calendar_id WHERE e.key = ?').get(id) as
        | { title: string | null; all_day: number; start: string; location: string | null; cal_owner: string | null; vis: string; cal_color: string; visibility: string | null }
        | undefined;
      if (!r) return gone(type, id, snapshot || 'Termin');
      const foreign = r.cal_owner && r.cal_owner !== viewer;
      if (foreign && (r.vis === 'hidden' || r.visibility === 'private' || r.visibility === 'confidential')) return hidden(type, id, 'Privater Termin');
      const busy = foreign && r.vis === 'busy';
      const tz = householdTz();
      const p = r.all_day ? { date: r.start.slice(0, 10), time: null } : (() => {
        const z = zonedParts(r.start, tz);
        return { date: z.date, time: z.time };
      })();
      const sub = [when(p.date, p.time), busy ? null : r.location].filter(Boolean).join(' · ');
      return { type, id, title: busy ? 'Beschäftigt' : (r.title ?? 'Termin'), sub: sub || null, state: 'open', link: `/kalender?e=${encodeURIComponent(id)}`, color: r.cal_color, image: null };
    }
    case 'dish': {
      const r = d.prepare('SELECT name, photo_file, prep_minutes, servings, deleted_at FROM dishes WHERE id = ?').get(id) as
        | { name: string; photo_file: string | null; prep_minutes: number | null; servings: number; deleted_at: string | null }
        | undefined;
      if (!r || r.deleted_at) return gone(type, id, snapshot || 'Rezept');
      const sub = [r.prep_minutes ? `${r.prep_minutes} Min.` : null, `${r.servings} Portionen`].filter(Boolean).join(' · ');
      return { type, id, title: r.name, sub, state: 'open', link: `/essen?rezept=${id}`, color: null, image: r.photo_file };
    }
    case 'shopping': {
      const r = d.prepare('SELECT name, qty, unit, status, deleted_at FROM shopping_items WHERE id = ?').get(id) as
        | { name: string; qty: number | null; unit: string | null; status: string; deleted_at: string | null }
        | undefined;
      if (!r || r.deleted_at) return gone(type, id, snapshot || 'Einkauf');
      const qty = r.qty ? `${String(r.qty).replace('.', ',')}${r.unit ? ` ${r.unit}` : '×'}` : null;
      return { type, id, title: r.name, sub: qty, state: r.status === 'done' ? 'done' : 'open', link: '/einkauf', color: null, image: null };
    }
    case 'pin': {
      const r = d.prepare('SELECT text, color, photo_file, deleted_at FROM pins WHERE id = ?').get(id) as
        | { text: string; color: string; photo_file: string | null; deleted_at: string | null }
        | undefined;
      if (!r || r.deleted_at) return gone(type, id, snapshot || 'Notiz');
      const [first, ...rest] = r.text.split('\n');
      return { type, id, title: first.slice(0, 120) || 'Notiz', sub: rest.join(' ').trim().slice(0, 120) || null, state: 'open', link: '/pinnwand', color: r.color, image: r.photo_file };
    }
    case 'case': {
      const r = d.prepare('SELECT number, title, status, deadline, type_id, type_version FROM cases WHERE id = ?').get(id) as
        | { number: number; title: string; status: string; deadline: string | null; type_id: string; type_version: number }
        | undefined;
      if (!r) return gone(type, id, snapshot || 'Antrag');
      let st: { label: string; kind: string } | undefined;
      try {
        st = defOf(r.type_id, r.type_version).statuses.find((s) => s.key === r.status);
      } catch {
        /* Formular fehlt */
      }
      const sub = [`Nr. ${r.number}`, st?.label, r.deadline ? `Frist ${fmtDate(r.deadline.slice(0, 10), { short: true })}` : null].filter(Boolean).join(' · ');
      return { type, id, title: r.title, sub, state: st?.kind === 'closed' ? 'done' : 'open', link: `/buero/${id}`, color: null, image: null };
    }
    default:
      return null;
  }
}
