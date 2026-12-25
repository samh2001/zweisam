/** Datenobjekte zwischen Server und Oberfläche. */
import type { QuickKey } from './quick';
import type { DateStr } from './dates';
import type { Rule } from './recurrence';
import type { DesignSettings, HouseholdSettings, ModuleKey, NotifyPrefs, WallSettings, NotifType } from './settings';
import type { Cents, SplitSpec, TxKind, TxItem } from './money';
import type { FormDef } from './forms';
import type { WasteException, WasteSchedule, WasteType, Pickup } from './waste';

export type Visibility = 'shared' | 'private';
/** Zuständigkeit: Benutzer-ID, 'both' = beide, null = niemand */
export type Assignee = string | 'both' | null;

export interface Person {
  id: string;
  username: string;
  name: string;
  color: string;
  accent: string;
  icon: string;
  emoji: string | null;
  avatar: string | null;
  role: 'owner' | 'member';
  hasPin: boolean;
  /** Darstellung nur für diese Person: nur Icons, gemischt oder Emojis */
  glyphs: Glyphs;
  /** eigene untere Leiste (Bereiche in Reihenfolge), null = Standard */
  navBar: ModuleKey[] | null;
  /** eigene Schnellaktionen im Plus der Übersicht, null = Standard */
  quick: QuickKey[] | null;
}

export type Glyphs = 'icons' | 'hybrid' | 'emoji';

export interface Features {
  google: boolean;
  whatsapp: boolean;
  push: boolean;
  receiptsClaude: boolean;
  receiptsOpenai: boolean;
  receiptsLocal: boolean;
  publicUrl: string;
}

export interface Me {
  kind: 'user' | 'wall';
  user: Person | null;
  device: { id: string; name: string; settings: WallSettings } | null;
  members: Person[];
  household: HouseholdSettings;
  /** eigenes Aussehen der angemeldeten Person (null = wie der Haushalt) */
  design: DesignSettings | null;
  /** Seite beim Öffnen der App (null = Übersicht) */
  startPage: ModuleKey | null;
  /** was die Person für sich ausgeblendet hat (Schlüssel aus shared/hide.ts) */
  hidden: string[];
  /** Zwei-Faktor-Anmeldung aktiv (nur persönliche App) */
  twoFactor: boolean;
  features: Features;
  /** Personen, die am Wandtablet gerade per PIN bestätigt sind */
  elevated: string[];
  version: string;
  serverTime: string;
}

export interface ActivityEntry {
  id: string;
  at: string;
  userId: string | null;
  entityType: string;
  entityId: string;
  action: string;
  summary: string;
  /** Nachweis beim Erledigen (Aufgaben) */
  proof?: { note: string | null; photo: string | null; file?: string } | null;
}

// ---------------------------------------------------------------- Aufgaben

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface TaskSeries {
  id: string;
  rule: Rule;
  /** 'schedule' = feste Termine, 'completion' = ab Erledigung */
  basis: 'schedule' | 'completion';
  rotation: string[] | null;
  active: boolean;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  category: string | null;
  priority: 0 | 1 | 2 | 3;
  dueDate: DateStr | null;
  dueTime: string | null;
  assignee: Assignee;
  visibility: Visibility;
  ownerId: string | null;
  photo: string | null;
  series: TaskSeries | null;
  status: 'open' | 'done';
  doneAt: string | null;
  doneBy: string | null;
  subtasks: Subtask[];
  remind: boolean;
  source: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  /** abgelehnt von der Person, der die Aufgabe gegeben wurde (wird beim Neuzuweisen gelöscht) */
  declined: { by: string; at: string; reason: string | null } | null;
  /** beim Abhaken verlangt: Foto bzw. kurze Notiz */
  needPhoto: boolean;
  needNote: boolean;
  /** Nachweis der letzten Erledigung (beim Wiederöffnen geleert, bleibt im Verlauf) */
  doneNote: string | null;
  donePhoto: string | null;
  /** Dokument zur Erledigung (PDF o. Ä.) */
  doneFile?: { id: string; name: string; mime: string } | null;
  /** gemeinsame Aufgabe: Teile, die schon abgehakt sind (Aufgabe bleibt offen, bis beide fertig sind) */
  doneParts?: Array<{ by: string; at: string }>;
  /** erst nach dieser Aufgabe dran (Hinweis, sobald sie erledigt ist) */
  after?: { id: string; title: string; done: boolean } | null;
  /** so oft schon aufgeschoben */
  postponed?: number;
}

