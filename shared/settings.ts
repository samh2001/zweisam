/** Einstellungen (Haushalt, Wandgerät, Benachrichtigungen) mit sinnvollen Standardwerten. */
import type { HolidayShift } from './waste';

export type ModuleKey =
  | 'dashboard'
  | 'calendar'
  | 'tasks'
  | 'shopping'
  | 'waste'
  | 'meals'
  | 'stars'
  | 'rules'
  | 'goals'
  | 'smoke'
  | 'office'
  | 'finance'
  | 'board'
  | 'chat'
  | 'location'
  | 'spicy'
  | 'settings';

export const MODULES: Record<ModuleKey, { title: string; short: string; icon: string; path: string }> = {
  dashboard: { title: 'Übersicht', short: 'Übersicht', icon: 'layout-dashboard', path: '/' },
  calendar: { title: 'Kalender', short: 'Kalender', icon: 'calendar', path: '/kalender' },
  tasks: { title: 'Aufgaben', short: 'Aufgaben', icon: 'check-circle', path: '/aufgaben' },
  shopping: { title: 'Einkaufsliste', short: 'Einkauf', icon: 'shopping-cart', path: '/einkauf' },
  waste: { title: 'Müllkalender', short: 'Müll', icon: 'trash-2', path: '/muell' },
  meals: { title: 'Essensplanung', short: 'Essen', icon: 'utensils', path: '/essen' },
  stars: { title: 'Gute Nudel Board', short: 'Gute Nudel', icon: 'star', path: '/sterne' },
  rules: { title: 'Regeln', short: 'Regeln', icon: 'scale', path: '/regeln' },
  goals: { title: 'Ziele', short: 'Ziele', icon: 'target', path: '/ziele' },
  smoke: { title: 'Rauchen', short: 'Rauchen', icon: 'cigarette', path: '/rauchen' },
  office: { title: 'Büro & Finanzen', short: 'Büro', icon: 'stamp', path: '/buero' },
  finance: { title: 'Finanzen', short: 'Finanzen', icon: 'wallet', path: '/finanzen' },
  board: { title: 'Pinnwand', short: 'Pinnwand', icon: 'sticky-note', path: '/pinnwand' },
  chat: { title: 'Chat', short: 'Chat', icon: 'message-circle', path: '/chat' },
  location: { title: 'Wo seid ihr?', short: 'Standort', icon: 'map-pin', path: '/standort' },
  spicy: { title: 'Spicy', short: 'Spicy', icon: 'flame', path: '/spicy' },
  settings: { title: 'Einstellungen', short: 'Einstellungen', icon: 'settings', path: '/einstellungen' },
};

/** Spielerische Kennung je Bereich: Farbe (Symbole, Überschrift) und Emoji (Titelmarke) */
export const MODULE_LOOK: Record<ModuleKey, { emoji: string }> = {
  dashboard: { emoji: '🏡' },
  calendar: { emoji: '🗓️' },
  tasks: { emoji: '✅' },
  shopping: { emoji: '🛒' },
  waste: { emoji: '♻️' },
  meals: { emoji: '🍝' },
  stars: { emoji: '🍜' },
  rules: { emoji: '📜' },
  goals: { emoji: '🎯' },
  smoke: { emoji: '🚬' },
  office: { emoji: '📮' },
  finance: { emoji: '💶' },
  board: { emoji: '📌' },
  chat: { emoji: '💬' },
  location: { emoji: '📍' },
  spicy: { emoji: '🌶️' },
  settings: { emoji: '⚙️' },
};

export const MODULE_ORDER: ModuleKey[] = [
  'dashboard',
  'calendar',
  'tasks',
  'shopping',
  'waste',
  'meals',
  'stars',
  'rules',
  'goals',
  'smoke',
  'office',
  'finance',
  'board',
  'chat',
  'location',
  'spicy',
  'settings',
];

/** Gespeicherte Menü-Reihenfolge + neu hinzugekommene Bereiche (vor „Einstellungen“) */
export function fullOrder(order: ModuleKey[]): ModuleKey[] {
  const out = order.filter((k, i) => MODULES[k] && order.indexOf(k) === i);
  for (const k of MODULE_ORDER)
    if (!out.includes(k)) {
      const at = out.indexOf('settings');
      if (at >= 0) out.splice(at, 0, k);
      else out.push(k);
    }
  return out;
}

