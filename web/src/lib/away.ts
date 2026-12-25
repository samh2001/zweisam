/**
 * Blätter (Pop-ups), die speichern und danach zugehen, verschwinden sofort; gespeichert wird im Hintergrund. Sie bleiben bis zur
 * Antwort unsichtbar eingebaut: Klappt es nicht, sind sie mit allen Eingaben wieder da.
 */
type Entry = { setAway(on: boolean): void; away: boolean };
const stack: Entry[] = [];

export function registerSheet(setAway: (on: boolean) => void): () => void {
  const e: Entry = { setAway, away: false };
  stack.push(e);
  return () => {
    const i = stack.indexOf(e);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** Oberstes Blatt (bzw. die obersten `count`) wegblenden; `back(true)` nach Erfolg (schließt dann der Aufrufer), `back(false)` holt es zurück */
export function sendTopAway(count = 1): (ok: boolean) => void {
  let gone: Entry[] = [];
  let over = false;
  // erst nach dem Zeichnen: eine eben bestätigte Rückfrage ist dann schon zu
  const t = window.setTimeout(() => {
    gone = stack.filter((x) => !x.away).slice(-count);
    for (const e of gone) {
      e.away = true;
      e.setAway(true);
    }
  }, 0);
  const show = () => {
    for (const e of gone) {
      if (!stack.includes(e)) continue;
      e.away = false;
      e.setAway(false);
    }
  };
  return (ok) => {
    if (over) return;
    over = true;
    window.clearTimeout(t);
    // Sicherheitsnetz: bleibt das Blatt wider Erwarten offen, wieder zeigen
    if (ok) window.setTimeout(show, 2500);
    else show();
  };
}
