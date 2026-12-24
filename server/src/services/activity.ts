/**
 * Hinweise an die andere Person, wenn jemand etwas für sie Relevantes tut:
 * Einkaufsliste (gesammelt), Aufgabe zugewiesen, neuer Termin.
 * Nie an die Person selbst; ohne bekannte Person (Wandtablet ohne Auswahl) kein Hinweis.
 */
import { memberIds, memberName } from '../lib/auth';
import { notify } from './notify';

/**
 * Einkauf und „was der andere macht“: das Erste kommt praktisch sofort (nur Doppeltippen wird abgewartet).
 * Geht es gleich weiter (z. B. beim Einkaufen abhaken), wird kurz gesammelt statt für jeden Artikel zu melden.
 */
const FIRST_MS = 2_500;
const MORE_MS = 25_000;
const lastSent = new Map<string, number>();
export function noticeDelay(key: string, now = Date.now()): number {
  return now - (lastSent.get(key) ?? 0) < 60_000 ? MORE_MS : FIRST_MS;
}
const pending = new Map<string, { names: string[]; timer: NodeJS.Timeout | null }>();

function others(by: string | null | undefined): string[] {
  if (!by) return [];
  return memberIds().filter((u) => u !== by);
}

export function shoppingAdded(by: string | null | undefined, name: string) {
  if (!by) return;
  const key = by;
  const p = pending.get(key) ?? { names: [], timer: null };
  if (!p.names.includes(name)) p.names.push(name);
  if (!p.timer) {
    p.timer = setTimeout(() => flushShopping(key), noticeDelay(`shop|${key}`));
    p.timer.unref?.();
  }
  pending.set(key, p);
}

/** Gesammelte Einkaufs-Hinweise sofort senden (Timer, Tests, Herunterfahren) */
export function flushShopping(onlyBy?: string) {
  for (const [by, p] of [...pending]) {
    if (onlyBy && by !== onlyBy) continue;
    pending.delete(by);
    if (p.timer) clearTimeout(p.timer);
    if (!p.names.length) continue;
    lastSent.set(`shop|${by}`, Date.now());
    const n = p.names.length;
    const list = p.names.slice(0, 6).join(', ') + (n > 6 ? ` und ${n - 6} weitere` : '');
    for (const uid of others(by)) {
      notify({
        userId: uid,
        type: 'shopping',
        title: n === 1 ? `${memberName(by)}: ${p.names[0]}` : `${memberName(by)} hat ${n} Sachen auf die Liste gesetzt`,
        body: n === 1 ? 'Neu auf der Einkaufsliste' : list,
        link: '/einkauf',
        dedupe: `shop:${by}:${Date.now()}`,
      });
    }
  }
}

/** Aufgabe wurde (neu) jemandem zugewiesen */
export function taskAssigned(by: string | null | undefined, task: { id: string; title: string; dueDate?: string | null; private?: boolean }, assignee: string | null | undefined, version = 0) {
  if (!by || !assignee || task.private) return;
  const targets = assignee === 'both' ? others(by) : assignee !== by ? [assignee] : [];
  for (const uid of targets) {
    notify({
      userId: uid,
      type: 'assigned',
      title: `${memberName(by)} hat dir eine Aufgabe gegeben`,
      body: task.title,
      reduced: { title: 'Neue Aufgabe für dich', body: 'In der App ansehen' },
      link: `/aufgaben?t=${task.id}`,
      dedupe: `assigned:${task.id}:${uid}:${version}`,
    });
  }
}

/** Neuer gemeinsamer Termin */
export function eventCreated(by: string | null | undefined, ev: { id: string; title: string; when: string; private?: boolean }) {
  if (!by || ev.private) return;
  for (const uid of others(by)) {
    notify({
      userId: uid,
      type: 'partner_event',
      title: `Neuer Termin von ${memberName(by)}`,
      body: `${ev.title} · ${ev.when}`,
      reduced: { title: 'Neuer Termin', body: 'In der App ansehen' },
      link: '/kalender',
      dedupe: `event-new:${ev.id}`,
    });
  }
}

// ---------------------------------------------------------------- „Was der andere gemacht hat“ (gesammelt)

type PartnerKind = 'done' | 'bought' | 'meal' | 'money' | 'waste';
const PARTNER: Record<PartnerKind, { one: string; many: (n: number) => string; link: string }> = {
  done: { one: 'hat erledigt', many: (n) => `hat ${n} Aufgaben erledigt`, link: '/aufgaben' },
  bought: { one: 'hat eingekauft', many: (n) => `hat ${n} Sachen eingekauft`, link: '/einkauf' },
  meal: { one: 'hat Essen geplant', many: (n) => `hat ${n} Essen geplant`, link: '/essen' },
  money: { one: 'hat eine Ausgabe eingetragen', many: (n) => `hat ${n} Buchungen eingetragen`, link: '/finanzen/buchungen' },
  waste: { one: 'hat den Müll rausgebracht', many: (n) => `hat ${n}× Müll rausgebracht`, link: '/muell' },
};
const partnerPending = new Map<string, { by: string; kind: PartnerKind; lines: string[]; timer: NodeJS.Timeout | null }>();

/** Etwas, das die andere Person interessieren könnte – kurz gesammelt, dann eine Nachricht */
export function partnerDid(by: string | null | undefined, kind: PartnerKind, line: string) {
  if (!by) return;
  const key = `${by}|${kind}`;
  const p = partnerPending.get(key) ?? { by, kind, lines: [], timer: null };
  if (!p.lines.includes(line)) p.lines.push(line);
  if (!p.timer) {
    p.timer = setTimeout(() => flushPartner(key), noticeDelay(key));
    p.timer.unref?.();
  }
  partnerPending.set(key, p);
}

export function flushPartner(onlyKey?: string) {
  for (const [key, p] of [...partnerPending]) {
    if (onlyKey && key !== onlyKey) continue;
    partnerPending.delete(key);
    if (p.timer) clearTimeout(p.timer);
    if (!p.lines.length) continue;
    lastSent.set(key, Date.now());
    const d = PARTNER[p.kind];
    const n = p.lines.length;
    for (const uid of others(p.by))
      notify({
        userId: uid,
        type: 'partner',
        title: `${memberName(p.by)} ${n === 1 ? d.one : d.many(n)}`,
        body: p.lines.slice(0, 6).join(', ') + (n > 6 ? ` und ${n - 6} weitere` : ''),
        reduced: { title: `${memberName(p.by)} ${n === 1 ? d.one : d.many(n)}`, body: 'In der App ansehen' },
        link: d.link,
        dedupe: `partner:${key}:${Date.now()}`,
      });
  }
}