/** Standard der unteren Leiste (Handy): Übersicht + die vier wichtigsten Bereiche */
export const DEFAULT_BAR: ModuleKey[] = ['dashboard', 'calendar', 'chat', 'shopping', 'meals'];
export const BAR_MAX = 5;

/** Untere Leiste: eigene Auswahl der Person oder Standard (Haushalts-Hervorhebung zuerst), nur aktive Bereiche */
export function bottomBar(enabled: ModuleKey[], own: ModuleKey[] | null | undefined, highlight: ModuleKey[] = []): ModuleKey[] {
  const ok = (k: ModuleKey) => enabled.includes(k);
  if (own && own.length) {
    const l = [...new Set(own)].filter(ok).slice(0, BAR_MAX);
    if (l.length) return l;
  }
  const rest = enabled.filter((k) => k !== 'settings');
  return [...new Set(['dashboard' as ModuleKey, ...highlight, ...DEFAULT_BAR, ...rest])].filter(ok).slice(0, BAR_MAX);
}

export type Palette = 'salbei' | 'ozean' | 'pfirsich' | 'lavendel' | 'graphit' | 'beere' | 'rose' | 'mint' | 'himmel' | 'flieder' | 'aprikose' | 'sand';

/** Pastell-Farbwelten (zusätzlich, ersetzen nichts) */
export const PASTEL_PALETTES: Palette[] = ['rose', 'mint', 'himmel', 'flieder', 'aprikose', 'sand'];

export const PALETTES: Record<Palette, { name: string; accent: string; accentDark: string; tint: string; tintDark: string }> = {
  salbei: { name: 'Salbei', accent: '#2f7d68', accentDark: '#5fbf9f', tint: '#f3f5f1', tintDark: '#14171a' },
  ozean: { name: 'Ozean', accent: '#2f63c9', accentDark: '#7aa5f5', tint: '#f2f4f8', tintDark: '#12161d' },
  pfirsich: { name: 'Pfirsich', accent: '#d0603e', accentDark: '#f2966f', tint: '#f8f4f0', tintDark: '#1a1614' },
  lavendel: { name: 'Lavendel', accent: '#6b55c4', accentDark: '#a996f2', tint: '#f5f3f9', tintDark: '#16141c' },
  graphit: { name: 'Graphit', accent: '#3b4250', accentDark: '#c4cad6', tint: '#f4f4f5', tintDark: '#131416' },
  beere: { name: 'Beere', accent: '#b03a6a', accentDark: '#ec86ad', tint: '#f8f3f5', tintDark: '#1a1418' },
  rose: { name: 'Rosé', accent: '#efb3c3', accentDark: '#f2c2cf', tint: '#fbf5f6', tintDark: '#1a1517' },
  mint: { name: 'Mint', accent: '#9fd9c2', accentDark: '#a8dcc8', tint: '#f3f8f5', tintDark: '#131816' },
  himmel: { name: 'Himmel', accent: '#a8c8f0', accentDark: '#b3cdf2', tint: '#f3f6fa', tintDark: '#13161b' },
  flieder: { name: 'Flieder', accent: '#c8b8ef', accentDark: '#cfc2f2', tint: '#f6f4fa', tintDark: '#16141b' },
  aprikose: { name: 'Aprikose', accent: '#f6c39f', accentDark: '#f6c9a9', tint: '#fbf6f2', tintDark: '#1a1613' },
  sand: { name: 'Sand', accent: '#e3d3a8', accentDark: '#e6d8b2', tint: '#f8f6f0', tintDark: '#181713' },
};

export const BACKGROUNDS = ['plain', 'soft', 'dots', 'paper', 'grid', 'waves', 'aurora', 'sunset', 'stars', 'hearts', 'leaves', 'confetti'] as const;
export type Background = (typeof BACKGROUNDS)[number];
export const BACKGROUND_NAMES: Record<Background, string> = {
  plain: 'Schlicht',
  soft: 'Weich',
  dots: 'Punkte',
  paper: 'Papier',
  grid: 'Karo',
  waves: 'Wellen',
  aurora: 'Polarlicht',
  sunset: 'Abendrot',
  stars: 'Sterne',
  hearts: 'Herzen',
  leaves: 'Blätter',
  confetti: 'Konfetti',
};