// ---------------------------------------------------------------- Einkauf

export interface ShoppingItem {
  id: string;
  name: string;
  qty: number | null;
  unit: string | null;
  category: string;
  brand: string | null;
  note: string | null;
  image: string | null;
  productId: string | null;
  status: 'open' | 'done';
  doneAt: string | null;
  doneBy: string | null;
  addedBy: string | null;
  via: 'manual' | 'scan' | 'meal' | 'quick';
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface Product {
  id: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  category: string;
  unit: string | null;
  qty: number | null;
  image: string | null;
  source: 'off' | 'manual' | 'history';
  timesBought: number;
  lastBought: string | null;
}

export interface ScanResult {
  scanId: string;
  barcode: string;
  result: 'added' | 'incremented' | 'ignored' | 'unknown' | 'duplicate';
  item: ShoppingItem | null;
  product: Product | null;
  /** Hinweis zur Quelle bei Online-Treffer */
  source?: string;
}

/** Einkaufsmodus: zusammen (eine Liste) oder nach Kategorien aufgeteilt */
export interface ShoppingTrip {
  id: string;
  mode: 'together' | 'split';
  /** Kategorie → Person (nur beim Aufteilen) */
  split: Record<string, string>;
  startedBy: string | null;
  startedAt: string;
}

export interface UnknownScan {
  id: string;
  barcode: string;
  at: string;
  by: string | null;
  device: string | null;
}

// ---------------------------------------------------------------- Müll

export interface WasteTypeFull extends WasteType {
  responsible: { mode: 'none' | 'fixed' | 'rotate' | 'both'; userId: string | null; order: string[] };
  autoTask: boolean;
  reminders: { eve: boolean; day: boolean; custom: Array<{ daysBefore: number; time: string }> };
}

export interface WasteData {
  types: WasteTypeFull[];
  schedules: WasteSchedule[];
  exceptions: WasteException[];
  pickups: Array<Pickup & { responsible: Assignee; done: boolean; taskId: string | null }>;
}

// ---------------------------------------------------------------- Essen

export interface Ingredient {
  name: string;
  qty: number | null;
  unit: string | null;
  category?: string | null;
  /** z. B. „fein gehackt“ */
  note?: string | null;
}

export interface Dish {
  id: string;
  name: string;
  ingredients: Ingredient[];
  recipeUrl: string | null;
  photo: string | null;
  favorite: boolean;
  tags: string[];
  notes: string | null;
  /** Portionen, für die die Mengen gelten */
  servings: number;
  /** Zubereitungszeit in Minuten */
  prepMinutes: number | null;
  /** Zubereitungsschritte */
  steps: string[];
  lastPlanned: DateStr | null;
  timesPlanned: number;
  version: number;
}

export interface Meal {
  id: string;
  date: DateStr;
  slot: 'breakfast' | 'lunch' | 'dinner' | 'any';
  dishId: string | null;
  title: string;
  note: string | null;
  sort: number;
  /** Portionen für dieses Essen (null = wie im Rezept) */
  servings: number | null;
  /** Zutaten schon auf die Einkaufsliste gesetzt */
  shoppedAt: string | null;
  version: number;
}

// ---------------------------------------------------------------- Sterne

/** So lange bleibt der Standort-Verlauf (Route) gespeichert */
export const ROUTE_DAYS = 14;

/** Aufenthalt an einer Stelle: von `at` bis `until` */
export interface RoutePoint {
  lat: number;
  lon: number;
  at: string;
  until: string;
}

export type CallState = 'ringing' | 'active' | 'ended';
export type CallEnd = 'hangup' | 'declined' | 'missed' | 'cancelled' | 'lost' | 'elsewhere';

/** Anruf zwischen den beiden Personen. Bild und Ton laufen verschlüsselt von Gerät zu Gerät, der Server vermittelt nur. */
export interface CallInfo {
  id: string;
  from: string;
  to: string;
  video: boolean;
  state: CallState;
  end: CallEnd | null;
  /** Rolle dieses Geräts */
  role: 'caller' | 'callee';
}

export interface PersonLocation {
  userId: string;
  sharing: boolean;
  /** Route wird aufgezeichnet */
  history: boolean;
  /** sendet auch bei geschlossener App (OwnTracks), zuletzt um … (null = eingerichtet, noch nichts gekommen) */
  background: { lastAt: string | null } | null;
  /** letzte bekannte Position (nur eigene oder wenn die Person teilt) */
  position: { lat: number; lon: number; accuracy: number | null; battery: number | null; charging: boolean | null; at: string } | null;
}

export type ChatRefType = 'task' | 'event' | 'dish' | 'shopping' | 'list' | 'pin' | 'countdown' | 'doc' | 'case' | 'tx' | 'goal' | 'waste' | 'rule' | 'aim';

/** Verweis im Chat auf einen Eintrag der App – live aufgelöst für den Betrachter */
export interface ChatRef {
  type: ChatRefType;
  id: string;
  title: string;
  sub: string | null;
  /** open/done: Zustand; gone: gelöscht; hidden: privat (nur Titel zur Zeit des Teilens) */
  state: 'open' | 'done' | 'gone' | 'hidden';
  /** Aufgabe: von wem und wann erledigt (steht z. B. am verknüpften Termin) */
  done?: { by: string | null; at: string | null };
  link: string | null;
  color: string | null;
  image: string | null;
}

/** Rauchen: ein Eintrag je Zigarette/Joint */
export type SmokeKind = 'cig' | 'joint';
export interface Smoke {
  id: string;
  userId: string;
  kind: SmokeKind;
  at: string;
  /** Tag in Haushaltszeit */
  date: string;
}
export interface SmokeDay {
  userId: string;
  date: string;
  cig: number;
  joint: number;
}
export type SmokePeriod = 'day' | 'week' | 'month';
/** Ziel: höchstens `max` je Zeitraum (0 = rauchfrei), sonst Strafe */
export interface SmokeGoal {
  id: string;
  userId: string;
  kind: SmokeKind | 'all';
  max: number;
  period: SmokePeriod;
  penalty: string | null;
  startDate: string;
  /** im laufenden Zeitraum */
  used: number;
  /** so viele abgeschlossene Zeiträume in Folge eingehalten */
  streak: number;
}
export interface SmokeFine {
  id: string;
  goalId: string;
  userId: string;
  /** erster Tag des Zeitraums */
  periodStart: string;
  period: SmokePeriod;
  penalty: string;
  settledAt: string | null;
}
export interface SmokeData {
  /** Tagessummen der letzten 13 Monate (nur Tage mit Einträgen) */
  days: SmokeDay[];
  /** letzte Einträge, neueste zuerst */
  recent: Smoke[];
  /** letzter Eintrag je Person und erster überhaupt (für Durchschnitt und rauchfreie Tage) */
  last: Record<string, string>;
  first: Record<string, string>;
  goals: SmokeGoal[];
  fines: SmokeFine[];
}

/** Papierkorb: Arten gelöschter Einträge */
export type TrashType = 'task' | 'event' | 'dish' | 'shopping' | 'pin' | 'countdown' | 'doc' | 'case' | 'tx' | 'receipt' | 'rule' | 'aim';

/** Gelöschter Eintrag im Papierkorb (wiederherstellbar bis zum endgültigen Aufräumen) */
export interface TrashItem {
  type: TrashType;
  id: string;
  title: string;
  /** Zusatz: Datum, Betrag … */
  sub: string | null;
  deletedAt: string;
  area: ModuleKey;
}

/** Verknüpfung eines Eintrags mit einem anderen (aufgelöst für die betrachtende Person) */
export interface LinkItem {
  /** ID der Verknüpfung (zum Lösen) */
  id: string;
  ref: ChatRef;
}

export interface ChatPoll {
  question: string;
  options: string[];
  /** Person → gewählte Option (Index) */
  votes: Record<string, number>;
  closedAt: string | null;
}

export interface ChatMessage {
  id: string;
  from: string;
  kind: 'text' | 'image' | 'video' | 'drawing' | 'audio' | 'ref' | 'poll' | 'location' | 'spicy';
  text: string | null;
  file: { id: string; mime: string; size: number } | null;
  replyTo: string | null;
  /** Person → Emoji */
  reactions: Record<string, string>;
  ref: ChatRef | null;
  poll: ChatPoll | null;
  location: { lat: number; lon: number; accuracy: number | null } | null;
  /** Inhalt aus dem Spicy-Tresor (nur ein Verweis – öffnen geht nur mit PIN); gone = gelöscht */
  spicy: { id: string; gone: boolean } | null;
  /** Sprachnachricht: Länge in Sekunden */
  duration: number | null;
  pinnedAt: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
}

export interface Star {
  id: string;
  fromUser: string | null;
  toUser: string;
  reason: string | null;
  message: string | null;
  givenAt: string;
  date: DateStr;
  source: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeNote: string | null;
}

// ---------------------------------------------------------------- Haushaltsbüro

export interface FormType {
  id: string;
  key: string | null;
  version: number;
  active: boolean;
  def: FormDef;
  sort: number;
  caseCount: number;
}

export interface CaseComment {
  id: string;
  userId: string | null;
  text: string;
  files: string[];
  at: string;
}

export interface Case {
  id: string;
  number: number;
  typeId: string;
  typeVersion: number;
  def: FormDef;
  title: string;
  data: Record<string, unknown>;
  fromUser: string | null;
  to: string | 'both';
  assignee: string | null;
  status: string;
  statusKind: 'open' | 'progress' | 'closed';
  deadline: DateStr | null;
  reminder: { enabled: boolean; intervalHours: number; pausedUntil: string | null; nextAt: string | null; count: number; maxCount: number };
  starId: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  comments: CaseComment[];
  version: number;
}

// ---------------------------------------------------------------- Finanzen

export interface FinCategory {
  id: string;
  name: string;
  color: string;
  icon: string;
  kind: 'expense' | 'income';
  budget: Cents | null;
  active: boolean;
  sort: number;
}

export interface Tx {
  id: string;
  kind: TxKind;
  date: DateStr;
  amount: Cents;
  categoryId: string | null;
  description: string;
  merchant: string | null;
  paid: Record<string, Cents>;
  shares: Record<string, Cents>;
  split: SplitSpec;
  receiptId: string | null;
  recurringId: string | null;
  refundOf: string | null;
  status: 'active' | 'cancelled';
  visibility: Visibility;
  ownerId: string | null;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** Auswertung eines Zeitraums (Monat oder Jahr): was kam rein, was ging raus */
export interface FinAnalysis {
  period: 'month' | 'year';
  key: string;
  from: DateStr;
  to: DateStr;
  income: Cents;
  expense: Cents;
  /** Einnahmen − Ausgaben */
  balance: Cents;
  /** Anteil der Einnahmen, der übrig bleibt (0–1), null ohne Einnahmen */
  savingsRate: number | null;
  prev: { key: string; income: Cents; expense: Cents; balance: Cents };
  /** Ausgaben aus Fixkosten (wiederkehrend) bzw. alles andere */
  fixed: Cents;
  variable: Cents;
  expenseByCategory: Array<{ id: string | null; amount: Cents; prev: Cents; count: number }>;
  incomeByCategory: Array<{ id: string | null; amount: Cents; count: number }>;
  /** Monate: im Monatsmodus die letzten 12 bis einschließlich dieses Monats, im Jahresmodus Jan–Dez */
  trend: Array<{ key: string; income: Cents; expense: Cents }>;
  largest: Tx[];
  /** Schnitt der Ausgaben der 6 Monate davor (nur Monat) */
  avgExpense: Cents | null;
  /** Hochrechnung bis Monatsende (nur laufender Monat) */
  projected: Cents | null;
  /** Tage im Zeitraum bisher / gesamt */
  daysElapsed: number;
  daysTotal: number;
}

export interface Receipt {
  id: string;
  file: string;
  mime: string;
  status: 'new' | 'recognized' | 'booked';
  merchant: string | null;
  date: DateStr | null;
  total: Cents | null;
  ocr: ReceiptOcr | null;
  txId: string | null;
  uploadedBy: string | null;
  createdAt: string;
  duplicateOf: string | null;
}

export interface OcrValue<T> {
  value: T | null;
  /** 'high' sicher, 'low' unsicher – Oberfläche markiert unsichere Werte */
  confidence: 'high' | 'low';
}

export interface ReceiptOcr {
  engine: 'local' | 'claude' | 'openai' | 'pdf-text';
  merchant: OcrValue<string>;
  date: OcrValue<DateStr>;
  total: OcrValue<Cents>;
  /** Summenzeile klar gelesen, auch wenn die einzelnen Positionen nicht aufgehen (reicht zum Buchen im Hintergrund) */
  totalClear?: boolean;
  items: Array<{ name: string; amount: Cents; qty: number | null; kind: TxItem['kind']; uncertain: boolean }>;
  warnings: string[];
  rawText?: string;
}

export interface Recurring {
  id: string;
  name: string;
  amount: Cents;
  categoryId: string | null;
  kind: 'expense' | 'income';
  rule: Rule;
  paid: Record<string, Cents> | null;
  payer: string | null;
  split: SplitSpec;
  nextDate: DateStr | null;
  active: boolean;
  note: string | null;
}

export interface Goal {
  id: string;
  name: string;
  target: Cents;
  saved: Cents;
  color: string;
  icon: string;
  deadline: DateStr | null;
  archived: boolean;
}

// ---------------------------------------------------------------- Pinnwand

export interface Pin {
  id: string;
  text: string;
  color: string;
  photo: string | null;
  pinned: boolean;
  expiresAt: DateStr | null;
  authorId: string | null;
  forUser: string | null;
  createdAt: string;
  version: number;
  /** verknüpfte Einträge (z. B. der Termin dazu) */
  links?: ChatRef[];
}

export interface Countdown {
  id: string;
  title: string;
  date: DateStr;
  kind: 'birthday' | 'anniversary' | 'vacation' | 'custom';
  yearly: boolean;
  icon: string;
  color: string;
  personId: string | null;
}

export interface DocumentItem {
  id: string;
  title: string;
  category: string;
  file: string;
  mime: string;
  size: number;
  visibility: Visibility;
  ownerId: string | null;
  note: string | null;
  validUntil: DateStr | null;
  createdAt: string;
}

// ---------------------------------------------------------------- Kalender

export interface CalendarInfo {
  id: string;
  /** 'local' oder Google-Kalender-ID */
  source: 'local' | 'google';
  ownerId: string | null;
  name: string;
  color: string;
  accessRole: 'owner' | 'writer' | 'reader' | 'freeBusyReader';
  selected: boolean;
  partnerVisibility: 'full' | 'busy' | 'hidden';
  partnerCanEdit: boolean;
  isDefault: boolean;
  writable: boolean;
}

export interface CalendarAccount {
  userId: string;
  email: string | null;
  status: 'ok' | 'reauth' | 'error';
  error: string | null;
  lastSync: string | null;
}

export interface CalEvent {
  /** eindeutige ID in der App */
  key: string;
  calendarId: string;
  source: 'local' | 'google';
  ownerId: string | null;
  /** Personen, denen der Termin zugeordnet ist (Farbe) – bei doppelten gemeinsamen Terminen beide */
  persons: string[];
  title: string;
  location: string | null;
  description: string | null;
  allDay: boolean;
  /** UTC-ISO bei Zeitterminen; bei Ganztag Datum */
  start: string;
  end: string;
  recurring: boolean;
  seriesId: string | null;
  rule: Rule | null;
  reminders: number[] | null;
  /** nur „Beschäftigt“ sichtbar */
  busyOnly: boolean;
  private: boolean;
  writable: boolean;
  htmlLink: string | null;
  responsible: string | 'both' | null;
  /** eigene Farbe des Termins (sonst Kategorie-, Kalender- bzw. Personenfarbe) */
  color: string | null;
  /** Kategorie (ID aus den Haushaltseinstellungen) */
  category: string | null;
  /** Foto zum Termin (Einladung, Zettel …) */
  photo?: string | null;
  /** wer den Termin angelegt hat: Person im Haushalt (userId) oder nur ein Name aus Google */
  creator?: { userId: string | null; name: string | null; at: string | null } | null;
}

// ---------------------------------------------------------------- Benachrichtigungen

export interface NotificationItem {
  id: string;
  type: NotifType | 'digest' | 'system';
  title: string;
  body: string;
  link: string | null;
  createdAt: string;
  readAt: string | null;
  deliveries: Array<{ channel: 'push' | 'whatsapp'; status: string; error: string | null; updatedAt: string }>;
}

export type { NotifyPrefs, WallSettings, HouseholdSettings };

/** Anstupsen (mit Grund) oder Anfrage (Antwort Ja/Später/Nein) an die andere Person */
export type NudgeKind = 'nudge' | 'request';
export type NudgeAnswer = 'yes' | 'later' | 'no' | 'seen';
export interface Nudge {
  id: string;
  from: string;
  to: string;
  kind: NudgeKind;
  emoji: string | null;
  text: string;
  answer: NudgeAnswer | null;
  createdAt: string;
  answeredAt: string | null;
}

// ---------------------------------------------------------------- Regeln

export interface HouseRule {
  id: string;
  title: string;
  note: string | null;
  icon: string;
  color: string;
  /** für wen: Person oder beide */
  who: string | 'both';
  /** was passiert, wenn man sich nicht daran hält */
  penalty: string | null;
  active: boolean;
  /** Eingehalten je Person: Anzahl Tage und zuletzt */
  kept: Record<string, { n: number; last: DateStr }>;
  createdBy: string | null;
  createdAt: string;
}

/** Eingetragener Verstoß; die Strafe ist der Stand zum Zeitpunkt des Verstoßes */
export interface RuleBreak {
  id: string;
  ruleId: string;
  ruleTitle: string;
  userId: string;
  date: string;
  note: string | null;
  penalty: string | null;
  /** Strafe erledigt */
  settledAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------- Ziele

export type GoalRemind = 'off' | 'daily' | 'weekly' | 'monthly';
/** Wie oft ein Ziel beim Öffnen der App aufpoppt (je Person) */
export type GoalPopup = 'off' | 'daily' | 'often' | 'always';

export interface LifeGoal {
  id: string;
  title: string;
  note: string | null;
  icon: string;
  color: string;
  who: string | 'both';
  /** bis wann (optional) */
  until: string | null;
  /** zählbares Ziel (z. B. 12 Bücher), sonst null = nur erreicht/nicht erreicht */
  target: number | null;
  unit: string | null;
  value: number;
  remind: GoalRemind;
  remindTime: string;
  /** Wochentag 1–7 (wöchentlich) bzw. Tag im Monat 1–28 (monatlich) */
  remindDay: number;
  /** beim Öffnen der App aufpoppen */
  popup: boolean;
  doneAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------- Spicy (Tresor): alles mit „Box“ ist auf dem Handy verschlüsselt
export interface SpicyState {
  exists: boolean;
  /** verschlüsselter Prüftext: passt der Code zu diesem Tresor? */
  checkBox: string | null;
}
/** Kategorien, nur verschlüsselt; rev zählt bei jeder Änderung hoch */
export interface SpicyCats {
  box: string | null;
  rev: number;
}
export interface SpicyItem {
  id: string;
  by: string;
  size: number;
  metaBox: string;
  thumbBox: string | null;
  createdAt: string;
}
export interface SpicyWish {
  id: string;
  by: string;
  bodyBox: string;
  replyBox: string | null;
  doneAt: string | null;
  createdAt: string;
}
