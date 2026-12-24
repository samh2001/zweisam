/**
 * „Gerade nicht stören“: solange etwas offen ist, das ein Neuladen vernichten würde (Kamera offen, Foto lädt hoch),
 * wird das automatische Neuladen nach einem Server-Update aufgeschoben (`sync.ts`) und kein Ziel-Popup gezeigt.
 */
const held = new Map<string, number>();

export function hold(key: string, maxMs = 10 * 60_000) {
  held.set(key, Date.now() + maxMs);
}
export function release(key: string) {
  held.delete(key);
}
export function isHeld(): boolean {
  for (const [k, until] of held) if (until < Date.now()) held.delete(k);
  return held.size > 0;
}
