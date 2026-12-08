/** Haushaltsbüro: Formulartypen, Feldtypen, Status und eingebaute Vorlagen. */

export type FieldType = 'text' | 'textarea' | 'number' | 'date' | 'select' | 'checkbox' | 'person' | 'photo' | 'file';

export const FIELD_TYPES: Record<FieldType, string> = {
  text: 'Kurzer Text',
  textarea: 'Langer Text',
  number: 'Zahl',
  date: 'Datum',
  select: 'Auswahl',
  checkbox: 'Checkbox',
  person: 'Person',
  photo: 'Foto',
  file: 'Datei',
};

export interface FieldDef {
  id: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
  placeholder?: string;
}

export type StatusKind = 'open' | 'progress' | 'closed';

export interface StatusDef {
  key: string;
  label: string;
  kind: StatusKind;
  /** Text des Stempels (bei abgeschlossenen Status) */
  stamp?: string | null;
  color: string;
}

export interface ReminderRule {
  enabled: boolean;
  /** erste Erinnerung nach x Stunden */
  firstAfterHours: number;
  /** danach alle x Stunden */
  intervalHours: number;
  /** höchstens so viele Erinnerungen (Begrenzung) */
  maxCount: number;
}

export interface FormDef {
  name: string;
  icon: string;
  color: string;
  description?: string;
  fields: FieldDef[];
  statuses: StatusDef[];
  /** Standardzuständigkeit: Empfänger, Absender oder niemand */
  defaultAssignee: 'recipient' | 'creator' | 'none';
  /** Frist in Tagen ab Einreichung (leer = keine) */
  deadlineDays?: number | null;
  reminder: ReminderRule;
  /** Lobmeldung: Feld-ID der Checkbox „Stern vergeben“ */
  starField?: string | null;
  /** Feld-ID des Titels (Standard: erstes Textfeld) */
  titleField?: string | null;
}

export const STATUS_COLORS = {
  open: '#3d74c5',
  progress: '#d08a1c',
  ok: '#2f9e6b',
  no: '#c4473a',
  info: '#7b61c9',
};

const S = (key: string, label: string, kind: StatusKind, color: string, stamp?: string): StatusDef => ({
  key,
  label,
  kind,
  color,
  stamp: stamp ?? null,
});

const R = (enabled: boolean, firstAfterHours = 24, intervalHours = 48, maxCount = 5): ReminderRule => ({
  enabled,
  firstAfterHours,
  intervalHours,
  maxCount,
});

