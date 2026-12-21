/** Einkauf: Schnelleingabe zerlegen, Kategorie raten, Barcodes prüfen. */

export const UNITS = ['Stk', 'g', 'kg', 'ml', 'l', 'Pck', 'Dose', 'Fl', 'Bund', 'Becher', 'Glas', 'Beutel', 'Kiste'];

const UNIT_ALIASES: Record<string, string> = {
  stk: 'Stk',
  stück: 'Stk',
  st: 'Stk',
  x: 'Stk',
  g: 'g',
  gr: 'g',
  gramm: 'g',
  kg: 'kg',
  kilo: 'kg',
  ml: 'ml',
  l: 'l',
  liter: 'l',
  pck: 'Pck',
  pack: 'Pck',
  packung: 'Pck',
  päckchen: 'Pck',
  dose: 'Dose',
  dosen: 'Dose',
  fl: 'Fl',
  flasche: 'Fl',
  flaschen: 'Fl',
  bund: 'Bund',
  becher: 'Becher',
  glas: 'Glas',
  gläser: 'Glas',
  beutel: 'Beutel',
  kiste: 'Kiste',
  kasten: 'Kiste',
};

function num(s: string): number | null {
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n < 100000 ? n : null;
}

/** „2 l Milch“, „Milch 2l“, „3x Joghurt“, „500g Hack“, „Eier 10“ → { name, qty, unit } */
export function parseQuickInput(raw: string): { name: string; qty: number | null; unit: string | null } {
  const s = raw.trim().replace(/\s+/g, ' ');
  if (!s) return { name: '', qty: null, unit: null };
  const unitRe = Object.keys(UNIT_ALIASES)
    .sort((a, b) => b.length - a.length)
    .join('|');
  // Menge vorne: „2 l Milch“, „2l Milch“, „3x Joghurt“, „3 Joghurt“
  let m = s.match(new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*(${unitRe})?\\.?\\s+(.+)$`, 'i'));
  if (m) {
    const qty = num(m[1]);
    if (qty) return { name: cap(m[3]), qty, unit: m[2] ? UNIT_ALIASES[m[2].toLowerCase()] : null };
  }
  // Menge hinten: „Milch 2l“, „Milch 2 l“, „Eier 10“, „Joghurt x3“
  m = s.match(new RegExp(`^(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s*(${unitRe})?\\.?$`, 'i'));
  if (m) {
    const qty = num(m[2]);
    if (qty) return { name: cap(m[1]), qty, unit: m[3] ? UNIT_ALIASES[m[3].toLowerCase()] : null };
  }
  m = s.match(/^(.+?)\s+x\s?(\d+)$/i);
  if (m) return { name: cap(m[1]), qty: num(m[2]), unit: null };
  return { name: cap(s), qty: null, unit: null };
}

function cap(s: string) {
  const t = s.trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const KEYWORDS: Array<[string, string[]]> = [
  [
    'Obst & Gemüse',
    ['apfel', 'äpfel', 'banane', 'birne', 'tomate', 'gurke', 'salat', 'kartoffel', 'zwiebel', 'knoblauch', 'paprika', 'karotte', 'möhre', 'zitrone', 'limette', 'orange', 'mandarine', 'beeren', 'erdbeer', 'trauben', 'avocado', 'zucchini', 'brokkoli', 'blumenkohl', 'spinat', 'pilze', 'champignon', 'ingwer', 'kräuter', 'petersilie', 'basilikum', 'lauch', 'porree', 'mango', 'ananas', 'kiwi', 'rucola', 'radieschen', 'sellerie', 'kohl', 'aubergine', 'süßkartoffel', 'melone'],
  ],
  ['Brot & Backwaren', ['brot', 'brötchen', 'toast', 'baguette', 'croissant', 'brezel', 'laugen', 'knäcke', 'wraps', 'tortilla', 'kuchen']],
  [
    'Milch & Käse',
    ['milch', 'joghurt', 'jogurt', 'käse', 'butter', 'sahne', 'quark', 'schmand', 'frischkäse', 'mozzarella', 'parmesan', 'feta', 'gouda', 'skyr', 'kefir', 'buttermilch', 'creme fraiche', 'crème fraîche', 'mascarpone', 'eier', 'ei '],
  ],
  ['Fleisch & Fisch', ['hähnchen', 'huhn', 'hack', 'rind', 'schwein', 'wurst', 'schinken', 'salami', 'speck', 'lachs', 'fisch', 'thunfisch', 'garnelen', 'pute', 'steak', 'schnitzel', 'bratwurst', 'aufschnitt', 'filet']],
  ['Kühlregal', ['tofu', 'hummus', 'pesto', 'gnocchi', 'frische nudeln', 'teig', 'aufstrich', 'margarine']],
  ['Tiefkühl', ['tk ', 'tiefkühl', 'pizza', 'eis', 'pommes', 'erbsen', 'fischstäbchen', 'gefroren']],
  ['Vorrat & Konserven', ['nudeln', 'pasta', 'spaghetti', 'reis', 'linsen', 'bohnen', 'kichererbsen', 'dose', 'passierte', 'tomatenmark', 'brühe', 'müsli', 'haferflocken', 'cornflakes', 'öl', 'essig', 'senf', 'ketchup', 'mayo', 'marmelade', 'honig', 'nutella', 'erdnussbutter', 'kaffee', 'tee', 'kakao', 'couscous', 'mais', 'oliven']],
  ['Gewürze & Backen', ['mehl', 'zucker', 'salz', 'pfeffer', 'hefe', 'backpulver', 'vanille', 'zimt', 'paprikapulver', 'gewürz', 'oregano', 'curry', 'stärke', 'puderzucker', 'natron']],
  ['Süßes & Snacks', ['schokolade', 'schoko', 'chips', 'kekse', 'gummibär', 'bonbon', 'nüsse', 'cracker', 'popcorn', 'riegel', 'praline', 'flips', 'süßigkeit']],
  ['Getränke', ['wasser', 'saft', 'bier', 'wein', 'cola', 'limo', 'sprudel', 'schorle', 'sekt', 'eistee', 'mate', 'energy', 'smoothie', 'hafermilch', 'sojamilch']],
  ['Drogerie', ['zahnpasta', 'zahnbürste', 'shampoo', 'duschgel', 'deo', 'seife', 'creme', 'rasier', 'tampon', 'binden', 'wattepads', 'wattestäbchen', 'pflaster', 'taschentücher', 'sonnencreme', 'haargel', 'lotion', 'windeln']],
  ['Haushalt', ['toilettenpapier', 'klopapier', 'küchenrolle', 'spülmittel', 'spültabs', 'waschmittel', 'weichspüler', 'müllbeutel', 'schwamm', 'putzmittel', 'reiniger', 'alufolie', 'frischhaltefolie', 'backpapier', 'batterien', 'glühbirne', 'kerzen', 'servietten', 'entkalker', 'gefrierbeutel']],
  ['Tier', ['katzenfutter', 'hundefutter', 'katzenstreu', 'leckerli', 'futter']],
];

/** Kategorie aus dem Produktnamen raten; null wenn unklar. */
export function guessCategory(name: string): string | null {
  const n = ` ${name.toLowerCase()} `;
  for (const [cat, words] of KEYWORDS) if (words.some((w) => n.includes(w))) return cat;
  return null;
}

export function normalizeName(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Prüfziffer für EAN-8, EAN-13, UPC-A (12), GTIN-14 */
export function isValidGtin(code: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop()!;
  let sum = 0;
  digits.reverse().forEach((d, i) => (sum += d * (i % 2 === 0 ? 3 : 1)));
  return (10 - (sum % 10)) % 10 === check;
}

/** Barcode bereinigen (Scanner liefern teils Präfixe/Leerzeichen) */
export function cleanBarcode(raw: string): string | null {
  const s = raw.trim().replace(/\s+/g, '');
  if (/^\d{6,14}$/.test(s)) return s;
  if (/^[A-Za-z0-9-]{4,40}$/.test(s)) return s;
  return null;
}

export function formatQty(qty: number | null, unit: string | null): string {
  if (qty === null || qty === undefined) return unit ?? '';
  const q = Number.isInteger(qty) ? String(qty) : String(Math.round(qty * 100) / 100).replace('.', ',');
  if (!unit || unit === 'Stk') return unit === 'Stk' || qty !== 1 ? `${q}×` : '';
  return `${q} ${unit}`;
}

/**
 * Einkauf aufteilen: Kategorien bleiben in Laden-Reihenfolge, die erste Person bekommt den vorderen Block,
 * die zweite den Rest – so, dass beide ungefähr gleich viele Artikel haben (kurze Wege im Laden).
 */
export function autoSplit(groups: Array<[string, number]>, a: string, b: string): Record<string, string> {
  const total = groups.reduce((n, [, c]) => n + c, 0);
  const out: Record<string, string> = {};
  let acc = 0;
  let best = 0;
  let bestDiff = Infinity;
  // Schnittstelle suchen, an der beide Hälften am gleichsten sind
  for (let i = 0; i <= groups.length; i++) {
    const diff = Math.abs(total - 2 * acc);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
    if (i < groups.length) acc += groups[i][1];
  }
  groups.forEach(([cat], i) => (out[cat] = i < best ? a : b));
  return out;
}