export const FONT_KEYS = ['standard', 'rund', 'verspielt', 'klassisch', 'lesbar', 'neutral', 'geraet'] as const;
export type FontKey = (typeof FONT_KEYS)[number];
export const FONTS: Record<FontKey, { name: string; family: string }> = {
  standard: { name: 'Standard', family: "'Plus Jakarta Sans Variable'" },
  rund: { name: 'Rund', family: "'Nunito Variable'" },
  verspielt: { name: 'Verspielt', family: "'Quicksand Variable'" },
  klassisch: { name: 'Klassisch', family: "'Lora Variable', Georgia, serif" },
  lesbar: { name: 'Gut lesbar', family: "'Atkinson Hyperlegible'" },
  neutral: { name: 'Neutral', family: "'Inter Variable'" },
  geraet: { name: 'Wie am Gerät', family: 'system-ui' },
};

export interface DesignSettings {
  /** light, dark, system (Gerät) oder time (nach Uhrzeit) */
  theme: 'light' | 'dark' | 'system' | 'time';
  darkFrom: string;
  darkTo: string;
  palette: Palette;
  /** eigene Akzentfarbe statt Farbwelt */
  accent: string | null;
  background: Background;
  cardStyle: 'soft' | 'flat' | 'outline';
  fontScale: number;
  /** Schriftart (fehlt bei älteren Einstellungen → Standard) */
  font?: FontKey;
  density: 'compact' | 'normal' | 'comfy';
  animations: 'full' | 'reduced' | 'off';
  sounds: boolean;
}

export interface StarMilestone {
  at: number;
  label: string;
}
/** Zwischenziele aufsteigend, doppelte Zahlen zusammengefasst */
export function sortMilestones(ms: StarMilestone[]): StarMilestone[] {
  const seen = new Set<number>();
  return [...ms].sort((a, b) => a.at - b.at).filter((m) => (seen.has(m.at) ? false : (seen.add(m.at), true)));
}

export interface HouseholdSettings {
  name: string;
  timezone: string;
  location: { name: string; lat: number; lon: number } | null;
  weatherEnabled: boolean;
  design: DesignSettings;
  nav: { order: ModuleKey[]; highlight: ModuleKey[] };
  tasks: { categories: string[] };
  shopping: {
    categories: string[];
    /** Was passiert, wenn ein Produkt gescannt wird, das schon offen auf der Liste steht */
    scanRule: 'increment' | 'ignore' | 'separate';
    /** Online-Produktdatenbank (Open Food Facts) für unbekannte Barcodes */
    productLookup: boolean;
  };
  waste: { shift: HolidayShift; reminderTimes: { eve: string; day: string } };
  meals: { slots: Array<'breakfast' | 'lunch' | 'dinner'>; useSlots: boolean };
  stars: {
    boardStyle: 'cork' | 'felt' | 'chalk' | 'linen' | 'night';
    starColor: 'gold' | 'rose' | 'silver' | 'rainbow';
    monthlyGoal: number | null;
    quickReasons: string[];
    confetti: boolean;
    sound: boolean;
    /** Lobmeldungen dürfen einen Stern auslösen */
    praiseStars: boolean;
    /** Zwischenziele („Zwischenlinien“) auf dem Board, z. B. 10 Sterne → Wunsch frei */
    milestones: StarMilestone[];
    /** Zählen je Monat oder über alle Zeit */
    milestoneScope: 'month' | 'total';
  };
  finance: {
    categoriesSeeded: boolean;
    /** Gewichtung „gemeinsam“ (Standard gleich) – uid → Gewicht */
    jointWeights: Record<string, number> | null;
    defaultSplit: 'equal' | 'percent';
    defaultPercent: Record<string, number> | null;
  };
  receipts: { engine: 'local' | 'claude' | 'openai' | 'off' };
  documents: { enabled: boolean };
  /** Kategorien für Termine (Farbe + Symbol), z. B. Arbeit, Arzt, Familie */
  calendar: { categories: EventCategory[] };
  /** Automatische Sicherungen */
  backup: BackupSettings;
}

export interface EventCategory {
  id: string;
  name: string;
  color: string;
  icon: string;
}

