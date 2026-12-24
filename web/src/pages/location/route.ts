/** Route eines Tages: Strecke, Halte und die Linien für die Karte */
import type { RoutePoint } from '@shared/types';
import { distanceM } from '@shared/geo';

export const STOP_MS = 10 * 60_000;
/** so lange ohne Meldung = unbekannter Weg (gestrichelt) */
const GAP_MS = 20 * 60_000;

export interface RouteView {
  meters: number;
  stops: RoutePoint[];
  legs: Array<{ from: RoutePoint; to: RoutePoint; gap: boolean }>;
}

const ms = (s: string) => Date.parse(s);

export function routeView(pts: RoutePoint[]): RouteView {
  const legs: RouteView['legs'] = [];
  let meters = 0;
  for (let i = 1; i < pts.length; i++) {
    const [from, to] = [pts[i - 1], pts[i]];
    meters += distanceM(from, to);
    legs.push({ from, to, gap: ms(to.at) - ms(from.until) > GAP_MS });
  }
  return { meters, legs, stops: pts.filter((p) => ms(p.until) - ms(p.at) >= STOP_MS) };
}
