/**
 * KI-Anbindung über das offene Model Context Protocol (MCP), z. B. für Claude („Benutzerdefinierter Connector“)
 * oder ChatGPT (Entwicklermodus → Connector).
 *
 *  - Zugang je Person über einen eigenen Schlüssel (nur als Hash gespeichert, jederzeit widerrufbar):
 *      POST https://<server>/mcp/<schlüssel>   (Adresse zum Einfügen, ohne weitere Anmeldung)
 *      POST https://<server>/mcp               mit „Authorization: Bearer <schlüssel>“
 *  - Transport „Streamable HTTP“ ohne Sitzung: jede Anfrage ist eine JSON-RPC-Nachricht, Antwort als JSON.
 *  - Werkzeuge rufen intern dieselben API-Routen auf wie die App (app.inject) – also mit genau denselben
 *    Prüfungen, Sichtbarkeitsregeln (private Einträge), Benachrichtigungen und Live-Aktualisierung.
 *  - Nur-Lesen-Schlüssel dürfen nichts ändern. Einstellungen, Sicherungen, Konten und Schlüssel sind gesperrt.
 */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, json, nowIso, tx } from '../db/db';
import { config } from '../config';
import { members } from '../lib/auth';
import { randomToken, secretHash, uuid } from '../lib/crypto';
import { badRequest, notFound, parse, requireSensitive, requireUser, type AuthContext } from '../lib/http';
import { logActivity } from '../lib/activity';
import { householdTz } from '../lib/settings';
import { REF_TYPES } from '../services/chatRefs';
import { addDays, nowIn } from '@shared/dates';
import { parseIngredientLines } from '@shared/meals';

// ---------------------------------------------------------------- interne Anmeldung (nur für app.inject)

/** Zufälliger Schlüssel je Prozess: nur Anfragen, die der Server selbst stellt, kennen ihn. */
const INTERNAL = crypto.randomBytes(32).toString('hex');

/** Wird im onRequest-Hook aufgerufen: interne Anfrage eines KI-Werkzeugs → Rechte der Person des Schlüssels */
export function internalAuth(req: FastifyRequest): AuthContext | null {
  const h = req.headers['x-zw-internal'];
  const uid = req.headers['x-zw-user'];
  if (typeof h !== 'string' || typeof uid !== 'string' || h.length !== INTERNAL.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(h), Buffer.from(INTERNAL))) return null;
  return { sessionId: `mcp:${uid}`, kind: 'user', userId: uid, deviceId: null, acting: uid, wall: null, elevated: new Set() };
}

// ---------------------------------------------------------------- Schlüssel

interface TokenRow {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  access: 'read' | 'write';
  perms: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

const PREFIX = 'zwk_';
const zPerms = z.object({ chat: z.boolean(), finance: z.boolean(), media: z.boolean() }).partial();

/** Einzelrechte je Zugang – Chat, Finanzen und Bilder/Dokumente sind ab Werk gesperrt */
const PERM_KEYS = ['chat', 'finance', 'media'] as const;
type PermKey = (typeof PERM_KEYS)[number];
type Perms = Record<PermKey, boolean>;
function permsOf(r: Pick<TokenRow, 'perms'>): Perms {
  const raw = json<Partial<Perms>>(r.perms, {});
  return { chat: raw.chat === true, finance: raw.finance === true, media: raw.media === true };
}
/** Welcher Pfad welches Recht braucht */
function permFor(path: string): PermKey | null {
  const p = path.split('?')[0];
  if (p === '/api/chat' || p.startsWith('/api/chat/')) return 'chat';
  if (p === '/api/finance' || p.startsWith('/api/finance/')) return 'finance';
  if (p === '/api/documents' || p.startsWith('/api/documents/') || p.startsWith('/api/files')) return 'media';
  return null;
}
const PERM_NAME: Record<PermKey, string> = { chat: 'den Chat', finance: 'Finanzen', media: 'Bilder und Dokumente' };

function tokenDto(r: TokenRow) {
  return { id: r.id, name: r.name, access: r.access, perms: permsOf(r), createdAt: r.created_at, lastUsedAt: r.last_used_at };
}

function findToken(token: string): TokenRow | null {
  if (!token.startsWith(PREFIX) || token.length > 120) return null;
  const r = db().prepare('SELECT * FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL').get(secretHash(token)) as TokenRow | undefined;
  if (!r) return null;
  const u = db().prepare('SELECT disabled FROM users WHERE id = ?').get(r.user_id) as { disabled: number } | undefined;
  if (!u || u.disabled) return null;
  return r;
}

export function mcpUrl(token: string) {
  return `${config.publicUrl.replace(/\/+$/, '')}/mcp/${token}`;
}

// ---------------------------------------------------------------- Begrenzung (je Schlüssel)

const hits = new Map<string, number[]>();
function limited(id: string): boolean {
  const now = Date.now();
  const list = (hits.get(id) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(id, list);
  return list.length > 120;
}

// ---------------------------------------------------------------- Werkzeuge

interface Ctx {
  app: FastifyInstance;
  uid: string;
  write: boolean;
  perms: Perms;
}

type Json = Record<string, unknown>;

class ToolError extends Error {}
const IMAGE = Symbol('image');

/**
 * Pfad so, wie ihn der Server am Ende versteht („%2e%2e“ = „..“, „%66“ = „f“). Alle Sperren prüfen diesen Pfad –
 * sonst ließen sie sich mit umschriebenen Zeichen umgehen. Alles, was den Pfad verschiebt, wird abgelehnt.
 */
function realPath(url: string): string {
  const raw = url.split('?')[0];
  let p: string;
  try {
    p = decodeURIComponent(raw);
    if (new URL(url, 'http://intern').pathname !== new URL(raw, 'http://intern').pathname) throw new Error('Pfad');
  } catch {
    throw new ToolError('Ungültiger Pfad');
  }
  if (!raw.startsWith('/api/') || /[\\#\s]/.test(raw) || /(^|\/)\.{1,2}(\/|$)/.test(p) || /[\\\0]/.test(p) || raw.includes('//')) throw new ToolError('Ungültiger Pfad');
  return p;
}

/** Spicy ist für die KI tabu – auch der Hinweis, dass es etwas gibt */
const isSpicy = (v: unknown): boolean => {
  if (typeof v === 'string') return /^\/?spicy\b/.test(v);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Json;
  return o.kind === 'spicy' || (typeof o.link === 'string' && o.link.startsWith('/spicy'));
};
function withoutSpicy(v: unknown): unknown {
  if (Array.isArray(v)) return v.filter((x) => !isSpicy(x)).map(withoutSpicy);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k, x]) => k !== 'spicy' && !isSpicy(x))
      .map(([k, x]) => [k, withoutSpicy(x)]),
  );
}
function spicyMessage(path: string): boolean {
  const id = /^\/api\/chat\/([^/]+)/.exec(path)?.[1];
  return !!id && !!db().prepare("SELECT 1 FROM chat_messages WHERE id = ? AND kind = 'spicy'").get(id);
}