export interface BackupSettings {
  /** automatisch sichern */
  auto: boolean;
  /** Häufigkeit der Datenbank-Sicherung */
  every: 'daily' | 'twice' | 'weekly';
  /** Uhrzeit (Haushaltszeitzone); bei „zweimal täglich“ zusätzlich 12 Stunden später */
  time: string;
  /** Aufbewahrung in Tagen (die letzten 3 bleiben immer) */
  keepDays: number;
  /** Vollständige Sicherung mit Fotos/Belegen/Dokumenten (ZIP) */
  withFiles: 'off' | 'weekly' | 'monthly';
  /** Kopie auf einen anderen Speicher (WebDAV, z. B. Nextcloud oder Hetzner Storage Box); Passwort liegt verschlüsselt separat */
  offsite: { enabled: boolean; url: string; user: string };
}

export const EVENT_CATEGORIES: EventCategory[] = [
  { id: 'arbeit', name: 'Arbeit', color: '#3d74c5', icon: 'briefcase' },
  { id: 'familie', name: 'Familie', color: '#d9468a', icon: 'heart' },
  { id: 'freunde', name: 'Freunde', color: '#d08a1c', icon: 'users' },
  { id: 'arzt', name: 'Arzt & Gesundheit', color: '#e8684a', icon: 'stethoscope' },
  { id: 'sport', name: 'Sport', color: '#2f9e6b', icon: 'dumbbell' },
  { id: 'urlaub', name: 'Urlaub & Ausflug', color: '#2f9fb8', icon: 'plane' },
  { id: 'feiern', name: 'Geburtstag & Feiern', color: '#9b59d0', icon: 'cake' },
  { id: 'haushalt', name: 'Haushalt & Termine', color: '#7c8581', icon: 'home' },
];

export function defaultDesign(): DesignSettings {
  return {
    theme: 'system',
    darkFrom: '20:30',
    darkTo: '06:30',
    palette: 'salbei',
    accent: null,
    background: 'soft',
    cardStyle: 'soft',
    fontScale: 1,
    font: 'standard',
    density: 'normal',
    animations: 'full',
    sounds: true,
  };
}

export const SHOPPING_CATEGORIES = [
  'Obst & Gemüse',
  'Brot & Backwaren',
  'Milch & Käse',
  'Fleisch & Fisch',
  'Kühlregal',
  'Tiefkühl',
  'Vorrat & Konserven',
  'Gewürze & Backen',
  'Süßes & Snacks',
  'Getränke',
  'Drogerie',
  'Haushalt',
  'Tier',
  'Sonstiges',
];

export const TASK_CATEGORIES = ['Küche', 'Bad', 'Wäsche', 'Putzen', 'Garten', 'Einkauf', 'Verwaltung', 'Reparatur', 'Sonstiges'];

export function defaultHousehold(): HouseholdSettings {
  return {
    name: 'Unser Zuhause',
    timezone: 'Europe/Berlin',
    location: null,
    weatherEnabled: false,
    design: defaultDesign(),
    nav: { order: [...MODULE_ORDER], highlight: [] },
    tasks: { categories: [...TASK_CATEGORIES] },
    shopping: { categories: [...SHOPPING_CATEGORIES], scanRule: 'increment', productLookup: true },
    waste: { shift: { enabled: false, state: null, mode: 'week' }, reminderTimes: { eve: '19:00', day: '06:30' } },
    meals: { slots: ['lunch', 'dinner'], useSlots: false },
    stars: {
      boardStyle: 'cork',
      starColor: 'gold',
      monthlyGoal: null,
      quickReasons: ['Abwasch gemacht', 'Lieb gewesen', 'Gekocht', 'Aufgeräumt', 'Einkauf erledigt', 'Mitgedacht'],
      confetti: true,
      sound: true,
      praiseStars: true,
      milestones: [
        { at: 10, label: 'Ein Wunsch frei' },
        { at: 20, label: 'Essen gehen – du suchst aus' },
      ],
      milestoneScope: 'month',
    },
    finance: { categoriesSeeded: false, jointWeights: null, defaultSplit: 'equal', defaultPercent: null },
    receipts: { engine: 'local' },
    documents: { enabled: true },
    calendar: { categories: EVENT_CATEGORIES.map((c) => ({ ...c })) },
    backup: { auto: true, every: 'daily', time: '03:30', keepDays: 14, withFiles: 'weekly', offsite: { enabled: false, url: '', user: '' } },
  };
}

