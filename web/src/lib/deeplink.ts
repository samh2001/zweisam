/** Verknüpfungen in eine Seite: ?neu=1 öffnet direkt das Anlegen (z. B. aus dem Plus der Startseite; anderer Wert = Art, etwa ?neu=scan), ?<key>=<id> einen Eintrag. */
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

export function useNewParam(run: (what: string) => void) {
  const [params, setParams] = useSearchParams();
  const flag = params.get('neu');
  const fn = useRef(run);
  fn.current = run;
  useEffect(() => {
    if (!flag) return;
    // erst nach dem ersten Zeichnen, damit Eingabefelder schon da sind
    // (kein Abbrechen beim Aufräumen: das Entfernen von ?neu löst selbst ein erneutes Ausführen aus)
    window.setTimeout(() => fn.current(flag), 60);
    setParams(
      (p) => {
        p.delete('neu');
        return p;
      },
      { replace: true },
    );
  }, [flag, setParams]);
}

/**
 * Verknüpfung aus Chat/Push: `?<key>=<id>` öffnet den Eintrag, sobald die Liste geladen ist;
 * danach wird der Parameter entfernt (Zurück öffnet ihn nicht erneut).
 */
export function useOpenParam<T extends { id: string }>(key: string, items: T[] | undefined, open: (item: T) => void) {
  const [params, setParams] = useSearchParams();
  const id = params.get(key);
  const fn = useRef(open);
  fn.current = open;
  useEffect(() => {
    if (!id || !items) return;
    const it = items.find((x) => x.id === id);
    if (it) fn.current(it);
    setParams(
      (p) => {
        p.delete(key);
        return p;
      },
      { replace: true },
    );
  }, [id, items, key, setParams]);
}