export const BUILTIN_FORMS: Record<string, FormDef> = {
  complaint: {
    name: 'Beschwerde',
    icon: 'megaphone',
    color: '#c4473a',
    description: 'Wenn etwas nervt – sachlich und mit Lösungsvorschlag',
    fields: [
      { id: 'topic', label: 'Thema', type: 'text', required: true, placeholder: 'z. B. Socken im Flur' },
      { id: 'description', label: 'Beschreibung', type: 'textarea', required: true },
      { id: 'solution', label: 'Gewünschte Lösung', type: 'textarea' },
      { id: 'priority', label: 'Priorität', type: 'select', options: ['niedrig', 'mittel', 'hoch', 'dringend'] },
    ],
    statuses: [
      S('submitted', 'Eingereicht', 'open', STATUS_COLORS.open),
      S('progress', 'In Bearbeitung', 'progress', STATUS_COLORS.progress),
      S('question', 'Rückfrage', 'progress', STATUS_COLORS.info),
      S('resolved', 'Gelöst', 'closed', STATUS_COLORS.ok, 'GELÖST'),
      S('rejected', 'Abgelehnt', 'closed', STATUS_COLORS.no, 'ABGELEHNT'),
    ],
    defaultAssignee: 'recipient',
    deadlineDays: 7,
    reminder: R(true, 48, 48, 4),
    titleField: 'topic',
  },
  praise: {
    name: 'Lobmeldung',
    icon: 'heart-handshake',
    color: '#d9468a',
    description: 'Danke sagen – offiziell und mit Stempel',
    fields: [
      { id: 'occasion', label: 'Anlass', type: 'text', required: true, placeholder: 'z. B. Bad geputzt' },
      { id: 'message', label: 'Nachricht', type: 'textarea' },
      { id: 'star', label: 'Stern im Gute Nudel Board vergeben', type: 'checkbox' },
    ],
    statuses: [
      S('submitted', 'Eingereicht', 'open', STATUS_COLORS.open),
      S('acknowledged', 'Zur Kenntnis genommen', 'closed', STATUS_COLORS.ok, 'DANKE!'),
    ],
    defaultAssignee: 'recipient',
    deadlineDays: null,
    reminder: R(false),
    starField: 'star',
    titleField: 'occasion',
  },
  repair: {
    name: 'Reparaturauftrag',
    icon: 'wrench',
    color: '#d08a1c',
    description: 'Etwas ist kaputt und muss repariert werden',
    fields: [
      { id: 'object', label: 'Gegenstand', type: 'text', required: true, placeholder: 'z. B. Wasserhahn Küche' },
      { id: 'defect', label: 'Defekt', type: 'textarea', required: true },
      { id: 'photo', label: 'Foto', type: 'photo' },
      { id: 'priority', label: 'Priorität', type: 'select', options: ['niedrig', 'mittel', 'hoch', 'dringend'] },
    ],
    statuses: [
      S('open', 'Offen', 'open', STATUS_COLORS.open),
      S('progress', 'In Arbeit', 'progress', STATUS_COLORS.progress),
      S('waiting', 'Wartet auf Ersatzteil', 'progress', STATUS_COLORS.info),
      S('done', 'Erledigt', 'closed', STATUS_COLORS.ok, 'REPARIERT'),
      S('rejected', 'Abgelehnt', 'closed', STATUS_COLORS.no, 'ABGELEHNT'),
    ],
    defaultAssignee: 'recipient',
    deadlineDays: 14,
    reminder: R(true, 24, 48, 6),
    titleField: 'object',
  },
  wish: {
    name: 'Wunschzettel',
    icon: 'gift',
    color: '#7b61c9',
    description: 'Wünsche sammeln – für Geburtstag, Weihnachten oder einfach so',
    fields: [
      { id: 'wish', label: 'Wunsch', type: 'text', required: true },
      { id: 'link', label: 'Link', type: 'text', placeholder: 'https://…' },
      { id: 'image', label: 'Bild', type: 'photo' },
      { id: 'price', label: 'Preis (€)', type: 'number' },
      { id: 'occasion', label: 'Anlass', type: 'text' },
    ],
    statuses: [
      S('wished', 'Gewünscht', 'open', STATUS_COLORS.open),
      S('noted', 'Vorgemerkt', 'progress', STATUS_COLORS.info),
      S('fulfilled', 'Erfüllt', 'closed', STATUS_COLORS.ok, 'ERFÜLLT'),
      S('declined', 'Abgelehnt', 'closed', STATUS_COLORS.no, 'ABGELEHNT'),
    ],
    defaultAssignee: 'recipient',
    deadlineDays: null,
    reminder: R(false),
    titleField: 'wish',
  },
  improvement: {
    name: 'Verbesserungsvorschlag',
    icon: 'lightbulb',
    color: '#2f9e8f',
    description: 'Ideen für einen besseren Haushalt',
    fields: [
      { id: 'idea', label: 'Idee', type: 'text', required: true },
      { id: 'description', label: 'Beschreibung', type: 'textarea' },
      { id: 'change', label: 'Gewünschte Änderung', type: 'textarea' },
    ],
    statuses: [
      S('submitted', 'Eingereicht', 'open', STATUS_COLORS.open),
      S('review', 'In Prüfung', 'progress', STATUS_COLORS.progress),
      S('question', 'Rückfrage', 'progress', STATUS_COLORS.info),
      S('approved', 'Genehmigt', 'closed', STATUS_COLORS.ok, 'GENEHMIGT'),
      S('implemented', 'Umgesetzt', 'closed', STATUS_COLORS.ok, 'UMGESETZT'),
      S('rejected', 'Abgelehnt', 'closed', STATUS_COLORS.no, 'ABGELEHNT'),
    ],
    defaultAssignee: 'recipient',
    deadlineDays: 14,
    reminder: R(true, 72, 72, 3),
    titleField: 'idea',
  },
  custom: {
    name: 'Individueller Antrag',
    icon: 'file-pen-line',
    color: '#3d74c5',
    description: 'Formloser Antrag mit Begründung',
    fields: [
      { id: 'subject', label: 'Betreff', type: 'text', required: true },
      { id: 'reason', label: 'Begründung', type: 'textarea' },
      { id: 'date', label: 'Gewünschtes Datum', type: 'date' },
    ],
    statuses: [
      S('requested', 'Beantragt', 'open', STATUS_COLORS.open),
      S('question', 'Rückfrage', 'progress', STATUS_COLORS.info),
      S('approved', 'Genehmigt', 'closed', STATUS_COLORS.ok, 'GENEHMIGT'),
      S('rejected', 'Abgelehnt', 'closed', STATUS_COLORS.no, 'ABGELEHNT'),
    ],
    defaultAssignee: 'recipient',
    deadlineDays: 7,
    reminder: R(true, 24, 24, 5),
    titleField: 'subject',
  },
};

