/**
 * Beleg einscannen von überall (`scanReceipt()`, Datei/PDF: `scanReceipt('file')`). Sitzt einmal im Rahmen der App, damit Foto und
 * Fenster Seitenwechsel und Neuverbinden überstehen. Das Fenster kommt sofort nach dem Foto, Hochladen und Erkennen laufen darin weiter.
 * Schließen fragt: abbrechen (Beleg weg) oder im Hintergrund hinzufügen (`/auto` am Server).
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { hold, release } from '../lib/hold';
import { useHidden } from '../lib/hidden';
import { useSession } from '../lib/session';

const load = () => import('../pages/finance/ReceiptScanSheet');
const ScanSheet = lazy(load);

let pick: ((from: 'camera' | 'file') => void) | null = null;
/** Muss direkt aus einem Tipp heraus aufgerufen werden (sonst öffnet der Browser keine Kamera) */
export function scanReceipt(from: 'camera' | 'file' = 'camera') {
  pick?.(from);
}

/** Darf hier ein Beleg eingescannt werden? (nicht am Wandtablet, nicht ausgeblendet) */
export function useCanScanReceipt(modules: readonly string[]): boolean {
  const { isWall } = useSession();
  const hidden = useHidden();
  return !isWall && (modules.includes('office') || modules.includes('finance')) && !hidden('office.finance') && !hidden('finance.receipts');
}

export function ReceiptScanHost() {
  const cam = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [scan, setScan] = useState<{ key: number; file: File } | null>(null);
  useEffect(() => {
    pick = (from) => {
      hold('receipt-pick');
      // Programmteil schon laden, während die Kamera offen ist
      void load().catch(() => undefined);
      (from === 'camera' ? cam : file).current?.click();
    };
    const off = () => release('receipt-pick');
    const els = [cam.current, file.current];
    els.forEach((e) => e?.addEventListener('cancel', off));
    return () => {
      pick = null;
      els.forEach((e) => e?.removeEventListener('cancel', off));
    };
  }, []);
  const picked = (el: HTMLInputElement) => {
    const f = el.files?.[0];
    el.value = '';
    if (f) setScan({ key: Date.now(), file: f });
    else release('receipt-pick');
  };
  const close = useCallback(() => {
    setScan(null);
    release('receipt-pick');
  }, []);
  return (
    <>
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden aria-hidden="true" onChange={(e) => picked(e.target)} />
      <input ref={file} type="file" accept="image/*,application/pdf" hidden aria-hidden="true" onChange={(e) => picked(e.target)} />
      {scan && (
        <Suspense fallback={null}>
          <ScanSheet key={scan.key} file={scan.file} onClose={close} />
        </Suspense>
      )}
    </>
  );
}