// ---------------------------------------------------------------- Wandgerät

export interface WallSettings {
  name: string;
  /** Private Inhalte am Wandtablet: verbergen, nur als „Beschäftigt“ oder anzeigen */
  privateVisibility: 'hide' | 'busy' | 'show';
  /** Finanzbeträge am Wandtablet sichtbar */
  financeAmounts: boolean;
  /** Welche Aktionen eine PIN der handelnden Person verlangen */
  pinFor: { finance: boolean; settings: boolean; private: boolean; delete: boolean };
  scanner: {
    enabled: boolean;
    hid: boolean;
    camera: boolean;
    cameraId: string | null;
    /** ms zwischen zwei Kamerabildern */
    interval: number;
    /** Sekunden, die ein Code verschwunden sein muss, bevor er erneut zählt */
    cooldown: number;
    sound: boolean;
  };
  night: { enabled: boolean; from: string; to: string; dim: number };
  wakeLock: boolean;
  /** nach x Minuten ohne Bedienung zurück zur Übersicht (0 = aus) */
  idleReturnMinutes: number;
  /** nach x Sekunden ohne Bedienung wieder „Haushalt“ statt Person */
  personTimeoutSec: number;
  modules: Partial<Record<ModuleKey, boolean>>;
}

export function defaultWall(): WallSettings {
  return {
    name: 'Wandtablet',
    privateVisibility: 'busy',
    financeAmounts: false,
    pinFor: { finance: true, settings: true, private: true, delete: false },
    scanner: { enabled: true, hid: true, camera: false, cameraId: null, interval: 350, cooldown: 3, sound: true },
    night: { enabled: false, from: '22:30', to: '06:00', dim: 0.35 },
    wakeLock: true,
    idleReturnMinutes: 5,
    personTimeoutSec: 90,
    modules: {},
  };
}

// ---------------------------------------------------------------- Benachrichtigungen

export type NotifType = 'calendar' | 'waste' | 'task' | 'case' | 'case_reminder' | 'star' | 'finance' | 'board' | 'shopping' | 'assigned' | 'partner_event' | 'chat' | 'partner' | 'location' | 'nudge' | 'rule' | 'goal' | 'smoke' | 'security';

export const NOTIF_TYPES: Record<NotifType, { label: string; hint: string; lead?: boolean; repeat?: boolean }> = {
  calendar: { label: 'Termine', hint: 'Erinnerung vor Terminbeginn', lead: true },
  waste: { label: 'Müllabholung', hint: 'Am Vorabend und/oder am Abholtag' },
  task: { label: 'Aufgaben', hint: 'Bei Fälligkeit, auf Wunsch wiederholt bis erledigt', lead: true, repeat: true },
  case: { label: 'Neue Anträge & Formulare', hint: 'Sobald dir jemand etwas einreicht' },
  case_reminder: { label: 'Offene Anträge', hint: 'Wiederkehrend nach Regel des Formulartyps' },
  star: { label: 'Gute Nudel Board', hint: 'Wenn du einen Stern bekommst' },
  finance: { label: 'Finanzen', hint: 'Fixkosten gebucht, Budget überschritten' },
  board: { label: 'Pinnwand', hint: 'Neue Notizen für dich' },
  shopping: { label: 'Einkaufsliste', hint: 'Wenn der andere etwas daraufsetzt (gesammelt)' },
  assigned: { label: 'Aufgabe für dich', hint: 'Wenn dir der andere eine Aufgabe gibt' },
  partner_event: { label: 'Neue Termine', hint: 'Wenn der andere einen gemeinsamen Termin einträgt' },
  chat: { label: 'Chat', hint: 'Neue Nachrichten (nicht, wenn der Chat gerade offen ist)' },
  partner: { label: 'Was der andere macht', hint: 'Erledigt, eingekauft, Essen geplant, Ausgaben, Müll (kurz gesammelt)' },
  location: { label: 'Standort', hint: 'Wenn der andere wissen möchte, wo du bist' },
  nudge: { label: 'Anstupsen & Anfragen', hint: 'Wenn der andere dich anstupst oder etwas fragt – vibriert mehrmals' },
  rule: { label: 'Regeln', hint: 'Neue Regel, Verstoß eingetragen, Strafe erledigt' },
  goal: { label: 'Ziele', hint: 'Regelmäßige Erinnerung an deine Ziele, neues Ziel, Ziel erreicht' },
  smoke: { label: 'Rauchen', hint: 'Neues Ziel des anderen, Ziel überschritten, Strafe erledigt' },
  security: { label: 'Anmeldungen', hint: 'Wenn sich ein neues Gerät mit deinem Konto anmeldet' },
};

