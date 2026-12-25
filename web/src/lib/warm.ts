/**
 * Nach dem Start in Ruhe die Bereiche vorladen, die noch nicht im Zwischenspeicher sind: Der erste Besuch einer Seite zeigt dann gleich
 * Inhalt statt Platzhaltern. Schlüssel und Adressen müssen denen der Seiten entsprechen. Spicy wird nie vorgeladen.
 */
import { addDays, startOfWeek } from '@shared/dates';
import { isHidden } from '@shared/hide';
import type { ModuleKey } from '@shared/settings';
import type { Me } from '@shared/types';
import { get } from './api';
import { today } from './format';
import { qc } from './query';

export async function warmUp(me: Me) {
  if (me.kind !== 'user' || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const t = today();
  const wk = startOfWeek(t);
  const list: Array<[ModuleKey, readonly unknown[], string]> = [
    ['tasks', ['tasks'], '/api/tasks'],
    ['shopping', ['shopping'], '/api/shopping'],
    ['shopping', ['shopping', 'trip'], '/api/shopping/trip'],
    ['shopping', ['products', 'frequent'], '/api/products/frequent'],
    ['calendar', ['calendar', 'info'], '/api/calendar'],
    ['chat', ['chat', 'list'], '/api/chat?limit=80'],
    ['meals', ['meals', wk, addDays(wk, 6)], `/api/meals?from=${wk}&to=${addDays(wk, 6)}`],
    ['meals', ['dishes'], '/api/dishes'],
    ['waste', ['waste', t, 84], `/api/waste?from=${t}&to=${addDays(t, 84)}`],
    ['stars', ['stars', 'all', ''], '/api/stars'],
    ['board', ['pins'], '/api/pins'],
    ['board', ['countdowns'], '/api/countdowns'],
    ['rules', ['rules'], '/api/rules'],
    ['goals', ['goals'], '/api/goals'],
    ['smoke', ['smoke'], '/api/smoke'],
    ['office', ['cases'], '/api/cases'],
    ['office', ['forms'], '/api/forms'],
    ['office', ['documents'], '/api/documents'],
    ['finance', ['finance', 'categories'], '/api/finance/categories'],
    ['finance', ['finance', 'balance'], '/api/finance/balance'],
    ['finance', ['finance', 'analysis', 'month', t.slice(0, 7)], `/api/finance/analysis?period=month&at=${t.slice(0, 7)}`],
    ['finance', ['finance', 'tx', 'all', ''], '/api/finance/tx?limit=1000'],
  ];
  for (const [area, queryKey, url] of list) {
    if (document.visibilityState !== 'visible') return;
    if (isHidden(me.hidden, area) || qc.getQueryState(queryKey)?.data !== undefined) continue;
    // nacheinander: das Vorladen soll dem, was gerade angetippt wird, nicht im Weg stehen
    await qc.prefetchQuery({ queryKey, queryFn: ({ signal }) => get(url, { signal }) });
  }
}
