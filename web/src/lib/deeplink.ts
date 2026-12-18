/** Verknüpfungen in eine Seite: ?neu=1 öffnet direkt das Anlegen (z. B. aus dem Plus der Startseite). */
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

export function useNewParam(run: () => void) {
  const [params, setParams] = useSearchParams();
  const flag = params.get('neu');
  const fn = useRef(run);
  fn.current = run;
  useEffect(() => {
    if (!flag) return;
    // erst nach dem ersten Zeichnen, damit Eingabefelder schon da sind
    // (kein Abbrechen beim Aufräumen: das Entfernen von ?neu löst selbst ein erneutes Ausführen aus)
    window.setTimeout(() => fn.current(), 60);
    setParams(
      (p) => {
        p.delete('neu');
        return p;
      },
      { replace: true },
    );
  }, [flag, setParams]);
}