export interface ChannelSet {
  app: boolean;
  push: boolean;
  whatsapp: boolean;
}

export interface TypePref {
  enabled: boolean;
  channels: ChannelSet;
  /** Vorlauf in Minuten (Termine, Aufgaben mit Uhrzeit) */
  leadMinutes?: number;
  /** Wiederholen alle x Stunden bis erledigt (Aufgaben); null = nicht */
  repeatHours?: number | null;
  /** höchstens so viele Wiederholungen */
  maxRepeats?: number;
}

export interface NotifyPrefs {
  types: Record<NotifType, TypePref>;
  quiet: { enabled: boolean; from: string; to: string };
  muteUntil: string | null;
  digest: {
    enabled: boolean;
    time: string;
    channels: ChannelSet;
    include: { calendar: boolean; waste: boolean; tasks: boolean; cases: boolean; meals: boolean };
  };
  /** Inhalte ohne sensible Details (Beträge, private Titel) */
  reduceSensitive: boolean;
  /** Sammelmeldung: gleichzeitig Anstehendes zusammenfassen (Push/WhatsApp) – verzögert nichts */
  bundle: boolean;
  timezone: string | null;
}

const ch = (app: boolean, push: boolean, whatsapp = false): ChannelSet => ({ app, push, whatsapp });

export function defaultNotifyPrefs(): NotifyPrefs {
  return {
    types: {
      calendar: { enabled: false, channels: ch(true, true), leadMinutes: 30 },
      waste: { enabled: true, channels: ch(true, true) },
      task: { enabled: true, channels: ch(true, true), leadMinutes: 0, repeatHours: null, maxRepeats: 5 },
      case: { enabled: true, channels: ch(true, true) },
      case_reminder: { enabled: true, channels: ch(true, true) },
      star: { enabled: true, channels: ch(true, true) },
      finance: { enabled: true, channels: ch(true, true) },
      board: { enabled: true, channels: ch(true, true) },
      shopping: { enabled: true, channels: ch(true, true) },
      assigned: { enabled: true, channels: ch(true, true) },
      partner_event: { enabled: true, channels: ch(true, true) },
      chat: { enabled: true, channels: ch(false, true) },
      partner: { enabled: true, channels: ch(true, true) },
      location: { enabled: true, channels: ch(true, true) },
      nudge: { enabled: true, channels: ch(true, true) },
      rule: { enabled: true, channels: ch(true, true) },
      goal: { enabled: true, channels: ch(true, true) },
      smoke: { enabled: true, channels: ch(true, true) },
      security: { enabled: true, channels: ch(true, true) },
    },
    // Ruhezeit ab Werk aus: Push soll immer sofort kommen (einschaltbar)
    quiet: { enabled: false, from: '22:00', to: '07:00' },
    muteUntil: null,
    digest: {
      enabled: false,
      time: '07:00',
      channels: ch(false, true, false),
      include: { calendar: true, waste: true, tasks: true, cases: true, meals: true },
    },
    reduceSensitive: false,
    bundle: false,
    timezone: null,
  };
}

/** Tiefes Zusammenführen gespeicherter Werte mit Standardwerten (neue Felder bekommen Defaults). */
export function mergeDefaults<T>(def: T, saved: unknown): T {
  if (saved === undefined || saved === null) return def;
  if (Array.isArray(def)) return (Array.isArray(saved) ? saved : def) as T;
  if (typeof def === 'object' && def !== null) {
    if (typeof saved !== 'object' || Array.isArray(saved)) return def;
    const out: Record<string, unknown> = { ...(def as Record<string, unknown>) };
    for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
      out[k] = k in out ? mergeDefaults(out[k], v) : v;
    }
    return out as T;
  }
  return (typeof saved === typeof def || def === null ? saved : def) as T;
}
