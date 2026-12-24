/** Schnellaktionen im Plus der Übersicht: jede Person wählt Auswahl und Reihenfolge selbst (null = Standard). */
export const QUICK_ACTIONS = {
  request: { label: 'Anfrage', icon: 'help' },
  nudge: { label: 'Anstupsen', icon: 'pointer' },
  smoke: { label: 'Geraucht', icon: 'cigarette' },
  receipt: { label: 'Beleg einscannen', icon: 'receipt' },
  shopping: { label: 'Einkauf', icon: 'shopping-cart' },
  event: { label: 'Termin', icon: 'calendar' },
  task: { label: 'Aufgabe', icon: 'check-circle' },
  note: { label: 'Notiz', icon: 'sticky-note' },
  star: { label: 'Stern geben', icon: 'star' },
  expense: { label: 'Ausgabe', icon: 'minus' },
  income: { label: 'Einnahme', icon: 'plus' },
  meal: { label: 'Essen planen', icon: 'utensils' },
  barcode: { label: 'Barcode scannen', icon: 'scan' },
  goal: { label: 'Ziel', icon: 'target' },
  rule: { label: 'Regel', icon: 'scale' },
  case: { label: 'Vorgang', icon: 'stamp' },
  document: { label: 'Dokument', icon: 'file-text' },
  videocall: { label: 'Videoanruf', icon: 'video' },
  call: { label: 'Anruf', icon: 'phone' },
  location: { label: 'Standort', icon: 'map-pin' },
} as const;

export type QuickKey = keyof typeof QUICK_ACTIONS;
export const QUICK_KEYS = Object.keys(QUICK_ACTIONS) as QuickKey[];
/** Reihenfolge wie im geöffneten Menü (oben → unten, unten liegt am Daumen) */
export const DEFAULT_QUICK: QuickKey[] = ['request', 'nudge', 'smoke', 'receipt', 'shopping', 'event', 'task'];
/** mehr passen auf kleinen Handys nicht übereinander */
export const QUICK_MAX = 8;
