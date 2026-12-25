/**
 * Zentrale Scan-Verarbeitung: Hand-/Funkscanner (immer bereit am Wandtablet), Kamera, Rückmeldung,
 * Rückgängig und Zuordnung unbekannter Barcodes.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ScanResult } from '@shared/types';
import { SHOPPING_CATEGORIES } from '@shared/settings';
import { guessCategory } from '@shared/shopping';
import { act } from '../lib/actions';
import { uuid } from '../lib/api';
import { buzz, sounds } from '../lib/fx';
import { startCamera, startHidScanner, type CameraScanner } from '../lib/scanner';
import { useSession } from '../lib/session';
import { toast } from '../lib/toast';
import { Button, Field, Sheet } from '../ui/kit';
import { Icon } from '../ui/icons';

// ---------------------------------------------------------------- Rückmeldung (große Anzeige)

interface Flash {
  id: number;
  kind: 'ok' | 'info' | 'unknown' | 'queued';
  text: string;
  sub?: string;
}
let flash: Flash | null = null;
let flashN = 0;
const flashSubs = new Set<() => void>();
function showFlash(f: Omit<Flash, 'id'>) {
  const id = ++flashN;
  flash = { ...f, id };
  flashSubs.forEach((x) => x());
  setTimeout(() => {
    if (flash?.id === id) {
      flash = null;
      flashSubs.forEach((x) => x());
    }
  }, 2600);
}
function useFlash() {
  return useSyncExternalStore(
    (f) => {
      flashSubs.add(f);
      return () => flashSubs.delete(f);
    },
    () => flash,
  );
}

let unknownOpen: ((r: { scanId: string; barcode: string } | null) => void) | null = null;
const listeners = new Set<(r: ScanResult) => void>();
const startListeners = new Set<(barcode: string) => void>();
/** Seiten sehen, dass ein Code gerade nachgeschlagen wird („Suche …“) */
export function onScanStart(fn: (barcode: string) => void) {
  startListeners.add(fn);
  return () => {
    startListeners.delete(fn);
  };
}

