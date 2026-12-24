/**
 * Ausblenden je Person: ganze Bereiche oder einzelne Teile davon verschwinden aus Menüs, Leisten, Tabs und Widgets.
 * Die Funktion bleibt: Hinweise kommen weiter, Links aus Benachrichtigungen und Chat öffnen die Seite trotzdem.
 * Gilt nur in der persönlichen App, nie am Wandtablet.
 */
import type { ModuleKey } from './settings';

export interface HideFeature {
  key: string;
  label: string;
  icon: string;
}

export interface HideArea {
  /** Bereich (Schlüssel = Modulname) */
  module: ModuleKey;
  features: HideFeature[];
}

export const HIDE_AREAS: HideArea[] = [
  { module: 'dashboard', features: [{ key: 'dashboard.quick', label: 'Plus zum schnellen Hinzufügen', icon: 'plus' }] },
  {
    module: 'calendar',
    features: [
      { key: 'calendar.week', label: 'Wochenansicht', icon: 'calendar' },
      { key: 'calendar.agenda', label: 'Listenansicht', icon: 'list' },
    ],
  },
  {
    module: 'tasks',
    features: [
      { key: 'tasks.filter', label: 'Filter & Kategorien', icon: 'filter' },
      { key: 'tasks.decline', label: 'Ablehnen', icon: 'x' },
    ],
  },
  {
    module: 'shopping',
    features: [
      { key: 'shopping.scan', label: 'Scanner', icon: 'scan' },
      { key: 'shopping.products', label: 'Gemerkte Produkte', icon: 'package' },
      { key: 'shopping.trip', label: 'Einkaufsmodus', icon: 'shopping-basket' },
    ],
  },
  { module: 'waste', features: [{ key: 'waste.types', label: 'Müllarten', icon: 'trash-2' }] },
  { module: 'meals', features: [{ key: 'meals.recipes', label: 'Rezepte', icon: 'book' }] },
  { module: 'stars', features: [] },
  { module: 'rules', features: [] },
  { module: 'goals', features: [] },
  { module: 'smoke', features: [] },
  {
    module: 'office',
    features: [
      { key: 'office.cases', label: 'Anträge', icon: 'stamp' },
      { key: 'office.finance', label: 'Finanzen', icon: 'wallet' },
      { key: 'finance.plan', label: 'Finanzen: Planen', icon: 'target' },
      { key: 'finance.receipts', label: 'Finanzen: Belege', icon: 'receipt' },
    ],
  },
  {
    module: 'board',
    features: [
      { key: 'board.countdowns', label: 'Countdowns', icon: 'party-popper' },
      { key: 'board.docs', label: 'Dokumente', icon: 'file-text' },
    ],
  },
  {
    module: 'chat',
    features: [
      { key: 'chat.draw', label: 'Zeichnen', icon: 'brush' },
      { key: 'chat.voice', label: 'Sprachnachricht', icon: 'mic' },
      { key: 'chat.call', label: 'Anrufen', icon: 'phone' },
      { key: 'chat.poll', label: 'Abstimmung', icon: 'vote' },
      { key: 'chat.location', label: 'Standort senden', icon: 'map-pin' },
      { key: 'chat.refs', label: 'Aus der App teilen', icon: 'share-chat' },
    ],
  },
  { module: 'location', features: [] },
  { module: 'spicy', features: [] },
];

/** Bereiche, die nie ausgeblendet werden (sonst käme man nicht mehr zurück) */
export const NEVER_HIDE: ModuleKey[] = ['settings'];

export const HIDE_KEYS: string[] = HIDE_AREAS.flatMap((a) => [...(a.module === 'dashboard' ? [] : [a.module]), ...a.features.map((f) => f.key)]);

/** Nur bekannte Schlüssel, ohne Doppelte */
export function cleanHidden(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((k): k is string => typeof k === 'string' && HIDE_KEYS.includes(k)))];
}

/** Teil eines Bereichs ausgeblendet? (Ist der Bereich selbst weg, gilt das für alle Teile) */
export function isHidden(hidden: readonly string[], key: string): boolean {
  if (hidden.includes(key)) return true;
  const area = key.split('.')[0];
  const mod = area === 'finance' ? 'office' : area;
  if (mod !== key && hidden.includes(mod)) return true;
  // Finanzen-Teile hängen am Teilbereich „Finanzen“ des Büros
  if (area === 'finance' && hidden.includes('office.finance')) return true;
  return false;
}