async function call(ctx: Ctx, method: string, url: string, body?: unknown): Promise<unknown> {
  const path = realPath(url);
  if (path.startsWith('/api/spicy') || isSpicy(body) || spicyMessage(path)) throw new ToolError('Nicht gefunden');
  const need = permFor(path);
  if (need && !ctx.perms[need]) throw new ToolError(`Kein Zugriff auf ${PERM_NAME[need]} – in der App unter Einstellungen → KI-Assistent freigeben`);
  const r = await ctx.app.inject({
    method: method as 'GET',
    url,
    headers: {
      'x-zw-internal': INTERNAL,
      'x-zw-user': ctx.uid,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    payload: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data: unknown = null;
  try {
    data = r.body ? JSON.parse(r.body) : null;
  } catch {
    data = r.body;
  }
  if (r.statusCode >= 400) {
    const msg = (data as { message?: string } | null)?.message ?? `Fehler ${r.statusCode}`;
    throw new ToolError(msg);
  }
  if (isSpicy(data)) throw new ToolError('Nicht gefunden');
  return withoutSpicy(data);
}

const people = () => members().map((m) => ({ id: m.id, name: m.name }));

/** „ich“, „partner“, „beide“, Name oder ID → Personen-ID bzw. 'both' */
function person(ctx: Ctx, v: unknown, allowBoth = true): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const s = String(v).trim().toLowerCase();
  const ms = members();
  if (['ich', 'mir', 'mich', 'me', 'self'].includes(s)) return ctx.uid;
  if (['partner', 'partnerin', 'andere', 'other'].includes(s)) return ms.find((m) => m.id !== ctx.uid)?.id ?? null;
  if (allowBoth && ['beide', 'both', 'wir', 'zusammen'].includes(s)) return 'both';
  const m = ms.find((x) => x.id === v || x.name.toLowerCase() === s || x.name.toLowerCase().split(' ')[0] === s);
  if (!m) throw new ToolError(`Unbekannte Person „${String(v)}“ – möglich: ich, partner${allowBoth ? ', beide' : ''} oder ${ms.map((x) => x.name).join(', ')}`);
  return m.id;
}

const today = () => nowIn(householdTz()).date;
const cents = (eur: unknown) => {
  const n = typeof eur === 'string' ? Number(eur.replace(/\./g, '').replace(',', '.')) : Number(eur);
  if (!Number.isFinite(n) || n <= 0) throw new ToolError('Betrag muss eine positive Zahl in Euro sein');
  return Math.round(n * 100);
};
const eur = (c: number) => `${(c / 100).toFixed(2).replace('.', ',')} €`;

interface TaskLite {
  id: string;
  title: string;
  status: string;
  dueDate: string | null;
  dueTime: string | null;
  assignee: string | null;
  category: string | null;
  priority: number;
  description?: string;
  doneAt?: string | null;
  declined?: { by: string; reason: string | null } | null;
  needPhoto?: boolean;
  needNote?: boolean;
  doneNote?: string | null;
}

function nameOf(id: string | null | undefined) {
  if (!id) return null;
  if (id === 'both') return 'beide';
  return members().find((m) => m.id === id)?.name ?? id;
}

const S = {
  str: (description: string) => ({ type: 'string', description }),
  date: (description: string) => ({ type: 'string', description: `${description} (JJJJ-MM-TT)`, pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
  time: (description: string) => ({ type: 'string', description: `${description} (HH:MM, 24 h)`, pattern: '^\\d{2}:\\d{2}$' }),
  bool: (description: string) => ({ type: 'boolean', description }),
  num: (description: string) => ({ type: 'number', description }),
  who: (description = 'Für wen: „ich“, „partner“, „beide“ oder ein Vorname') => ({ type: 'string', description }),
};

interface Tool {
  name: string;
  title: string;
  description: string;
  write?: boolean;
  /** braucht dieses Einzelrecht */
  perm?: PermKey;
  props: Record<string, unknown>;
  required?: string[];
  run: (ctx: Ctx, a: Json) => Promise<unknown>;
}

/** Erlaubte Bereiche für die allgemeine API-Anfrage */
const API_ALLOW = [
  '/api/tasks',
  '/api/tasks-history',
  '/api/calendar',
  '/api/shopping',
  '/api/products',
  '/api/meals',
  '/api/dishes',
  '/api/waste',
  '/api/stars',
  '/api/cases',
  '/api/forms',
  '/api/finance',
  '/api/pins',
  '/api/countdowns',
  '/api/documents',
  '/api/chat',
  '/api/notifications',
  '/api/weather',
  '/api/location',
  '/api/activity',
  '/api/me',
];
const API_DENY = [/^\/api\/me\/(?!$)/, /^\/api\/calendar\/calendars/, /^\/api\/chat\/upload/, /^\/api\/documents\/[^/]+\/file/, /\.zip(\?|$)/, /^\/api\/location\/sharing/];

const TOOLS: Tool[] = [
  {
    name: 'uebersicht',
    title: 'Überblick über den Haushalt',
    description:
      'Startpunkt: Datum, Personen, heutige und morgige Termine, offene und fällige Aufgaben, Einkaufsliste, nächste Müllabholung, Essen heute und ungelesene Chatnachrichten.',
    props: {},
    async run(ctx) {
      const t = today();
      const [tasks, events, shop, waste, meals, unread, dishes] = await Promise.all([
        call(ctx, 'GET', '/api/tasks?doneDays=0') as Promise<TaskLite[]>,
        call(ctx, 'GET', `/api/calendar/events?from=${t}&to=${addDays(t, 1)}`).catch(() => []) as Promise<Json[]>,
        call(ctx, 'GET', '/api/shopping').catch(() => []) as Promise<Json[]>,
        call(ctx, 'GET', `/api/waste?from=${t}&to=${addDays(t, 14)}`).catch(() => null) as Promise<{ types: Json[]; pickups: Json[] } | null>,
        call(ctx, 'GET', `/api/meals?from=${t}&to=${t}`).catch(() => []) as Promise<Json[]>,
        (ctx.perms.chat ? call(ctx, 'GET', '/api/chat/unread').catch(() => null) : Promise.resolve(null)) as Promise<{ unread?: number } | null>,
        call(ctx, 'GET', '/api/dishes').catch(() => []) as Promise<Json[]>,
      ]);
      const open = tasks.filter((x) => x.status === 'open');
      return {
        heute: t,
        jetzt: nowIn(householdTz()).time,
        zeitzone: householdTz(),
        ich: nameOf(ctx.uid),
        personen: people(),
        termine: events.map(evLite),
        aufgaben: {
          offen: open.length,
          faelligBisHeute: open.filter((x) => x.dueDate && x.dueDate <= t).map(taskLite),
        },
        einkaufsliste: shop.filter((i) => i.status === 'open').map((i) => [i.qty, i.unit, i.name].filter(Boolean).join(' ')),
        muell: (waste?.pickups ?? []).slice(0, 4).map((p) => ({ datum: p.date, art: (waste?.types ?? []).find((x) => x.id === p.typeId)?.name })),
        essenHeute: meals.map((m) => m.title || dishes.find((d) => d.id === m.dishId)?.name || 'Essen'),
        ...(ctx.perms.chat ? { ungeleseneChatnachrichten: unread?.unread ?? 0 } : {}),
      };
    },
  },

  // ------------------------------------------------ Aufgaben
  {
    name: 'aufgaben_liste',
    title: 'Aufgaben auflisten',
    description: 'Listet Aufgaben. Standard: offene. Mit erledigte=true auch die der letzten 30 Tage.',
    props: { erledigte: S.bool('Auch erledigte zeigen'), person: S.who('Nur Aufgaben für: „ich“, „partner“, „beide“ oder Vorname'), suche: S.str('Text im Titel') },
    async run(ctx, a) {
      const list = (await call(ctx, 'GET', `/api/tasks?doneDays=${a.erledigte ? 30 : 0}`)) as TaskLite[];
      const who = a.person ? person(ctx, a.person) : undefined;
      const q = typeof a.suche === 'string' ? a.suche.toLowerCase() : '';
      return list
        .filter((x) => (a.erledigte ? true : x.status === 'open'))
        .filter((x) => !who || x.assignee === who || x.assignee === 'both')
        .filter((x) => !q || x.title.toLowerCase().includes(q))
        .map(taskLite);
    },
  },
  {
    name: 'aufgabe_anlegen',
    title: 'Aufgabe anlegen',
    description: 'Legt eine Aufgabe an (die betroffene Person bekommt eine Benachrichtigung).',
    write: true,
    props: {
      titel: S.str('Was zu tun ist'),
      fuer: S.who(),
      faellig: S.date('Fällig am'),
      uhrzeit: S.time('Uhrzeit'),
      notiz: S.str('Beschreibung'),
      kategorie: S.str('Kategorie, z. B. Haushalt'),
      wichtig: S.bool('Hohe Priorität'),
      privat: S.bool('Nur für mich sichtbar'),
    },
    required: ['titel'],
    async run(ctx, a) {
      const t = await call(ctx, 'POST', '/api/tasks', {
        id: uuid(),
        title: a.titel,
        assignee: a.fuer === undefined ? ctx.uid : person(ctx, a.fuer),
        dueDate: a.faellig ?? null,
        dueTime: a.uhrzeit ?? null,
        description: a.notiz ?? undefined,
        category: a.kategorie ?? null,
        priority: a.wichtig ? 2 : 0,
        visibility: a.privat ? 'private' : 'shared',
      });
      return taskLite(t as TaskLite);
    },
  },
  {
    name: 'aufgabe_aendern',
    title: 'Aufgabe ändern, erledigen oder löschen',
    description: 'Ändert eine Aufgabe (ID aus aufgaben_liste): Felder ändern, als erledigt/offen markieren, ablehnen oder löschen.',
    write: true,
    props: {
      id: S.str('Aufgaben-ID'),
      erledigt: S.bool('true = erledigt, false = wieder offen'),
      erledigt_notiz: S.str('Kurze Notiz zur Erledigung (Pflicht, wenn die Aufgabe eine Notiz verlangt)'),
      titel: S.str('Neuer Titel'),
      fuer: S.who(),
      faellig: { type: ['string', 'null'], description: 'Neues Fälligkeitsdatum (JJJJ-MM-TT) oder null' },
      uhrzeit: { type: ['string', 'null'], description: 'Neue Uhrzeit (HH:MM) oder null' },
      notiz: S.str('Neue Beschreibung'),
      ablehnen: S.str('Aufgabe ablehnen mit diesem Grund (geht zurück an die andere Person)'),
      loeschen: S.bool('Aufgabe löschen'),
    },
    required: ['id'],
    async run(ctx, a) {
      const id = encodeURIComponent(String(a.id));
      if (a.loeschen) {
        await call(ctx, 'DELETE', `/api/tasks/${id}`);
        return { geloescht: true };
      }
      if (typeof a.ablehnen === 'string') return taskLite((await call(ctx, 'POST', `/api/tasks/${id}/decline`, { reason: a.ablehnen || null })) as TaskLite);
      const patch: Json = {};
      if (a.titel !== undefined) patch.title = a.titel;
      if (a.fuer !== undefined) patch.assignee = person(ctx, a.fuer);
      if (a.faellig !== undefined) patch.dueDate = a.faellig;
      if (a.uhrzeit !== undefined) patch.dueTime = a.uhrzeit;
      if (a.notiz !== undefined) patch.description = a.notiz;
      let t: unknown = null;
      if (Object.keys(patch).length) t = await call(ctx, 'PATCH', `/api/tasks/${id}`, patch);
      if (a.erledigt === true) t = await call(ctx, 'POST', `/api/tasks/${id}/complete`, typeof a.erledigt_notiz === 'string' && a.erledigt_notiz.trim() ? { note: a.erledigt_notiz } : {});
      if (a.erledigt === false) t = await call(ctx, 'POST', `/api/tasks/${id}/reopen`, {});
      if (!t) throw new ToolError('Nichts zu ändern angegeben');
      return taskLite(((t as { task?: TaskLite }).task ?? t) as TaskLite);
    },
  },

  // ------------------------------------------------ Kalender
  {
    name: 'termine_liste',
    title: 'Termine auflisten',
    description: 'Termine (App-Kalender und verbundene Google-Kalender) in einem Zeitraum, höchstens 62 Tage.',
    props: { von: S.date('Erster Tag'), bis: S.date('Letzter Tag') },
    async run(ctx, a) {
      const from = (a.von as string) ?? today();
      const to = (a.bis as string) ?? addDays(from, 7);
      const list = (await call(ctx, 'GET', `/api/calendar/events?from=${from}&to=${to}`)) as Json[];
      return list.map(evLite);
    },
  },
  {
    name: 'termin_anlegen',
    title: 'Termin anlegen',
    description: 'Legt einen Termin im gemeinsamen App-Kalender an. Ohne Uhrzeit ganztägig.',
    write: true,
    props: {
      titel: S.str('Titel'),
      datum: S.date('Tag'),
      beginn: S.time('Beginn'),
      ende: S.time('Ende'),
      bisDatum: S.date('Letzter Tag bei mehrtägigen Terminen'),
      ort: S.str('Ort'),
      notiz: S.str('Notiz'),
      fuer: S.who(),
      kategorie: S.str('Kategorie-ID, z. B. arbeit, familie, freunde, arzt, sport, urlaub, feiern, haushalt'),
      farbe: S.str('Eigene Farbe als #RRGGBB'),
      erinnerungMinuten: { type: 'array', items: { type: 'number' }, description: 'Erinnerungen in Minuten vorher, z. B. [60, 1440]' },
      privat: S.bool('Die andere Person sieht nur „Beschäftigt“'),
    },
    required: ['titel', 'datum'],
    async run(ctx, a) {
      const allDay = !a.beginn;
      const r = await call(ctx, 'POST', '/api/calendar/events', {
        id: uuid(),
        calendarId: 'local',
        title: a.titel,
        allDay,
        startDate: a.datum,
        startTime: allDay ? null : a.beginn,
        endDate: a.bisDatum ?? a.datum,
        endTime: allDay ? null : (a.ende ?? addHour(String(a.beginn))),
        location: a.ort ?? null,
        description: a.notiz ?? null,
        responsible: a.fuer === undefined ? ctx.uid : person(ctx, a.fuer),
        category: a.kategorie ?? null,
        color: a.farbe ?? null,
        reminders: Array.isArray(a.erinnerungMinuten) ? a.erinnerungMinuten : null,
        private: !!a.privat,
      });
      return { angelegt: true, ...(r as Json) };
    },
  },
  {
    name: 'termin_aendern',
    title: 'Termin ändern oder löschen',
    description: 'Ändert oder löscht einen Termin (Schlüssel „key“ aus termine_liste). Bei Serien: serie=true für alle Termine.',
    write: true,
    props: {
      key: S.str('Termin-Schlüssel'),
      titel: S.str('Neuer Titel'),
      datum: S.date('Neuer Tag'),
      beginn: S.time('Neuer Beginn'),
      ende: S.time('Neues Ende'),
      ort: S.str('Neuer Ort'),
      notiz: S.str('Neue Notiz'),
      kategorie: S.str('Kategorie-ID'),
      farbe: S.str('Farbe #RRGGBB'),
      serie: S.bool('Ganze Serie ändern/löschen'),
      loeschen: S.bool('Termin löschen'),
    },
    required: ['key'],
    async run(ctx, a) {
      const key = encodeURIComponent(String(a.key));
      const scope = a.serie ? 'all' : 'one';
      if (a.loeschen) {
        await call(ctx, 'DELETE', `/api/calendar/events/${key}?scope=${scope}`);
        return { geloescht: true };
      }
      const cur = (await call(ctx, 'GET', `/api/calendar/events/${key}`)) as { event: Json; edit: Json };
      const e = cur.event;
      const ed = cur.edit;
      const tz = householdTz();
      const start = e.allDay ? { date: e.start as string, time: null } : zoned(e.start as string, tz);
      const end = e.allDay ? { date: addDays(e.end as string, -1), time: null } : zoned(e.end as string, tz);
      const sd = (a.datum as string) ?? (ed.startDate as string) ?? start.date;
      const body: Json = {
        title: a.titel ?? e.title,
        location: a.ort ?? e.location ?? null,
        description: a.notiz ?? e.description ?? null,
        allDay: !!e.allDay && !a.beginn,
        startDate: sd,
        startTime: a.beginn ?? (ed.startTime as string) ?? start.time,
        endDate: a.datum ? sd : ((ed.endDate as string) ?? end.date),
        endTime: a.ende ?? (a.beginn ? addHour(String(a.beginn)) : ((ed.endTime as string) ?? end.time)),
        scope,
      };
      if (a.kategorie !== undefined) body.category = a.kategorie || null;
      if (a.farbe !== undefined) body.color = a.farbe || null;
      await call(ctx, 'PATCH', `/api/calendar/events/${key}`, body);
      return { geaendert: true };
    },
  },

  // ------------------------------------------------ Einkauf
  {
    name: 'einkaufsliste',
    title: 'Einkaufsliste lesen',
    description: 'Offene Artikel der Einkaufsliste (mit IDs zum Abhaken).',
    props: { auchErledigte: S.bool('Auch schon gekaufte zeigen') },
    async run(ctx, a) {
      const list = (await call(ctx, 'GET', '/api/shopping')) as Json[];
      return list
        .filter((i) => a.auchErledigte || i.status === 'open')
        .map((i) => ({ id: i.id, name: i.name, menge: i.qty, einheit: i.unit, kategorie: i.category, notiz: i.note, gekauft: i.status === 'done' }));
    },
  },
  {
    name: 'einkauf_hinzufuegen',
    title: 'Auf die Einkaufsliste setzen',
    description: 'Setzt einen oder mehrere Artikel auf die Einkaufsliste (gleiche Artikel werden zusammengefasst).',
    write: true,
    props: {
      artikel: {
        type: 'array',
        description: 'Artikel',
        items: { type: 'object', properties: { name: S.str('Name'), menge: S.num('Menge'), einheit: S.str('Einheit, z. B. kg, l, Stk'), notiz: S.str('Notiz') }, required: ['name'] },
      },
    },
    required: ['artikel'],
    async run(ctx, a) {
      const items = (Array.isArray(a.artikel) ? a.artikel : []).map((x: Json) => ({ id: uuid(), name: x.name, qty: x.menge ?? null, unit: x.einheit ?? null, note: x.notiz ?? null }));
      if (!items.length) throw new ToolError('Keine Artikel angegeben');
      const r = (await call(ctx, 'POST', '/api/shopping/bulk', { items, via: 'manual' })) as Json;
      return { hinzugefuegt: items.map((i: Json) => i.name), ...r };
    },
  },
  {
    name: 'einkauf_abhaken',
    title: 'Artikel abhaken oder entfernen',
    description: 'Hakt einen Artikel ab (gekauft), macht ihn wieder offen oder entfernt ihn.',
    write: true,
    props: { id: S.str('Artikel-ID aus einkaufsliste'), gekauft: S.bool('true = gekauft, false = wieder offen'), entfernen: S.bool('Ganz entfernen') },
    required: ['id'],
    async run(ctx, a) {
      const id = encodeURIComponent(String(a.id));
      if (a.entfernen) {
        await call(ctx, 'DELETE', `/api/shopping/${id}`);
        return { entfernt: true };
      }
      await call(ctx, 'POST', `/api/shopping/${id}/check`, { done: a.gekauft !== false });
      return { ok: true };
    },
  },

  // ------------------------------------------------ Essen
  {
    name: 'essen_plan',
    title: 'Essensplan lesen',
    description: 'Geplante Essen in einem Zeitraum (Standard: diese und nächste Woche).',
    props: { von: S.date('Erster Tag'), bis: S.date('Letzter Tag') },
    async run(ctx, a) {
      const from = (a.von as string) ?? today();
      const to = (a.bis as string) ?? addDays(from, 13);
      const [meals, dishes] = (await Promise.all([call(ctx, 'GET', `/api/meals?from=${from}&to=${to}`), call(ctx, 'GET', '/api/dishes')])) as [Json[], Json[]];
      return meals.map((m) => ({ id: m.id, datum: m.date, mahlzeit: m.slot, essen: m.title || dishes.find((d) => d.id === m.dishId)?.name, rezeptId: m.dishId }));
    },
  },
  {
    name: 'rezepte',
    title: 'Rezepte durchsuchen',
    description: 'Rezepte des Haushalts mit Zutaten und Schritten. Mit suche nach Name, Schlagwort oder Zutat filtern.',
    props: { suche: S.str('Suchtext'), details: S.bool('Zutaten und Schritte mitliefern') },
    async run(ctx, a) {
      const list = (await call(ctx, 'GET', '/api/dishes')) as Array<Json & { ingredients?: Json[]; tags?: string[] }>;
      const q = typeof a.suche === 'string' ? a.suche.toLowerCase() : '';
      return list
        .filter((d) => !q || String(d.name).toLowerCase().includes(q) || (d.tags ?? []).some((t) => t.toLowerCase().includes(q)) || (d.ingredients ?? []).some((i) => String(i.name).toLowerCase().includes(q)))
        .slice(0, 60)
        .map((d) => ({
          id: d.id,
          name: d.name,
          schlagworte: d.tags,
          liebling: d.favorite,
          dauerMinuten: d.prepMinutes,
          portionen: d.servings,
          ...(a.details ? { zutaten: d.ingredients, schritte: d.steps, notiz: d.notes } : { zutaten: (d.ingredients ?? []).length }),
        }));
    },
  },
  {
    name: 'essen_planen',
    title: 'Essen planen',
    description: 'Plant ein Essen an einem Tag – entweder ein vorhandenes Rezept (rezeptId) oder freier Text (essen).',
    write: true,
    props: { datum: S.date('Tag'), essen: S.str('Name des Essens (ohne Rezept)'), rezeptId: S.str('ID aus rezepte'), mahlzeit: { type: 'string', enum: ['any', 'breakfast', 'lunch', 'dinner'], description: 'Mahlzeit (Standard any)' } },
    required: ['datum'],
    async run(ctx, a) {
      if (!a.rezeptId && !a.essen) throw new ToolError('essen oder rezeptId angeben');
      return call(ctx, 'POST', '/api/meals', { id: uuid(), date: a.datum, slot: a.mahlzeit ?? 'any', dishId: a.rezeptId ?? null, title: a.rezeptId ? undefined : a.essen });
    },
  },
  {
    name: 'rezept_anlegen',
    title: 'Rezept anlegen',
    description: 'Speichert ein neues Rezept im Kochbuch des Haushalts.',
    write: true,
    props: {
      name: S.str('Name'),
      zutaten: { type: 'array', items: { type: 'string' }, description: 'Zutaten als Zeilen, z. B. „200 g Mehl“' },
      schritte: { type: 'array', items: { type: 'string' }, description: 'Zubereitungsschritte' },
      portionen: S.num('Portionen'),
      dauerMinuten: S.num('Zubereitungszeit in Minuten'),
      schlagworte: { type: 'array', items: { type: 'string' }, description: 'Schlagworte, z. B. vegetarisch' },
      quelle: S.str('Link zur Quelle'),
    },
    required: ['name'],
    async run(ctx, a) {
      return call(ctx, 'POST', '/api/dishes', {
        id: uuid(),
        name: a.name,
        ingredients: parseIngredientLines((Array.isArray(a.zutaten) ? a.zutaten : []).map(String).join('\n')).slice(0, 80),
        steps: Array.isArray(a.schritte) ? a.schritte.map(String).filter(Boolean).slice(0, 40) : [],
        servings: a.portionen ? Math.round(Number(a.portionen)) : undefined,
        prepMinutes: a.dauerMinuten ? Math.round(Number(a.dauerMinuten)) : null,
        tags: Array.isArray(a.schlagworte) ? a.schlagworte.map(String).slice(0, 10) : [],
        recipeUrl: a.quelle ?? null,
      });
    },
  },

  // ------------------------------------------------ Finanzen
  {
    name: 'finanzen_auswertung',
    perm: 'finance',
    title: 'Finanzen auswerten',
    description: 'Einnahmen, Ausgaben, Bilanz, Sparquote, Ausgaben nach Kategorie und Verlauf für einen Monat (JJJJ-MM) oder ein Jahr (JJJJ).',
    props: { zeitraum: S.str('JJJJ-MM für einen Monat oder JJJJ für ein Jahr (Standard: aktueller Monat)') },
    async run(ctx, a) {
      const at = typeof a.zeitraum === 'string' && /^\d{4}(-\d{2})?$/.test(a.zeitraum) ? a.zeitraum : today().slice(0, 7);
      return call(ctx, 'GET', `/api/finance/analysis?period=${at.length === 4 ? 'year' : 'month'}&at=${at}`);
    },
  },
  {
    name: 'buchungen',
    perm: 'finance',
    title: 'Buchungen suchen',
    description: 'Einnahmen und Ausgaben (Beträge in Cent) – optional im Zeitraum oder per Suchtext.',
    props: { von: S.date('Von'), bis: S.date('Bis'), suche: S.str('Text oder Händler') },
    async run(ctx, a) {
      const qs = new URLSearchParams({ limit: '200' });
      if (a.von) qs.set('from', String(a.von));
      if (a.bis) qs.set('to', String(a.bis));
      if (a.suche) qs.set('q', String(a.suche));
      const [list, cats] = (await Promise.all([call(ctx, 'GET', `/api/finance/tx?${qs}`), call(ctx, 'GET', '/api/finance/categories')])) as [Json[], Json[]];
      return list.map((t) => ({
        id: t.id,
        datum: t.date,
        art: t.kind,
        betrag: eur(Number(t.amount)),
        beschreibung: t.description,
        haendler: t.merchant,
        kategorie: cats.find((c) => c.id === t.categoryId)?.name ?? null,
        privat: t.visibility === 'private',
      }));
    },
  },
  {
    name: 'buchung_anlegen',
    perm: 'finance',
    title: 'Ausgabe oder Einnahme buchen',
    description: 'Bucht eine Ausgabe oder Einnahme (Betrag in Euro). Gemeinsame Ausgaben werden wie in der App eingestellt aufgeteilt.',
    write: true,
    props: {
      art: { type: 'string', enum: ['ausgabe', 'einnahme'], description: 'ausgabe oder einnahme' },
      betrag: S.num('Betrag in Euro, z. B. 12.5'),
      beschreibung: S.str('Wofür'),
      datum: S.date('Datum (Standard heute)'),
      kategorie: S.str('Name der Kategorie, z. B. Lebensmittel'),
      haendler: S.str('Geschäft/Händler'),
      privat: S.bool('Private Buchung (nur für mich)'),
    },
    required: ['art', 'betrag'],
    async run(ctx, a) {
      const kind = a.art === 'einnahme' ? 'income' : 'expense';
      let categoryId: string | null = null;
      if (a.kategorie) {
        const cats = (await call(ctx, 'GET', '/api/finance/categories')) as Json[];
        const q = String(a.kategorie).toLowerCase();
        const c = cats.find((x) => String(x.name).toLowerCase() === q) ?? cats.find((x) => String(x.name).toLowerCase().includes(q));
        if (!c) throw new ToolError(`Kategorie „${a.kategorie}“ nicht gefunden – vorhanden: ${cats.map((x) => x.name).join(', ')}`);
        categoryId = c.id as string;
      }
      const t = (await call(ctx, 'POST', '/api/finance/tx', {
        id: uuid(),
        kind,
        amount: cents(a.betrag),
        date: a.datum ?? today(),
        description: a.beschreibung ?? '',
        merchant: a.haendler ?? null,
        categoryId,
        payer: ctx.uid,
        visibility: a.privat ? 'private' : 'shared',
      })) as Json;
      return { id: t.id, gebucht: `${kind === 'income' ? 'Einnahme' : 'Ausgabe'} ${eur(Number(t.amount))}`, datum: t.date };
    },
  },

  // ------------------------------------------------ Büro, Pinnwand, Sterne, Müll
  {
    name: 'vorgaenge',
    title: 'Büro-Vorgänge (Anträge, Reparaturen …)',
    description: 'Vorgänge aus dem Büro mit Status. Formulartypen über die allgemeine API: GET /api/forms.',
    props: { nurOffene: S.bool('Nur nicht abgeschlossene') },
    async run(ctx, a) {
      const list = (await call(ctx, 'GET', '/api/cases')) as Json[];
      return list
        .filter((c) => !a.nurOffene || c.statusKind !== 'closed')
        .map((c) => ({ id: c.id, nummer: c.number, titel: c.title, art: (c.def as Json)?.name, status: c.status, statusArt: c.statusKind, von: nameOf(c.fromUser as string), an: nameOf(c.to as string), frist: c.deadline, daten: c.data }));
    },
  },
  {
    name: 'pinnwand',
    title: 'Pinnwand und Countdowns lesen',
    description: 'Notizen der Pinnwand und Countdowns (Geburtstage, Urlaub …).',
    props: {},
    async run(ctx) {
      const [pins, cds] = (await Promise.all([call(ctx, 'GET', '/api/pins'), call(ctx, 'GET', '/api/countdowns')])) as [Json[], Json[]];
      return {
        notizen: pins.map((p) => ({ id: p.id, text: p.text, von: nameOf(p.authorId as string), fuer: nameOf(p.forUser as string), angeheftet: p.pinned, foto: !!p.photo })),
        countdowns: cds.map((c) => ({ id: c.id, titel: c.title, datum: c.date, jaehrlich: c.yearly })),
      };
    },
  },
  {
    name: 'notiz_anheften',
    title: 'Notiz an die Pinnwand',
    description: 'Heftet eine Notiz an die Pinnwand, optional für eine bestimmte Person.',
    write: true,
    props: { text: S.str('Text'), fuer: S.who('Für: „ich“, „partner“ oder Vorname (leer = für beide)'), farbe: { type: 'string', enum: ['yellow', 'pink', 'blue', 'green', 'orange', 'purple', 'white'] } },
    required: ['text'],
    async run(ctx, a) {
      return call(ctx, 'POST', '/api/pins', { id: uuid(), text: a.text, color: a.farbe ?? 'yellow', forUser: a.fuer ? person(ctx, a.fuer, false) : null, pinned: false, photo: null, expiresAt: null });
    },
  },
  {
    name: 'stern_vergeben',
    title: 'Gute-Nudel-Stern vergeben',
    description: 'Gibt der anderen Person einen Stern auf dem Gute Nudel Board.',
    write: true,
    props: { grund: S.str('Wofür'), nachricht: S.str('Persönliche Nachricht') },
    async run(ctx, a) {
      const to = members().find((m) => m.id !== ctx.uid);
      if (!to) throw new ToolError('Keine zweite Person im Haushalt');
      return call(ctx, 'POST', '/api/stars', { id: uuid(), to: to.id, reason: a.grund ?? null, message: a.nachricht ?? null });
    },
  },
  {
    name: 'muell',
    title: 'Müllabholung',
    description: 'Nächste Abholtermine je Müllart.',
    props: { tage: S.num('Wie viele Tage voraus (Standard 21)') },
    async run(ctx, a) {
      const t = today();
      const d = (await call(ctx, 'GET', `/api/waste?from=${t}&to=${addDays(t, Math.min(120, Math.max(1, Number(a.tage) || 21)))}`)) as { types: Json[]; pickups: Json[] };
      return d.pickups.map((p) => ({ datum: p.date, art: d.types.find((x) => x.id === p.typeId)?.name, erledigt: !!p.done }));
    },
  },

  // ------------------------------------------------ Chat
  {
    name: 'chat_lesen',
    perm: 'chat',
    title: 'Chat lesen',
    description: 'Die letzten Nachrichten im gemeinsamen Chat.',
    props: { anzahl: S.num('Wie viele (Standard 30, höchstens 200)') },
    async run(ctx, a) {
      const n = Math.min(200, Math.max(1, Number(a.anzahl) || 30));
      const r = (await call(ctx, 'GET', `/api/chat?limit=${n}`)) as { messages: Json[] };
      return r.messages.map((m) => ({
        von: nameOf(m.from as string),
        zeit: m.createdAt,
        art: m.kind,
        text: m.text ?? null,
        verweis: m.ref ? { typ: (m.ref as Json).type, titel: (m.ref as Json).title } : undefined,
        umfrage: m.poll ? { frage: (m.poll as Json).question, antworten: (m.poll as Json).options } : undefined,
      }));
    },
  },
  {
    name: 'chat_senden',
    perm: 'chat',
    title: 'Nachricht in den Chat',
    description: 'Schreibt eine Nachricht in den gemeinsamen Chat (erscheint mit 🤖 als von der KI im Namen der Person). Optional als Ja/Nein-Umfrage oder mit Verweis auf einen Eintrag (Aufgabe, Termin, Einkauf, Buchung …).',
    write: true,
    props: {
      text: S.str('Nachricht'),
      umfrage: { type: 'array', items: { type: 'string' }, description: 'Antworten für eine Abstimmung (2–6), Frage = text' },
      verweisTyp: { type: 'string', enum: REF_TYPES, description: 'Art des Verweises (list = ganzer Einkaufszettel, ID „einkauf“; waste = „<MüllartId>:<Datum>“)' },
      verweisId: S.str('ID (bei Terminen der key)'),
    },
    required: ['text'],
    async run(ctx, a) {
      const text = `🤖 ${String(a.text).trim()}`;
      if (Array.isArray(a.umfrage) && a.umfrage.length >= 2) return call(ctx, 'POST', '/api/chat', { id: uuid(), kind: 'poll', poll: { question: text, options: a.umfrage } });
      if (a.verweisTyp && a.verweisId) return call(ctx, 'POST', '/api/chat', { id: uuid(), kind: 'ref', text, ref: { type: a.verweisTyp, id: a.verweisId } });
      return call(ctx, 'POST', '/api/chat', { id: uuid(), kind: 'text', text });
    },
  },

  // ------------------------------------------------ Bilder & Dokumente (nur mit Freigabe)
  {
    name: 'bild_ansehen',
    perm: 'media',
    title: 'Bild ansehen',
    description: 'Zeigt ein Bild aus der App (Datei-ID, z. B. Foto einer Aufgabe, Notiz oder eines Dokuments). Videos und andere Dateien nur als Angaben.',
    props: { id: S.str('Datei-ID') },
    required: ['id'],
    async run(ctx, a) {
      const id = String(a.id);
      if (!/^[0-9a-f]{32}$/.test(id)) throw new ToolError('Ungültige Datei-ID');
      const r = await ctx.app.inject({ method: 'GET', url: `/api/files/${id}`, headers: { 'x-zw-internal': INTERNAL, 'x-zw-user': ctx.uid } });
      if (r.statusCode >= 400) throw new ToolError('Datei nicht gefunden');
      const mime = String(r.headers['content-type'] ?? '').split(';')[0];
      const size = r.rawPayload.length;
      if (!/^image\/(png|jpeg|webp|gif)$/.test(mime) || size > 4_000_000) return { id, art: mime || 'unbekannt', groesse: size, hinweis: 'Nur Bilder bis 4 MB lassen sich anzeigen' };
      return { [IMAGE]: { data: r.rawPayload.toString('base64'), mimeType: mime } };
    },
  },

  // ------------------------------------------------ alles andere
  {
    name: 'api_anfrage',
    title: 'Allgemeine Anfrage an die App',
    description:
      'Für alles, was die anderen Werkzeuge nicht abdecken: direkte Anfrage an die Zweisam-API wie in der App (JSON). ' +
      'Erlaubte Bereiche: /api/tasks, /api/calendar, /api/shopping, /api/products, /api/meals, /api/dishes, /api/waste, /api/stars, /api/cases, /api/forms, /api/finance, /api/pins, /api/countdowns, /api/documents, /api/chat, /api/notifications, /api/weather, /api/location, /api/activity, /api/me. ' +
      'Beispiele: GET /api/finance/categories · GET /api/finance/goals · POST /api/countdowns {"title","date":"JJJJ-MM-TT","yearly":true,"icon":"cake","color":"#d9468a"} · GET /api/weather · GET /api/tasks/<id>. ' +
      'Einstellungen, Sicherungen, Konten und Zugänge sind gesperrt.',
    props: {
      methode: { type: 'string', enum: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] },
      pfad: S.str('Pfad inkl. Abfrage, z. B. /api/finance/summary'),
      daten: { type: 'object', description: 'JSON-Inhalt (nicht bei GET/DELETE)' },
    },
    required: ['methode', 'pfad'],
    async run(ctx, a) {
      const method = String(a.methode).toUpperCase();
      const path = String(a.pfad);
      if (!/^\/api\/[a-z0-9\-/._:%]*$/i.test(path.split('?')[0])) throw new ToolError('Ungültiger Pfad');
      const bare = realPath(path);
      if (!API_ALLOW.some((p) => bare === p || bare.startsWith(`${p}/`)) || API_DENY.some((r) => r.test(bare)))
        throw new ToolError('Dieser Bereich ist für die KI gesperrt');
      if (method !== 'GET' && !ctx.write) throw new ToolError('Dieser Zugang darf nur lesen');
      if (bare === '/api/me' && method !== 'GET') throw new ToolError('Dieser Bereich ist für die KI gesperrt');
      const data = a.daten && typeof a.daten === 'object' ? { ...(a.daten as Json) } : undefined;
      if (data && method === 'POST' && !('id' in data)) data.id = uuid();
      const out = await call(ctx, method, path, ['GET', 'DELETE'].includes(method) ? undefined : (data ?? {}));
      return method === 'GET' ? hideLocked(ctx, bare, out) : out;
    },
  },
];

/** Hinweise/Verlauf: Gesperrtes (Chat, Finanzen) herausfiltern */
function hideLocked(ctx: Ctx, path: string, out: unknown): unknown {
  const lockedType = (type: unknown) => (!ctx.perms.chat && type === 'chat') || (!ctx.perms.finance && type === 'finance');
  if (path === '/api/notifications' && out && typeof out === 'object' && Array.isArray((out as Json).items))
    return { ...(out as Json), items: ((out as Json).items as Json[]).filter((n) => !lockedType(n.type)) };
  if (path.startsWith('/api/activity/finance') && !ctx.perms.finance) throw new ToolError(`Kein Zugriff auf ${PERM_NAME.finance}`);
  return out;
}

function taskLite(t: TaskLite) {
  return {
    id: t.id,
    titel: t.title,
    status: t.status === 'done' ? 'erledigt' : 'offen',
    faellig: t.dueDate ? `${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ''}` : null,
    fuer: nameOf(t.assignee) ?? 'Haushalt',
    kategorie: t.category,
    wichtig: t.priority >= 2 || undefined,
    notiz: t.description || undefined,
    abgelehnt: t.declined ? `von ${nameOf(t.declined.by)}${t.declined.reason ? `: ${t.declined.reason}` : ''}` : undefined,
    beim_abhaken: t.needPhoto || t.needNote ? [t.needPhoto && 'Foto (nur in der App)', t.needNote && 'Notiz'].filter(Boolean).join(' + ') : undefined,
    erledigt_notiz: t.doneNote || undefined,
  };
}

function zoned(iso: string, tz: string) {
  const p = nowIn(tz, Date.parse(iso));
  return { date: p.date, time: p.time };
}

function evLite(e: Json) {
  const tz = householdTz();
  const timed = !e.allDay;
  const s = timed ? zoned(e.start as string, tz) : null;
  const en = timed ? zoned(e.end as string, tz) : null;
  return {
    key: e.key,
    titel: e.title,
    tag: s?.date ?? e.start,
    zeit: timed ? `${s!.time}–${en!.time}` : 'ganztägig',
    bis: timed ? (en!.date !== s!.date ? en!.date : undefined) : addDays(e.end as string, -1) !== e.start ? addDays(e.end as string, -1) : undefined,
    ort: e.location ?? undefined,
    fuer: (e.persons as string[] | undefined)?.map((p) => nameOf(p)).join(' & ') || 'gemeinsam',
    kategorie: e.category ?? undefined,
    nurBeschaeftigt: e.busyOnly || undefined,
    privat: e.private || undefined,
    serie: e.recurring || undefined,
    quelle: e.source,
  };
}

function addHour(t: string) {
  const [h, m] = t.split(':').map(Number);
  return `${String(Math.min(23, h + 1)).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- JSON-RPC

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS =
  'Zweisam ist das Haushalts- und Paar-Dashboard von zwei Personen (Kalender, Aufgaben, Einkauf, Müll, Essen/Rezepte, Büro & Finanzen, Pinnwand, Gute Nudel Board, Chat). ' +
  'Beginne mit „uebersicht“ (Datum, Personen). Alle Zeiten in der Zeitzone des Haushalts, Daten als JJJJ-MM-TT. ' +
  'Du handelst im Namen der Person, der dieser Zugang gehört; Änderungen sind sofort in der App sichtbar und lösen Benachrichtigungen aus. ' +
  'Vor dem Löschen oder bei mehreren Änderungen kurz nachfragen.';

interface RpcMsg {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Json;
}

function rpcError(id: RpcMsg['id'], code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function handle(ctx: Ctx, m: RpcMsg): Promise<unknown | null> {
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return rpcError(m?.id ?? null, -32600, 'Invalid Request');
  const isNote = m.id === undefined || m.id === null;
  if (isNote) return null; // Benachrichtigungen (z. B. notifications/initialized) brauchen keine Antwort
  const p = m.params ?? {};
  switch (m.method) {
    case 'initialize': {
      const req = typeof p.protocolVersion === 'string' ? p.protocolVersion : VERSIONS[0];
      return {
        jsonrpc: '2.0',
        id: m.id,
        result: {
          protocolVersion: VERSIONS.includes(req) ? req : VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'zweisam', title: 'Zweisam', version: config.version },
          instructions: INSTRUCTIONS,
        },
      };
    }
    case 'ping':
      return { jsonrpc: '2.0', id: m.id, result: {} };
    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id: m.id,
        result: {
          tools: TOOLS.filter((t) => (ctx.write || !t.write) && (!t.perm || ctx.perms[t.perm])).map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: { type: 'object', properties: t.props, ...(t.required?.length ? { required: t.required } : {}), additionalProperties: false },
            annotations: { title: t.title, readOnlyHint: !t.write && t.name !== 'api_anfrage', destructiveHint: !!t.write && /aendern|abhaken|api/.test(t.name), openWorldHint: false },
          })),
        },
      };
    case 'tools/call': {
      const name = String(p.name ?? '');
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return rpcError(m.id, -32602, `Unbekanntes Werkzeug: ${name}`);
      if (tool.write && !ctx.write) return toolResult(m.id, 'Dieser Zugang darf nur lesen.', true);
      if (tool.perm && !ctx.perms[tool.perm]) return toolResult(m.id, `Kein Zugriff auf ${PERM_NAME[tool.perm]} – in der App unter Einstellungen → KI-Assistent freigeben`, true);
      const args = (p.arguments && typeof p.arguments === 'object' ? p.arguments : {}) as Json;
      for (const r of tool.required ?? []) if (args[r] === undefined || args[r] === '') return toolResult(m.id, `Angabe fehlt: ${r}`, true);
      try {
        const out = await tool.run(ctx, args);
        return toolResult(m.id, out);
      } catch (e) {
        if (e instanceof ToolError) return toolResult(m.id, e.message, true);
        console.error('[mcp]', name, (e as Error).message);
        return toolResult(m.id, 'Interner Fehler', true);
      }
    }
    case 'resources/list':
      return { jsonrpc: '2.0', id: m.id, result: { resources: [] } };
    case 'prompts/list':
      return { jsonrpc: '2.0', id: m.id, result: { prompts: [] } };
    default:
      return rpcError(m.id, -32601, `Methode nicht unterstützt: ${m.method}`);
  }
}

function toolResult(id: RpcMsg['id'], out: unknown, isError = false) {
  if (!isError && out && typeof out === 'object' && IMAGE in out) {
    const img = (out as Record<symbol, { data: string; mimeType: string }>)[IMAGE];
    return { jsonrpc: '2.0', id, result: { content: [{ type: 'image', data: img.data, mimeType: img.mimeType }], isError: false } };
  }
  const text = typeof out === 'string' ? out : JSON.stringify(out, null, 1);
  const structured = !isError && out && typeof out === 'object' && !Array.isArray(out) ? { structuredContent: out } : {};
  return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], ...structured, isError } };
}

// ---------------------------------------------------------------- Routen

export async function mcpRoutes(app: FastifyInstance) {
  // ---- Verwaltung in der App (Einstellungen → KI-Assistent)
  app.get('/api/ai/tokens', async (req) => {
    const uid = requireUser(req);
    const rows = db().prepare('SELECT * FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC').all(uid) as TokenRow[];
    return { tokens: rows.map(tokenDto), base: `${config.publicUrl.replace(/\/+$/, '')}/mcp` };
  });

  app.post('/api/ai/tokens', async (req) => {
    const uid = requireUser(req);
    requireSensitive(req, 'settings');
    const b = parse(
      z.object({ name: z.string().trim().min(1, 'Name fehlt').max(60), access: z.enum(['read', 'write']).default('write'), perms: zPerms.optional() }),
      req.body,
    );
    const n = (db().prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL').get(uid) as { n: number }).n;
    if (n >= 10) throw badRequest('Höchstens 10 Zugänge – bitte zuerst einen widerrufen');
    const token = PREFIX + randomToken(32);
    const id = uuid();
    db()
      .prepare('INSERT INTO api_tokens (id, user_id, name, token_hash, access, perms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, uid, b.name, secretHash(token), b.access, JSON.stringify({ chat: false, finance: false, media: false, ...b.perms }), nowIso());
    logActivity(req, 'settings', id, 'create', `KI-Zugang „${b.name}“ angelegt`);
    return { id, token, url: mcpUrl(token), name: b.name, access: b.access };
  });

  /** Rechte eines Zugangs ändern (geben/entziehen), wirkt sofort */
  app.patch('/api/ai/tokens/:id', async (req) => {
    const uid = requireUser(req);
    requireSensitive(req, 'settings');
    const { id } = parse(z.object({ id: z.string().max(64) }), req.params);
    const b = parse(z.object({ access: z.enum(['read', 'write']).optional(), perms: zPerms.optional() }), req.body);
    const cur = db().prepare('SELECT * FROM api_tokens WHERE id = ? AND user_id = ? AND revoked_at IS NULL').get(id, uid) as TokenRow | undefined;
    if (!cur) throw notFound('Zugang nicht gefunden');
    const perms = { ...permsOf(cur), ...b.perms };
    tx(() => {
      db().prepare('UPDATE api_tokens SET access = ?, perms = ? WHERE id = ?').run(b.access ?? cur.access, JSON.stringify(perms), id);
      const on = PERM_KEYS.filter((k) => perms[k]).map((k) => PERM_NAME[k]);
      logActivity(req, 'settings', id, 'update', `KI-Zugang „${cur.name}“: ${on.length ? `darf ${on.join(', ')}` : 'kein Chat, keine Finanzen, keine Bilder'}`);
    })();
    return tokenDto(db().prepare('SELECT * FROM api_tokens WHERE id = ?').get(id) as TokenRow);
  });

  app.delete('/api/ai/tokens/:id', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(z.object({ id: z.string().max(64) }), req.params);
    const r = db().prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(nowIso(), id, uid);
    if (!r.changes) throw notFound('Zugang nicht gefunden');
    logActivity(req, 'settings', id, 'delete', 'KI-Zugang widerrufen');
    return { ok: true };
  });

  // ---- MCP-Endpunkt
  const serve = async (req: FastifyRequest, reply: FastifyReply, token: string | undefined) => {
    reply.header('Cache-Control', 'no-store');
    const row = token ? findToken(token) : null;
    if (!row) {
      reply.header('WWW-Authenticate', 'Bearer realm="zweisam"');
      return reply.code(401).send(rpcError(null, -32001, 'Zugang ungültig oder widerrufen'));
    }
    if (limited(row.id)) return reply.code(429).send(rpcError(null, -32002, 'Zu viele Anfragen – bitte kurz warten'));
    if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000) db().prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(nowIso(), row.id);
    const ctx: Ctx = { app, uid: row.user_id, write: row.access === 'write', perms: permsOf(row) };
    const body = req.body as RpcMsg | RpcMsg[] | undefined;
    if (!body || typeof body !== 'object') return reply.code(400).send(rpcError(null, -32700, 'Parse error'));
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handle(ctx, m)))).filter((x) => x !== null);
      if (!out.length) return reply.code(202).send();
      return reply.type('application/json').send(out);
    }
    const out = await handle(ctx, body);
    if (out === null) return reply.code(202).send();
    return reply.type('application/json').send(out);
  };

  const bearer = (req: FastifyRequest) => {
    const h = req.headers.authorization;
    return typeof h === 'string' && /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '').trim() : undefined;
  };

  app.post('/mcp', async (req, reply) => serve(req, reply, bearer(req)));
  app.post('/mcp/:token', async (req, reply) => serve(req, reply, (req.params as { token: string }).token));
  // Kein Ereignisstrom (zustandslos) und keine Sitzungen
  const noStream = async (_req: FastifyRequest, reply: FastifyReply) => reply.code(405).header('Allow', 'POST').send({ error: 'method_not_allowed', message: 'Nur POST' });
  app.get('/mcp', noStream);
  app.get('/mcp/:token', noStream);
  app.delete('/mcp', noStream);
  app.delete('/mcp/:token', noStream);
}
