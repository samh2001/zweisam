/** Dashboard-Widgets: Katalog, Größen und Standardlayouts. */

export type WidgetType =
  | 'clock'
  | 'weather'
  | 'agenda'
  | 'tasks'
  | 'waste'
  | 'shopping'
  | 'meals'
  | 'stars'
  | 'office'
  | 'pins'
  | 'countdowns'
  | 'finance'
  | 'budget'
  | 'rules'
  | 'goals'
  | 'smoke';

/** Größen im 12-Spalten-Raster (Wand) – am Handy halbe Breite = 1 Spalte, volle Breite = 2 Spalten */
export type WidgetSize = 's' | 'm' | 't' | 'w' | 'l' | 'xl';

export const SIZES: Record<WidgetSize, { cols: number; rows: number; label: string }> = {
  s: { cols: 3, rows: 1, label: 'Klein' },
  m: { cols: 3, rows: 2, label: 'Mittel' },
  t: { cols: 3, rows: 3, label: 'Hoch' },
  w: { cols: 6, rows: 1, label: 'Breit' },
  l: { cols: 6, rows: 2, label: 'Groß' },
  xl: { cols: 6, rows: 3, label: 'Sehr groß' },
};

export type WidgetVariant = 'default' | 'tinted' | 'accent' | 'plain';
export type Density = 'compact' | 'normal' | 'comfy';

export interface WidgetConfig {
  id: string;
  type: WidgetType;
  size: WidgetSize;
  title?: string | null;
  variant?: WidgetVariant;
  density?: Density;
  /** typabhängige Optionen, z. B. { days: 3 } */
  options?: Record<string, unknown>;
}

export interface DashboardLayout {
  widgets: WidgetConfig[];
}

export const WIDGETS: Record<
  WidgetType,
  { title: string; icon: string; sizes: WidgetSize[]; description: string; sensitive?: boolean }
> = {
  clock: { title: 'Datum & Uhrzeit', icon: 'clock', sizes: ['s', 'w', 'm', 'l'], description: 'Uhrzeit, Datum und Wetter' },
  weather: { title: 'Wetter', icon: 'cloud-sun', sizes: ['s', 'm', 'w'], description: 'Aktuell und die nächsten Tage' },
  agenda: { title: 'Termine', icon: 'calendar', sizes: ['m', 't', 'l', 'xl', 'w'], description: 'Heute und demnächst' },
  tasks: { title: 'Aufgaben', icon: 'check-circle', sizes: ['m', 't', 'l', 'xl', 's'], description: 'Fällig, überfällig, offen' },
  waste: { title: 'Müll', icon: 'trash-2', sizes: ['s', 'm', 'w'], description: 'Nächste Abholung' },
  shopping: { title: 'Einkauf', icon: 'shopping-cart', sizes: ['s', 'm', 't', 'w', 'l'], description: 'Offene Produkte, Schnelleingabe' },
  meals: { title: 'Essen', icon: 'utensils', sizes: ['s', 'm', 'w', 'l'], description: 'Heute und die nächsten Tage' },
  stars: { title: 'Gute Nudel Board', icon: 'star', sizes: ['s', 'm', 'w'], description: 'Sterne beider Personen' },
  office: { title: 'Haushaltsbüro', icon: 'stamp', sizes: ['s', 'm', 't', 'w'], description: 'Offene Anträge und Reparaturen' },
  pins: { title: 'Pinnwand', icon: 'sticky-note', sizes: ['m', 't', 'w', 'l', 'xl'], description: 'Notizen und Fotos' },
  countdowns: { title: 'Countdowns', icon: 'party-popper', sizes: ['s', 'm', 'w'], description: 'Geburtstage, Urlaub, Jahrestage' },
  finance: { title: 'Finanzen', icon: 'wallet', sizes: ['s', 'm', 'w', 'l'], description: 'Saldo, Monat, Budgets', sensitive: true },
  budget: { title: 'Budget', icon: 'pie', sizes: ['s', 'm', 'w', 'l'], description: 'Was diesen Monat noch übrig ist', sensitive: true },
  rules: { title: 'Regeln', icon: 'scale', sizes: ['m', 's', 't', 'w', 'l'], description: 'Eure Regeln und offene Strafen' },
  goals: { title: 'Ziele', icon: 'target', sizes: ['m', 's', 't', 'w', 'l'], description: 'Ziele und Fortschritt' },
  smoke: { title: 'Rauchen', icon: 'cigarette', sizes: ['s', 'm', 'w'], description: 'Heute geraucht, mit einem Tipp eintragen' },
};

let seq = 0;
const wid = (type: WidgetType) => `${type}-${++seq}`;

export function defaultLayout(kind: 'wall' | 'phone'): DashboardLayout {
  seq = 0;
  if (kind === 'wall') {
    return {
      widgets: [
        { id: wid('clock'), type: 'clock', size: 'w' },
        { id: wid('waste'), type: 'waste', size: 's' },
        { id: wid('stars'), type: 'stars', size: 's' },
        { id: wid('agenda'), type: 'agenda', size: 't' },
        { id: wid('tasks'), type: 'tasks', size: 't' },
        { id: wid('shopping'), type: 'shopping', size: 'm' },
        { id: wid('office'), type: 'office', size: 'm' },
        { id: wid('meals'), type: 'meals', size: 's' },
        { id: wid('countdowns'), type: 'countdowns', size: 's' },
      ],
    };
  }
  return {
    widgets: [
      { id: wid('clock'), type: 'clock', size: 'w' },
      { id: wid('agenda'), type: 'agenda', size: 'l' },
      { id: wid('tasks'), type: 'tasks', size: 'l' },
      { id: wid('waste'), type: 'waste', size: 's' },
      { id: wid('stars'), type: 'stars', size: 's' },
      { id: wid('shopping'), type: 'shopping', size: 'w' },
      { id: wid('meals'), type: 'meals', size: 's' },
      { id: wid('office'), type: 'office', size: 's' },
      { id: wid('pins'), type: 'pins', size: 'l' },
    ],
  };
}

export function normalizeLayout(l: DashboardLayout | null | undefined, kind: 'wall' | 'phone'): DashboardLayout {
  if (!l || !Array.isArray(l.widgets)) return defaultLayout(kind);
  const seen = new Set<string>();
  const widgets = l.widgets.filter((w) => {
    if (!w || !WIDGETS[w.type] || seen.has(w.id)) return false;
    seen.add(w.id);
    return true;
  });
  for (const w of widgets) if (!WIDGETS[w.type].sizes.includes(w.size)) w.size = WIDGETS[w.type].sizes[0];
  return { widgets };
}
