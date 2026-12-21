/**
 * Scan-Ansicht (Vollbild): Kamera mit Rahmen, unten ein Ergebnisfeld.
 * - Treffer: Name, Bild, Menge ± und „Rückgängig“ direkt im Feld.
 * - Unbekannt: Frage „Was ist das?“ im Feld – kommt gleich danach ein bekanntes Produkt (Fehllesung),
 *   verschwindet sie wieder, solange noch nichts eingetippt wurde.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ScanResult, ShoppingItem } from '@shared/types';
import { SHOPPING_CATEGORIES } from '@shared/settings';
import { formatQty, guessCategory } from '@shared/shopping';
import { act } from '../../lib/actions';
import { fileUrl } from '../../lib/api';
import { patchInList } from '../../lib/query';
import { useSession } from '../../lib/session';
import { buzz } from '../../lib/fx';
import { decodeImage, listCameras, startCamera, type CameraScanner } from '../../lib/scanner';
import { onScanResult, onScanStart, submitScan, useInlineScanResults } from '../../shell/ScanHost';
import { toast } from '../../lib/toast';
import { Icon } from '../../ui/icons';
import { Button, IconButton } from '../../ui/kit';

const KEY = ['shopping'];

type Card = { kind: 'search'; barcode: string } | { kind: 'result'; r: ScanResult };

export function ScanScreen({ onClose }: { onClose: () => void }) {
  const { me, isWall, wall } = useSession();
  const video = useRef<HTMLVideoElement>(null);
  const camRef = useRef<CameraScanner | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hit, setHit] = useState(false);
  const [card, setCard] = useState<Card | null>(null);
  const [ask, setAsk] = useState<{ scanId: string; barcode: string } | null>(null);
  const [askName, setAskName] = useState('');
  const [askCat, setAskCat] = useState('');
  const [askBusy, setAskBusy] = useState(false);
  const [done, setDone] = useState<string[]>([]);
  const [cams, setCams] = useState<Array<{ id: string; label: string }>>([]);
  const [camId, setCamId] = useState<string | null>(localStorage.getItem('zw.camera'));
  const [torchOn, setTorchOn] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [zooms, setZooms] = useState<number[]>([]);
  const [zoom, setZoom] = useState(1);
  const [snapping, setSnapping] = useState(false);
  const cats = me.household.shopping.categories.length ? me.household.shopping.categories : SHOPPING_CATEGORIES;
  useInlineScanResults();

  // Zustand der offenen Frage für die Listener (ohne sie neu anzumelden)
  const askRef = useRef({ ask, touched: false });
  askRef.current.ask = ask;
  askRef.current.touched = askName.trim().length > 0;

  const flashHit = () => {
    setHit(true);
    setTimeout(() => setHit(false), 450);
  };

  useEffect(() => onScanStart((barcode) => setCard({ kind: 'search', barcode })), []);
  useEffect(
    () =>
      onScanResult((r) => {
        if (r.result === 'duplicate') {
          setCard((c) => (c?.kind === 'search' ? null : c));
          return;
        }
        const cur = askRef.current;
        if (r.result === 'unknown') {
          setCard(null);
          if (cur.ask && cur.touched) return; // erst die offene Frage fertig machen
          if (cur.ask && cur.ask.barcode !== r.barcode) void dismiss(cur.ask.scanId);
          setAsk({ scanId: r.scanId, barcode: r.barcode });
          setAskName('');
          setAskCat('');
          return;
        }
        // bekanntes Produkt: eine unberührte Frage war vermutlich eine Fehllesung → weg damit
        if (cur.ask && !cur.touched) {
          void dismiss(cur.ask.scanId);
          setAsk(null);
        }
        setCard({ kind: 'result', r });
        const name = r.item?.name ?? r.product?.name;
        if (name && (r.result === 'added' || r.result === 'incremented')) setDone((l) => [name, ...l.filter((x) => x !== name)].slice(0, 30));
      }),
    [],
  );

  // Kamera (am Wandtablet mit Dauer-Kamera läuft sie schon im Hintergrund)
  const background = isWall && !!wall?.scanner.enabled && !!wall.scanner.camera;
  useEffect(() => {
    if (!video.current || background) return;
    let cam: CameraScanner | null = null;
    let stop = false;
    setErr(null);
    void startCamera({
      video: video.current,
      cameraId: camId,
      interval: isWall ? wall?.scanner.interval : 30,
      cooldown: isWall ? wall?.scanner.cooldown : 3,
      onScan: (code) => {
        flashHit();
        buzz(15);
        void submitScan(code, isWall ? 'wall' : 'phone');
      },
      onError: setErr,
    }).then((c) => {
      if (stop) return c.stop();
      cam = c;
      camRef.current = c;
      setHasTorch(c.hasTorch);
      setZooms(c.zooms);
      setZoom(c.zoomLevel);
      void listCameras().then(setCams);
    });
    return () => {
      stop = true;
      cam?.stop();
      camRef.current = null;
    };
  }, [camId, isWall, wall, background]);

  // Zurück-Taste (Android) und Esc schließen die Ansicht
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    history.pushState({ zwScan: 1 }, '');
    const onPop = () => onClose();
    window.addEventListener('popstate', onPop);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('popstate', onPop);
      document.body.style.overflow = '';
      if ((history.state as { zwScan?: number } | null)?.zwScan) history.back();
    };
  }, [onClose]);

  const found = (codes: string[]) => {
    if (!codes.length) {
      toast('Kein Barcode erkannt – etwas näher ran oder mehr Licht', { kind: 'error' });
      return;
    }
    flashHit();
  };
  const snap = async () => {
    if (!camRef.current || snapping) return;
    setSnapping(true);
    buzz(12);
    try {
      found(await camRef.current.snap());
    } finally {
      setSnapping(false);
    }
  };
  const fromPhoto = async (f?: File) => {
    if (!f) return;
    setSnapping(true);
    try {
      const codes = await decodeImage(f);
      found(codes);
      for (const c of codes) void submitScan(c, isWall ? 'wall' : 'phone');
    } catch {
      toast('Foto konnte nicht gelesen werden', { kind: 'error' });
    } finally {
      setSnapping(false);
    }
  };

  const dismiss = (scanId: string) => act('POST', `/api/scan/${scanId}/dismiss`, {}, { topics: ['scans'], label: 'Scan verwerfen', queue: true, silent: true });
  const assign = async () => {
    if (!ask || !askName.trim()) return;
    setAskBusy(true);
    const name = askName.trim();
    const r = await act('POST', `/api/scan/${ask.scanId}/assign`, { name, category: askCat || guessCategory(name) || undefined, addToList: true }, {
      topics: ['shopping', 'scans', 'products'],
      label: `Barcode zuordnen: ${name}`,
      queue: true,
      silent: true,
    });
    setAskBusy(false);
    if (r.ok || r.queued) {
      setAsk(null);
      setAskName('');
      setDone((l) => [name, ...l].slice(0, 30));
      toast(`„${name}“ gemerkt und auf die Liste gesetzt`);
    }
  };

  const setQty = (item: ShoppingItem, qty: number) => {
    const q = Math.max(1, qty);
    buzz(6);
    patchInList<ShoppingItem>(KEY, item.id, { qty: q });
    setCard((c) => (c?.kind === 'result' && c.r.item?.id === item.id ? { ...c, r: { ...c.r, item: { ...item, qty: q } } } : c));
    void act('PATCH', `/api/shopping/${item.id}`, { qty: q }, { topics: ['shopping'], label: `Menge „${item.name}“`, queue: true, silent: true });
  };
  const undo = async (r: ScanResult) => {
    const res = await act('POST', `/api/scan/${r.scanId}/undo`, {}, { topics: ['shopping', 'scans'], label: 'Rückgängig', ok: 'Rückgängig gemacht' });
    if (res.ok) {
      setCard(null);
      const name = r.item?.name;
      if (name && r.result === 'added') setDone((l) => l.filter((x) => x !== name));
    }
  };

  const guessed = guessCategory(askName);
  return createPortal(
    <div className="scan-screen" role="dialog" aria-modal="true" aria-label="Scannen">
      {!background && <video ref={video} muted playsInline className="ss-video" />}
      <div className="ss-top">
        <IconButton icon="x" label="Schließen" className="ss-btn" onClick={onClose} />
        <span className="ss-title">Scannen</span>
        {zooms.length > 1 && (
          <button
            type="button"
            className="ss-btn ss-zoom"
            aria-label="Zoom"
            onClick={async () => {
              const next = zooms[(zooms.indexOf(zoom) + 1) % zooms.length] ?? zooms[0];
              if (await camRef.current?.zoom(next)) setZoom(next);
            }}
          >
            {String(zoom).replace('.', ',')}×
          </button>
        )}
        {cams.length > 1 && (
          <IconButton
            icon="rotate"
            label="Kamera wechseln"
            className="ss-btn"
            onClick={() => {
              const i = cams.findIndex((c) => c.id === camId);
              const next = cams[(i + 1) % cams.length];
              setCamId(next.id);
              localStorage.setItem('zw.camera', next.id);
            }}
          />
        )}
        {hasTorch && (
          <IconButton
            icon="flashlight"
            label={torchOn ? 'Licht aus' : 'Licht an'}
            className={`ss-btn${torchOn ? ' on' : ''}`}
            onClick={() => void camRef.current?.torch(!torchOn).then((ok) => ok && setTorchOn(!torchOn))}
          />
        )}
      </div>

      {background ? (
        <div className="ss-wall">
          <span className="live-dot" />
          Kamera-Scanner ist bereit – Barcode vor die Kamera halten
        </div>
      ) : (
        <div className={`ss-frame${hit ? ' hit' : ''}`} aria-hidden="true">
          <i className="c tl" />
          <i className="c tr" />
          <i className="c bl" />
          <i className="c br" />
          <i className="scanline" />
        </div>
      )}
      {err && <div className="ss-err">{err}</div>}

      <div className="ss-panel">
        {ask && (
          <div className="ss-card ss-ask">
            <div className="row">
              <span className="ss-thumb unknown">
                <Icon name="help" size={22} />
              </span>
              <div className="grow">
                <div className="strong">Unbekanntes Produkt</div>
                <div className="small muted num">{ask.barcode}</div>
              </div>
              <IconButton
                icon="x"
                label="Verwerfen"
                size="small"
                onClick={() => {
                  void dismiss(ask.scanId);
                  setAsk(null);
                }}
              />
            </div>
            <form
              className="ss-ask-form"
              onSubmit={(e) => {
                e.preventDefault();
                void assign();
              }}
            >
              <input className="input" value={askName} onChange={(e) => setAskName(e.target.value)} placeholder="Was ist das? z. B. Hafermilch" aria-label="Was ist das?" enterKeyHint="done" />
              <Button variant="primary" type="submit" disabled={!askName.trim()} loading={askBusy}>
                Hinzufügen
              </Button>
            </form>
            {askName.trim() && (
              <div className="chips scroll" aria-label="Kategorie">
                {cats.map((c) => (
                  <button key={c} type="button" className="chip" aria-pressed={(askCat || guessed) === c} onClick={() => setAskCat(c)}>
                    {c}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {card?.kind === 'search' && (
          <div className="ss-card row" role="status">
            <span className="ss-thumb">
              <span className="spinner" />
            </span>
            <div className="grow">
              <div className="strong">Suche Produkt …</div>
              <div className="small muted num">{card.barcode}</div>
            </div>
          </div>
        )}
        {card?.kind === 'result' && <ResultCard r={card.r} onQty={setQty} onUndo={() => void undo(card.r)} />}
        {!card && !ask && (
          <div className="ss-card ss-idle row">
            <Icon name="scan-line" size={22} />
            <span className="grow">{background ? 'Bereit' : 'Barcode in den Rahmen halten'}</span>
          </div>
        )}

        {!background && (
          <div className="ss-actions">
            <IconButton icon="image" label="Foto aus der Galerie" className="ss-btn" onClick={() => photoInput.current?.click()} />
            <button type="button" className={`shutter${snapping ? ' busy' : ''}`} aria-label="Foto aufnehmen und Barcode lesen" onClick={() => void snap()}>
              <span />
            </button>
            <input ref={photoInput} type="file" accept="image/*" hidden onChange={(e) => (void fromPhoto(e.target.files?.[0]), (e.target.value = ''))} />
            <Button variant="primary" className="ss-done" onClick={onClose}>
              Fertig{done.length ? ` · ${done.length}` : ''}
            </Button>
          </div>
        )}
        {background && (
          <Button variant="primary" block onClick={onClose}>
            Fertig{done.length ? ` · ${done.length}` : ''}
          </Button>
        )}
        {done.length > 0 && <div className="ss-done-list small ellipsis">{done.join(' · ')}</div>}
      </div>
    </div>,
    document.body,
  );
}

function ResultCard({ r, onQty, onUndo }: { r: ScanResult; onQty: (i: ShoppingItem, q: number) => void; onUndo: () => void }) {
  const item = r.item;
  const name = item?.name ?? r.product?.name ?? r.barcode;
  const image = item?.image ?? r.product?.image ?? null;
  const sub = r.result === 'added' ? 'Auf die Liste gesetzt' : r.result === 'incremented' ? 'Menge erhöht' : 'Steht schon auf der Liste';
  return (
    <div className={`ss-card ss-result ${r.result}`} role="status">
      <div className="row">
        <span className="ss-thumb">{image ? <img src={fileUrl(image)} alt="" /> : <Icon name={r.result === 'ignored' ? 'info' : 'check'} size={22} />}</span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="strong ellipsis">{name}</div>
          <div className="small muted">{sub}</div>
        </div>
        {(r.result === 'added' || r.result === 'incremented') && (
          <Button size="small" variant="ghost" onClick={onUndo}>
            Rückgängig
          </Button>
        )}
      </div>
      {item && item.status === 'open' && (
        <div className="qty-step ss-qty" role="group" aria-label="Menge">
          <button type="button" className="icon-btn" aria-label="Weniger" disabled={(item.qty ?? 1) <= 1} onClick={() => onQty(item, (item.qty ?? 1) - 1)}>
            <Icon name="minus" size={18} />
          </button>
          <span className="num strong">{formatQty(item.qty ?? 1, item.unit) || `${item.qty ?? 1}×`}</span>
          <button type="button" className="icon-btn" aria-label="Mehr" onClick={() => onQty(item, (item.qty ?? 1) + 1)}>
            <Icon name="plus" size={18} />
          </button>
        </div>
      )}
    </div>
  );
}
