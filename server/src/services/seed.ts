/** Startdaten bei der Einrichtung: Formularvorlagen, Finanzkategorien, Haushaltskalender. */
import { db, nowIso } from '../db/db';
import { uuid } from '../lib/crypto';
import { BUILTIN_FORMS, BUILTIN_ORDER } from '@shared/forms';

export const FIN_CATEGORIES: Array<{ name: string; color: string; icon: string; kind: 'expense' | 'income' }> = [
  { name: 'Lebensmittel', color: '#2f9e6b', icon: 'shopping-basket', kind: 'expense' },
  { name: 'Wohnen & Miete', color: '#3d74c5', icon: 'home', kind: 'expense' },
  { name: 'Energie & Internet', color: '#d08a1c', icon: 'zap', kind: 'expense' },
  { name: 'Haushalt & Drogerie', color: '#2f9e8f', icon: 'spray-can', kind: 'expense' },
  { name: 'Restaurant & Lieferdienst', color: '#e8684a', icon: 'utensils', kind: 'expense' },
  { name: 'Freizeit & Ausflüge', color: '#7b61c9', icon: 'ticket', kind: 'expense' },
  { name: 'Mobilität', color: '#5b6472', icon: 'car', kind: 'expense' },
  { name: 'Versicherungen', color: '#486fa8', icon: 'shield', kind: 'expense' },
  { name: 'Abos & Medien', color: '#b03a6a', icon: 'tv', kind: 'expense' },
  { name: 'Geschenke', color: '#d9468a', icon: 'gift', kind: 'expense' },
  { name: 'Gesundheit', color: '#3f8f5a', icon: 'heart-pulse', kind: 'expense' },
  { name: 'Urlaub', color: '#2f63c9', icon: 'plane', kind: 'expense' },
  { name: 'Sonstiges', color: '#8a8f98', icon: 'circle-ellipsis', kind: 'expense' },
  { name: 'Einnahmen', color: '#2f9e6b', icon: 'piggy-bank', kind: 'income' },
];

export function seedHousehold() {
  const now = nowIso();
  const d = db();
  BUILTIN_ORDER.forEach((key, i) => {
    if (d.prepare('SELECT 1 FROM form_types WHERE key = ?').get(key)) return;
    const id = uuid();
    const def = JSON.stringify(BUILTIN_FORMS[key]);
    d.prepare('INSERT INTO form_types (id, key, version, active, def, sort, created_at, updated_at) VALUES (?, ?, 1, 1, ?, ?, ?, ?)').run(
      id,
      key,
      def,
      i,
      now,
      now,
    );
    d.prepare('INSERT INTO form_type_versions (type_id, version, def, created_at) VALUES (?, 1, ?, ?)').run(id, def, now);
  });
  if (!d.prepare('SELECT 1 FROM fin_categories LIMIT 1').get()) {
    FIN_CATEGORIES.forEach((c, i) =>
      d
        .prepare('INSERT INTO fin_categories (id, name, color, icon, kind, sort) VALUES (?, ?, ?, ?, ?, ?)')
        .run(uuid(), c.name, c.color, c.icon, c.kind, i),
    );
  }
  if (!d.prepare("SELECT 1 FROM calendars WHERE id = 'local'").get()) {
    d.prepare(
      `INSERT INTO calendars (id, source, owner_id, google_id, name, color, access_role, selected, partner_visibility, is_default)
       VALUES ('local', 'local', NULL, NULL, 'Haushalt', '#2f7d68', 'owner', 1, 'full', 1)`,
    ).run();
  }
}