export const BUILTIN_ORDER = ['complaint', 'praise', 'repair', 'wish', 'improvement', 'custom'];

export function validateFormDef(d: FormDef): string | null {
  if (!d.name?.trim()) return 'Name fehlt';
  if (!d.fields?.length) return 'Mindestens ein Feld anlegen';
  const ids = new Set<string>();
  for (const f of d.fields) {
    if (!f.label?.trim()) return 'Jedes Feld braucht eine Beschriftung';
    if (ids.has(f.id)) return 'Feld-IDs müssen eindeutig sein';
    ids.add(f.id);
    if (f.type === 'select' && !(f.options && f.options.filter((o) => o.trim()).length))
      return `Auswahlfeld „${f.label}“ braucht Optionen`;
  }
  if (!d.statuses?.length) return 'Mindestens ein Status';
  if (!d.statuses.some((s) => s.kind !== 'closed')) return 'Ein offener Status wird benötigt';
  if (!d.statuses.some((s) => s.kind === 'closed')) return 'Ein abschließender Status wird benötigt';
  const keys = new Set<string>();
  for (const s of d.statuses) {
    if (!s.label?.trim()) return 'Jeder Status braucht einen Namen';
    if (keys.has(s.key)) return 'Status-Schlüssel müssen eindeutig sein';
    keys.add(s.key);
  }
  if (d.reminder?.enabled && !(d.reminder.intervalHours >= 1)) return 'Erinnerungsintervall fehlt';
  return null;
}

/** Werte gegen eine Definition prüfen (Pflichtfelder, Typen). */
export function validateCaseData(d: FormDef, data: Record<string, unknown>): string | null {
  for (const f of d.fields) {
    const v = data[f.id];
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
    if (f.required && (empty || (f.type === 'checkbox' && v !== true))) return `„${f.label}“ fehlt`;
    if (empty) continue;
    if (f.type === 'number' && !Number.isFinite(Number(v))) return `„${f.label}“ muss eine Zahl sein`;
    if (f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return `„${f.label}“ ist kein Datum`;
    if (f.type === 'select' && f.options && !f.options.includes(String(v))) return `„${f.label}“: ungültige Auswahl`;
  }
  return null;
}

export function caseTitle(d: FormDef, data: Record<string, unknown>): string {
  const fid = d.titleField ?? d.fields.find((f) => f.type === 'text')?.id;
  const v = fid ? data[fid] : null;
  return (typeof v === 'string' && v.trim()) || d.name;
}