// Unbekannter Code: erst kurz warten – oft war es nur eine Fehllesung und gleich danach kommt das richtige Produkt
let pendingUnknown: { scanId: string; barcode: string; timer: ReturnType<typeof setTimeout> } | null = null;
let unknownShownAt = 0;
/** Person hat in der Abfrage schon etwas eingetippt → nicht mehr automatisch schließen */
let assignTouched = false;
const dismissUnknown = (scanId: string) => void act('POST', `/api/scan/${scanId}/dismiss`, {}, { topics: ['scans'], label: 'Scan verwerfen', queue: true, silent: true });
function knownAfterUnknown() {
  if (pendingUnknown) {
    clearTimeout(pendingUnknown.timer);
    dismissUnknown(pendingUnknown.scanId);
    pendingUnknown = null;
  } else if (unknownShownAt && Date.now() - unknownShownAt < 12_000 && !assignTouched) {
    unknownOpen?.(null);
  }
}
/** Seiten können Scan-Ergebnisse mitlesen (z. B. Liste in der Kamera-Ansicht) */
export function onScanResult(fn: (r: ScanResult) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

let soundOn = true;
/** Kamera-Blatt zeigt eigene Liste mit „Rückgängig“ – dann keine zusätzliche Meldung */
let inlineResults = 0;
export function useInlineScanResults() {
  useEffect(() => {
    inlineResults++;
    return () => {
      inlineResults--;
    };
  }, []);
}

/** Einen erkannten Code verarbeiten – genau einmal dank scanId */
export async function submitScan(barcode: string, source: 'wall' | 'phone', opts: { deliberate?: boolean } = {}) {
  const scanId = uuid();
  startListeners.forEach((f) => f(barcode));
  const r = await act<ScanResult>('POST', '/api/scan', { scanId, barcode, source, deliberate: opts.deliberate }, { topics: ['shopping', 'scans'], label: `Scan ${barcode}`, queue: true, silent: true });
  if (!r.ok) {
    if (r.queued) {
      showFlash({ kind: 'queued', text: 'Gescannt – wartet auf Verbindung', sub: barcode });
      if (soundOn) sounds.beep();
    } else {
      showFlash({ kind: 'unknown', text: 'Scan fehlgeschlagen', sub: barcode });
    }
    return;
  }
  const res = r.data;
  listeners.forEach((f) => f(res));
  const name = res.item?.name ?? res.product?.name ?? barcode;
  const undo = () =>
    void act('POST', `/api/scan/${res.scanId}/undo`, {}, { topics: ['shopping', 'scans'], label: 'Scan rückgängig', ok: 'Rückgängig gemacht' });
  switch (res.result) {
    case 'added':
    case 'incremented':
      if (soundOn) sounds.beep();
      buzz(20);
      knownAfterUnknown();
      if (!inlineResults) showFlash({ kind: 'ok', text: name, sub: res.result === 'added' ? 'auf die Liste gesetzt' : `jetzt ${res.item?.qty ?? 2}× auf der Liste` });
      if (!inlineResults) toast(res.result === 'added' ? `„${name}“ hinzugefügt` : `„${name}“ +1`, { action: { label: 'Rückgängig', run: undo } });
      break;
    case 'ignored':
      if (soundOn) sounds.beep();
      knownAfterUnknown();
      if (!inlineResults) showFlash({ kind: 'info', text: name, sub: 'steht schon auf der Liste' });
      break;
    case 'duplicate':
      break;
    case 'unknown':
      if (soundOn) sounds.unknown();
      buzz(60);
      // Scan-Ansicht fragt selbst (im Ergebnisfeld) – sonst Abfrage nach kurzer Pause
      if (inlineResults) break;
      showFlash({ kind: 'unknown', text: 'Unbekanntes Produkt', sub: barcode });
      if (pendingUnknown) clearTimeout(pendingUnknown.timer);
      pendingUnknown = {
        scanId: res.scanId,
        barcode,
        timer: setTimeout(() => {
          const p = pendingUnknown;
          pendingUnknown = null;
          if (!p) return;
          assignTouched = false;
          unknownShownAt = Date.now();
          unknownOpen?.({ scanId: p.scanId, barcode: p.barcode });
        }, 1600),
      };
      break;
  }
}

// ---------------------------------------------------------------- Host

export function ScanHost() {
  const { isWall, wall } = useSession();
  const f = useFlash();
  const [unknown, setUnknown] = useState<{ scanId: string; barcode: string } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [camErr, setCamErr] = useState<string | null>(null);
  const [camOn, setCamOn] = useState(false);
  soundOn = isWall ? (wall?.scanner.sound ?? true) : true;

  const unknownRef = useRef(unknown);
  unknownRef.current = unknown;
  useEffect(() => {
    unknownOpen = (r) => {
      // automatisch geschlossen, weil gleich danach ein bekanntes Produkt kam → offenen Scan verwerfen
      if (!r && unknownRef.current) dismissUnknown(unknownRef.current.scanId);
      if (!r) unknownShownAt = 0;
      setUnknown(r);
    };
    return () => {
      unknownOpen = null;
    };
  }, []);

  // Hand-/Funkscanner: am Wandtablet immer bereit
  useEffect(() => {
    if (!isWall || !wall?.scanner.enabled || !wall.scanner.hid) return;
    return startHidScanner((code) => void submitScan(code, 'wall'));
  }, [isWall, wall?.scanner.enabled, wall?.scanner.hid]);

  // Kamera am Wandtablet (dauerhaft, kleines Vorschaubild)
  useEffect(() => {
    if (!isWall || !wall?.scanner.enabled || !wall.scanner.camera || !videoRef.current) return;
    let cam: CameraScanner | null = null;
    let cancelled = false;
    setCamErr(null);
    void startCamera({
      video: videoRef.current,
      cameraId: wall.scanner.cameraId,
      interval: wall.scanner.interval,
      cooldown: wall.scanner.cooldown,
      onScan: (code) => void submitScan(code, 'wall'),
      onError: setCamErr,
    }).then((c) => {
      if (cancelled) c.stop();
      else {
        cam = c;
        setCamOn(true);
      }
    });
    return () => {
      cancelled = true;
      cam?.stop();
      setCamOn(false);
    };
  }, [isWall, wall?.scanner.enabled, wall?.scanner.camera, wall?.scanner.cameraId, wall?.scanner.interval, wall?.scanner.cooldown]);

  const showCam = isWall && wall?.scanner.enabled && wall.scanner.camera;
  return (
    <>
      {f && (
        <div className={`scan-flash-card ${f.kind}`} role="status" aria-live="assertive">
          <Icon name={f.kind === 'ok' ? 'check' : f.kind === 'unknown' ? 'help' : f.kind === 'queued' ? 'cloud-off' : 'info'} size={26} />
          <div className="grow">
            <div className="strong ellipsis">{f.text}</div>
            {f.sub && <div className="small ellipsis" style={{ opacity: 0.85 }}>{f.sub}</div>}
          </div>
        </div>
      )}
      {showCam && (
        <div className={`wall-cam${camOn ? ' on' : ''}`} title={camErr ?? 'Kamera-Scanner bereit'}>
          <video ref={videoRef} muted playsInline />
          {camErr && <span className="tiny">{camErr}</span>}
        </div>
      )}
      {unknown && <AssignSheet scan={unknown} onClose={() => setUnknown(null)} />}
    </>
  );
}

export function AssignSheet({ scan, onClose }: { scan: { scanId: string; barcode: string }; onClose: () => void }) {
  const { me } = useSession();
  const [name, setName] = useState('');
  const [cat, setCat] = useState('');
  const [busy, setBusy] = useState(false);
  const cats = me.household.shopping.categories.length ? me.household.shopping.categories : SHOPPING_CATEGORIES;
  const save = async (addToList: boolean) => {
    if (!name.trim()) return;
    setBusy(true);
    const r = await act('POST', `/api/scan/${scan.scanId}/assign`, { name: name.trim(), category: cat || guessCategory(name) || undefined, addToList }, {
      closes: true, topics: ['shopping', 'scans', 'products'],
      label: `Barcode zuordnen: ${name}`,
      queue: true,
      ok: addToList ? `„${name.trim()}“ gemerkt und hinzugefügt` : `„${name.trim()}“ gemerkt`,
    });
    setBusy(false);
    if (r.ok || r.queued) onClose();
  };
  const dismissScan = async () => {
    onClose();
    await act('POST', `/api/scan/${scan.scanId}/dismiss`, {}, { topics: ['scans'], label: 'Scan verwerfen', queue: true, silent: true });
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Unbekanntes Produkt"
      footer={
        <>
          <Button variant="ghost" onClick={dismissScan}>
            Verwerfen
          </Button>
          <Button onClick={() => save(false)} disabled={!name.trim()} loading={busy}>
            Nur merken
          </Button>
          <Button variant="primary" onClick={() => save(true)} disabled={!name.trim()} loading={busy}>
            Merken + hinzufügen
          </Button>
        </>
      }
    >
      <div className="row">
        <span className="badge num">
          <Icon name="scan" size={14} /> {scan.barcode}
        </span>
      </div>
      <Field label="Was ist das?" help="Der Barcode wird mit diesem Namen gemerkt. Beim nächsten Scan landet das Produkt direkt auf der Liste.">
        <input
          className="input"
          value={name}
          autoFocus
          placeholder="z. B. Hafermilch"
          onChange={(e) => {
            assignTouched = true;
            setName(e.target.value);
            if (!cat) {
              const g = guessCategory(e.target.value);
              if (g) setCat('');
            }
          }}
          onKeyDown={(e) => e.key === 'Enter' && void save(true)}
        />
      </Field>
      <Field label="Kategorie">
        <select className="select" value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="">{guessCategory(name) ? `Automatisch (${guessCategory(name)})` : 'Automatisch'}</option>
          {cats.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Field>
    </Sheet>
  );
}
