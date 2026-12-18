/** Einkaufsliste: Schnelleingabe mit Vorschlägen, Kategorien, Abhaken, Scannen (Kamera dauerhaft), unbekannte Barcodes. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Product, ScanResult, ShoppingItem, UnknownScan } from '@shared/types';
import { SHOPPING_CATEGORIES } from '@shared/settings';
import { formatQty, guessCategory, parseQuickInput, UNITS } from '@shared/shopping';
import { act } from '../../lib/actions';
import { fileUrl, get, uuid } from '../../lib/api';
import { addToList, patchInList, removeFromList, useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { ago } from '../../lib/format';
import { buzz, burst, confetti, sfx } from '../../lib/fx';
import { decodeImage, startCamera, startHidScanner, listCameras, type CameraScanner } from '../../lib/scanner';
import { PageHead, useModules, useOutbox } from '../../shell/Shell';
import { LIST_ID, ShareButton, ShareSheet, type RefTarget } from '../chat/share';
import { AssignSheet, onScanResult, submitScan, useInlineScanResults } from '../../shell/ScanHost';
import { Icon } from '../../ui/icons';
import { Button, Empty, Field, IconButton, Menu, Popover, Sheet, Skeleton, confirmDialog, useLongPress, NumInput } from '../../ui/kit';
import { PhotoField } from '../../ui/PhotoField';
import { Fab } from '../../ui/Fab';
import { useNewParam } from '../../lib/deeplink';
import { toast } from '../../lib/toast';

const KEY = ['shopping'];

function focusQuick() {
  const el = document.getElementById('shop-quick') as HTMLInputElement | null;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  el?.focus({ preventScroll: true });
}

export default function Shopping() {
  const { me, isWall, acting } = useSession();
  const q = useApi<ShoppingItem[]>(KEY, '/api/shopping');
  const frequent = useApi<Product[]>(['products', 'frequent'], '/api/products/frequent');
  const unknown = useApi<UnknownScan[]>(['scans', 'unknown'], '/api/scan/unknown');
  const [edit, setEdit] = useState<ShoppingItem | null>(null);
  const [menu, setMenu] = useState<{ id: string; el: HTMLElement } | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [assign, setAssign] = useState<{ scanId: string; barcode: string } | null>(null);
  const [productsOpen, setProductsOpen] = useState(false);
  const [share, setShare] = useState<RefTarget | null>(null);
  const modules = useModules();
  const hidden = useHidden();
  const canShare = !isWall && modules.includes('chat') && !hidden('chat.refs');
  const queue = useOutbox();
  useNewParam(focusQuick);
  const cats = me.household.shopping.categories.length ? me.household.shopping.categories : SHOPPING_CATEGORIES;

  // Handy: Hand-/Funkscanner auf dieser Seite (am Wandtablet läuft er global)
  useEffect(() => {
    if (isWall) return;
    return startHidScanner((code) => void submitScan(code, 'phone'));
  }, [isWall]);

  const open = (q.data ?? []).filter((i) => i.status === 'open');
  const done = (q.data ?? []).filter((i) => i.status === 'done').sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  const menuItem = menu ? (q.data ?? []).find((i) => i.id === menu.id) : undefined;
  const grouped = useMemo(() => {
    const m = new Map<string, ShoppingItem[]>();
    for (const i of open) {
      const c = cats.includes(i.category) ? i.category : 'Sonstiges';
      m.set(c, [...(m.get(c) ?? []), i]);
    }
    const order = [...cats, 'Sonstiges'];
    return [...m.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  }, [open, cats]);

  const check = async (i: ShoppingItem, doneNow: boolean) => {
    buzz(10);
    if (doneNow) {
      burst('sparkle', null, 8);
      sfx.pop();
      if (open.length === 1 && open[0].id === i.id) setTimeout(() => confetti({ count: 120 }), 200);
    }
    patchInList<ShoppingItem>(KEY, i.id, { status: doneNow ? 'done' : 'open', doneAt: doneNow ? new Date().toISOString() : null, doneBy: acting });
    const r = await act('POST', `/api/shopping/${i.id}/check`, { done: doneNow }, { topics: ['shopping', 'products'], label: `„${i.name}“ ${doneNow ? 'abhaken' : 'zurück'}`, queue: true });
    if (!r.ok && !r.queued) patchInList<ShoppingItem>(KEY, i.id, { status: i.status, doneAt: i.doneAt });
  };

  const clearDone = async () => {
    const r = await act<{ ids: string[] }>('POST', '/api/shopping/clear-done', {}, { topics: ['shopping'], label: 'Erledigte entfernen', silent: true });
    if (r.ok && r.data.ids.length) {
      const ids = r.data.ids;
      toast(`${ids.length} erledigte entfernt`, {
        action: { label: 'Rückgängig', run: () => void act('POST', '/api/shopping/restore', { ids }, { topics: ['shopping'], label: 'Wiederherstellen' }) },
      });
    }
  };

  return (
    <>
      <PageHead
        title="Einkaufsliste"
        sub={open.length ? `${open.length} offen` : undefined}
        actions={
          <>
            <Menu
              items={[
                { label: 'Im Chat teilen', icon: 'share-chat', onClick: () => setShare({ type: 'list', id: LIST_ID }), hidden: !canShare },
                { label: 'Erledigte entfernen', icon: 'trash-2', onClick: () => void clearDone(), hidden: !done.length },
                { label: 'Gemerkte Produkte', icon: 'package', onClick: () => setProductsOpen(true), hidden: hidden('shopping.products') },
              ]}
            />
          </>
        }
      />
      <div className="col" style={{ gap: 12 }}>
        <QuickAdd categories={cats} onScan={hidden('shopping.scan') ? undefined : () => setScanOpen(true)} />
        {(unknown.data?.length ?? 0) > 0 && (
          <div className="card tinted">
            <div className="row" style={{ marginBottom: 6 }}>
              <Icon name="help" />
              <span className="strong grow">Unbekannte Barcodes</span>
            </div>
            <div className="list">
              {unknown.data!.map((u) => (
                <div key={u.id} className="list-item click" onClick={() => setAssign({ scanId: u.id, barcode: u.barcode })}>
                  <Icon name="scan" className="muted" />
                  <div className="grow">
                    <div className="strong num">{u.barcode}</div>
                    <div className="small muted">
                      {ago(u.at)}
                      {u.device ? ` · ${u.device}` : ''}
                    </div>
                  </div>
                  <Button size="small">Zuordnen</Button>
                </div>
              ))}
            </div>
          </div>
        )}
        {(frequent.data?.length ?? 0) > 0 && (
          <div className="chips scroll" aria-label="Häufig gekauft">
            {frequent.data!.map((p) => (
              <button
                key={p.id}
                type="button"
                className="chip"
                onClick={() => {
                  const id = uuid();
                  addToList<ShoppingItem>(KEY, newItem(id, p.name, null, p.unit, p.category, acting));
                  void act('POST', '/api/shopping', { id, name: p.name, category: p.category, via: 'quick' }, { topics: ['shopping', 'products'], label: `„${p.name}“`, queue: true });
                }}
              >
                <Icon name="plus" size={14} />
                {p.name}
              </button>
            ))}
          </div>
        )}
        {q.isLoading && <Skeleton rows={6} />}
        {q.data && !open.length && (
          <Empty icon="shopping-cart" title="Liste ist leer">
            Oben eintippen oder einen Barcode scannen.
          </Empty>
        )}
        {grouped.map(([cat, items]) => (
          <div key={cat} className="shop-cat">
            <h3>{cat}</h3>
            <div className="card" style={{ padding: '2px 12px' }}>
              <div className="list">
                {items.map((i) => (
                  <ItemRow key={i.id} i={i} pending={queue.some((e) => e.url.includes(i.id) || JSON.stringify(e.body ?? '').includes(i.id))} onCheck={() => void check(i, true)} onOpen={() => setEdit(i)} onMenu={(el) => setMenu({ id: i.id, el })} />
                ))}
              </div>
            </div>
          </div>
        ))}
        {open.length > 0 && !isWall && <p className="tiny muted shop-hint">Tipp: Lange drücken für Menge, Abhaken oder Entfernen</p>}
        {done.length > 0 && (
          <details className="more" open={open.length === 0}>
            <summary>
              <Icon name="chevron-right" size={16} /> Im Wagen ({done.length})
            </summary>
            <div className="card" style={{ padding: '2px 12px' }}>
              <div className="list">
                {done.map((i) => (
                  <ItemRow key={i.id} i={i} pending={false} onCheck={() => void check(i, false)} onOpen={() => setEdit(i)} onMenu={(el) => setMenu({ id: i.id, el })} />
                ))}
              </div>
            </div>
          </details>
        )}
      </div>
      {edit && <ItemSheet item={edit} categories={cats} onClose={() => setEdit(null)} />}
      {menuItem && menu && (
        <ItemMenu
          item={menuItem}
          anchor={menu.el}
          onClose={() => setMenu(null)}
          onEdit={() => (setMenu(null), setEdit(menuItem))}
          onCheck={() => (setMenu(null), void check(menuItem, menuItem.status !== 'done'))}
          onShare={canShare ? () => (setMenu(null), setShare({ type: 'shopping', id: menuItem.id })) : undefined}
        />
      )}
      {share && <ShareSheet target={share} onClose={() => setShare(null)} />}
      {scanOpen && <CameraSheet onClose={() => setScanOpen(false)} />}
      {assign && <AssignSheet scan={assign} onClose={() => setAssign(null)} />}
      {productsOpen && <ProductsSheet onClose={() => setProductsOpen(false)} categories={cats} />}
      <Fab
        label="Hinzufügen"
        actions={[
          { label: 'Barcode scannen', icon: 'scan', onClick: () => setScanOpen(true), hidden: hidden('shopping.scan') },
          { label: 'Gemerkte Produkte', icon: 'package', onClick: () => setProductsOpen(true), hidden: hidden('shopping.products') },
          { label: 'Artikel eintippen', icon: 'pencil', onClick: focusQuick },
        ]}
      />
    </>
  );
}

function newItem(id: string, name: string, qty: number | null, unit: string | null, category: string, by: string | null): ShoppingItem {
  const now = new Date().toISOString();
  return { id, name, qty, unit, category, brand: null, note: null, image: null, productId: null, status: 'open', doneAt: null, doneBy: null, addedBy: by, via: 'manual', createdAt: now, updatedAt: now, version: 0 };
}

function ItemRow({ i, pending, onCheck, onOpen, onMenu }: { i: ShoppingItem; pending: boolean; onCheck: () => void; onOpen: () => void; onMenu: (el: HTMLElement) => void }) {
  const qty = formatQty(i.qty, i.unit);
  const lp = useLongPress(onMenu);
  return (
    <div className="list-item click shop-row" onClick={onOpen} {...lp}>
      <button
        type="button"
        className="check"
        role="checkbox"
        aria-checked={i.status === 'done'}
        aria-label={i.status === 'done' ? 'Zurück auf die Liste' : 'Abhaken'}
        onClick={(e) => {
          e.stopPropagation();
          onCheck();
        }}
      >
        <Icon name="check" size={16} strokeWidth={3} />
      </button>
      {i.image && <img src={fileUrl(i.image)} alt="" style={{ width: 34, height: 34, borderRadius: 8, objectFit: 'cover' }} />}
      <div className="grow">
        <div className={`ellipsis${i.status === 'done' ? ' done-text' : ' strong'}`}>
          {qty && <span className="num" style={{ color: 'var(--accent)', marginRight: 6 }}>{qty}</span>}
          {i.name}
        </div>
        {(i.brand || i.note) && <div className="small muted ellipsis">{[i.brand, i.note].filter(Boolean).join(' · ')}</div>}
        {pending && (
          <span className="pending-mark">
            <Icon name="cloud-off" size={12} /> wartet auf Verbindung
          </span>
        )}
      </div>
      {i.via === 'scan' && <Icon name="scan" size={15} className="muted" />}
      {i.via === 'meal' && <Icon name="utensils" size={15} className="muted" />}
    </div>
  );
}

/** Schrittweite für die Menge je Einheit */
function qtyStep(unit: string | null): number {
  if (unit === 'g' || unit === 'ml') return 50;
  if (unit === 'kg' || unit === 'l') return 0.5;
  return 1;
}

/** Kleines Menü nach langem Drücken: Menge, Abhaken, Bearbeiten, Entfernen */
function ItemMenu({ item, anchor, onClose, onEdit, onCheck, onShare }: { item: ShoppingItem; anchor: HTMLElement; onClose: () => void; onEdit: () => void; onCheck: () => void; onShare?: () => void }) {
  const step = qtyStep(item.unit);
  const cur = item.qty ?? 1;
  const setQty = (q: number) => {
    const qty = Math.max(step, Math.round(q * 100) / 100);
    patchInList<ShoppingItem>(KEY, item.id, { qty });
    buzz(6);
    void act('PATCH', `/api/shopping/${item.id}`, { qty }, { topics: ['shopping'], label: `Menge „${item.name}“`, queue: true, silent: true });
  };
  const remove = () => {
    onClose();
    removeFromList<ShoppingItem>(KEY, item.id);
    void act('DELETE', `/api/shopping/${item.id}`, undefined, {
      topics: ['shopping'],
      label: `„${item.name}“ entfernen`,
      queue: true,
      ok: `„${item.name}“ entfernt`,
      undo: () => void act('POST', '/api/shopping/restore', { ids: [item.id] }, { topics: ['shopping'], label: 'Wiederherstellen' }),
    });
  };
  return (
    <Popover anchor={anchor} open onClose={onClose} width={250}>
      <div className="item-menu" role="menu" aria-label={item.name}>
        <div className="item-menu-head strong ellipsis">{item.name}</div>
        <div className="qty-step" role="group" aria-label="Menge">
          <button type="button" className="icon-btn" aria-label="Weniger" disabled={cur <= step} onClick={() => setQty(cur - step)}>
            <Icon name="minus" size={18} />
          </button>
          <span className="num strong">{formatQty(cur, item.unit) || `${cur}×`}</span>
          <button type="button" className="icon-btn" aria-label="Mehr" onClick={() => setQty(cur + step)}>
            <Icon name="plus" size={18} />
          </button>
        </div>
        <button type="button" role="menuitem" className="menu-item" onClick={onCheck}>
          <Icon name={item.status === 'done' ? 'undo' : 'check'} size={18} /> {item.status === 'done' ? 'Zurück auf die Liste' : 'Abhaken'}
        </button>
        <button type="button" role="menuitem" className="menu-item" onClick={onEdit}>
          <Icon name="pencil" size={18} /> Bearbeiten
        </button>
        {onShare && (
          <button type="button" role="menuitem" className="menu-item" onClick={onShare}>
            <Icon name="share-chat" size={18} /> Im Chat teilen
          </button>
        )}
        <button type="button" role="menuitem" className="menu-item danger" onClick={remove}>
          <Icon name="trash-2" size={18} /> Entfernen
        </button>
      </div>
    </Popover>
  );
}

function QuickAdd({ categories, onScan }: { categories: string[]; onScan?: () => void }) {
  const { acting } = useSession();
  const [text, setText] = useState('');
  const [sugg, setSugg] = useState<Product[]>([]);
  const parsed = parseQuickInput(text);
  useEffect(() => {
    const s = parsed.name.trim();
    if (s.length < 2) {
      setSugg([]);
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      get<Product[]>(`/api/products?q=${encodeURIComponent(s)}&limit=6`, { signal: ctl.signal })
        .then(setSugg)
        .catch(() => setSugg([]));
    }, 160);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [parsed.name]);

  const add = (name: string, cat?: string | null, unit?: string | null) => {
    if (!name.trim()) return;
    const id = uuid();
    const category = cat ?? guessCategory(name) ?? 'Sonstiges';
    addToList<ShoppingItem>(KEY, newItem(id, name, parsed.qty, unit ?? parsed.unit, categories.includes(category) ? category : 'Sonstiges', acting));
    void act('POST', '/api/shopping', { id, name, qty: parsed.qty, unit: unit ?? parsed.unit, category: cat ?? undefined, via: 'quick' }, { topics: ['shopping', 'products'], label: `„${name}“`, queue: true });
    setText('');
    setSugg([]);
  };

  return (
    <div style={{ position: 'relative' }}>
      <form
        className="quick-add"
        onSubmit={(e) => {
          e.preventDefault();
          add(parsed.name);
        }}
      >
        <Icon name="plus" className="muted" />
        <input id="shop-quick" value={text} onChange={(e) => setText(e.target.value)} placeholder="z. B. 2 l Milch" aria-label="Produkt hinzufügen" enterKeyHint="done" autoComplete="off" />
        {parsed.name ? (
          <IconButton type="submit" icon="arrow-up" label="Hinzufügen" variant="accent" size="small" className="qa-go" />
        ) : (
          onScan && <IconButton icon="scan" label="Scannen" variant="accent" size="small" className="qa-scan" onClick={onScan} />
        )}
      </form>
      {sugg.length > 0 && text && (
        <div className="popover" style={{ position: 'absolute', left: 0, right: 0, top: 'calc(100% + 6px)', maxWidth: 'none' }}>
          {sugg
            .filter((p) => p.name.toLowerCase() !== parsed.name.toLowerCase())
            .slice(0, 5)
            .map((p) => (
              <button key={p.id} type="button" className="menu-item" onClick={() => add(p.name, p.category, p.unit)}>
                <Icon name={p.barcode ? 'scan' : 'history'} size={16} />
                <span className="grow ellipsis">{p.name}</span>
                <span className="tiny muted">{p.category}</span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

function ItemSheet({ item, categories, onClose }: { item: ShoppingItem; categories: string[]; onClose: () => void }) {
  const [d, setD] = useState({ name: item.name, qty: item.qty, unit: item.unit, category: item.category, brand: item.brand, note: item.note, image: item.image });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = await act('PATCH', `/api/shopping/${item.id}`, { ...d, baseVersion: item.version }, { topics: ['shopping'], label: `„${d.name}“ ändern`, ok: 'Gespeichert' });
    setBusy(false);
    if (r.ok) onClose();
  };
  const remove = async () => {
    removeFromList<ShoppingItem>(KEY, item.id);
    onClose();
    await act('DELETE', `/api/shopping/${item.id}`, undefined, {
      topics: ['shopping'],
      label: `„${item.name}“ entfernen`,
      queue: true,
      ok: `„${item.name}“ entfernt`,
      undo: () => void act('POST', '/api/shopping/restore', { ids: [item.id] }, { topics: ['shopping'], label: 'Wiederherstellen' }),
    });
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Produkt"
      actions={<ShareButton type="shopping" id={item.id} />}
      footer={
        <>
          <IconButton icon="trash-2" label="Entfernen" onClick={() => void remove()} />
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" onClick={() => void save()} loading={busy} disabled={!d.name.trim()}>
            Speichern
          </Button>
        </>
      }
    >
      <Field label="Name">
        <input className="input" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
      </Field>
      <div className="grid-2">
        <Field label="Menge">
          <NumInput decimals nullable min={0} max={9999} value={d.qty ?? null} onChange={(v) => setD({ ...d, qty: v || null })} />
        </Field>
        <Field label="Einheit">
          <select className="select" value={d.unit ?? ''} onChange={(e) => setD({ ...d, unit: e.target.value || null })}>
            <option value="">–</option>
            {UNITS.map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Kategorie" help="Wird für dieses Produkt gemerkt.">
        <select className="select" value={d.category} onChange={(e) => setD({ ...d, category: e.target.value })}>
          {[...new Set([...categories, d.category])].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Field>
      <Field label="Marke">
        <input className="input" value={d.brand ?? ''} onChange={(e) => setD({ ...d, brand: e.target.value || null })} />
      </Field>
      <Field label="Notiz">
        <input className="input" value={d.note ?? ''} placeholder="z. B. die große Packung" onChange={(e) => setD({ ...d, note: e.target.value || null })} />
      </Field>
      <Field label="Foto">
        <PhotoField value={d.image} onChange={(image) => setD({ ...d, image })} />
      </Field>
    </Sheet>
  );
}

/** Kamera-Scan am Handy: dauerhaft aktiv, jedes Produkt genau einmal */
function CameraSheet({ onClose }: { onClose: () => void }) {
  const { isWall, wall } = useSession();
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hit, setHit] = useState(false);
  const [recent, setRecent] = useState<ScanResult[]>([]);
  const [cams, setCams] = useState<Array<{ id: string; label: string }>>([]);
  const [camId, setCamId] = useState<string | null>(localStorage.getItem('zw.camera'));
  const camRef = useRef<CameraScanner | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [snapping, setSnapping] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  useInlineScanResults();

  const found = (codes: string[]) => {
    if (!codes.length) {
      toast('Kein Barcode erkannt – etwas näher ran oder mehr Licht', { kind: 'error' });
      return;
    }
    setHit(true);
    setTimeout(() => setHit(false), 400);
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

  useEffect(() => onScanResult((r) => setRecent((l) => [r, ...l.filter((x) => x.scanId !== r.scanId)].slice(0, 8))), []);
  // Am Wandtablet mit Dauer-Kamera läuft der Scanner bereits im Hintergrund
  const background = isWall && !!wall?.scanner.enabled && !!wall.scanner.camera;
  useEffect(() => {
    if (!video.current || background) return;
    let cam: CameraScanner | null = null;
    let stop = false;
    void startCamera({
      video: video.current,
      cameraId: camId,
      interval: isWall ? wall?.scanner.interval : 40,
      cooldown: isWall ? wall?.scanner.cooldown : 3,
      onScan: (code) => {
        setHit(true);
        setTimeout(() => setHit(false), 400);
        void submitScan(code, isWall ? 'wall' : 'phone');
      },
      onError: setErr,
    }).then((c) => {
      if (stop) c.stop();
      else {
        cam = c;
        camRef.current = c;
        setHasTorch(c.hasTorch);
      }
      void listCameras().then(setCams);
    });
    return () => {
      stop = true;
      cam?.stop();
      camRef.current = null;
    };
  }, [camId, isWall, wall, background]);

  return (
    <Sheet open onClose={onClose} title="Scannen">
      {background ? (
        <div className="card tinted row">
          <span className="live-dot" />
          <span className="strong">Kamera-Scanner ist bereit – Barcode vor die Kamera halten</span>
        </div>
      ) : (
      <>
        <div className="camera-box">
          <video ref={video} muted playsInline />
          <div className={`aim${hit ? ' hit' : ''}`}>
            <i className="scanline" />
          </div>
        </div>
        <div className="cam-controls">
          <IconButton
            icon="flashlight"
            label={torchOn ? 'Licht aus' : 'Licht an'}
            className={torchOn ? 'on' : ''}
            disabled={!hasTorch}
            onClick={() => void camRef.current?.torch(!torchOn).then((ok) => ok && setTorchOn(!torchOn))}
          />
          <button type="button" className={`shutter${snapping ? ' busy' : ''}`} aria-label="Foto aufnehmen und Barcode lesen" onClick={() => void snap()}>
            <span />
          </button>
          <IconButton icon="image" label="Foto aus der Galerie oder Kamera-App" onClick={() => photoInput.current?.click()} />
          <input ref={photoInput} type="file" accept="image/*" hidden onChange={(e) => (void fromPhoto(e.target.files?.[0]), (e.target.value = ''))} />
        </div>
        <div className="tiny muted center">Hält die Kamera den Code nicht fest? Auslöser tippen – dann wird ein scharfes Foto ausgewertet.</div>
      </>
      )}
      {err && <div className="small" style={{ color: 'var(--danger)' }}>{err}</div>}
      {cams.length > 1 && (
        <select
          className="select"
          value={camId ?? ''}
          onChange={(e) => {
            setCamId(e.target.value || null);
            if (e.target.value) localStorage.setItem('zw.camera', e.target.value);
            else localStorage.removeItem('zw.camera');
          }}
          aria-label="Kamera"
        >
          <option value="">Rückkamera (automatisch)</option>
          {cams.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      )}
      {recent.length > 0 && (
        <div className="list">
          {recent.map((r) => (
            <div key={r.scanId} className="list-item" style={{ minHeight: 44 }}>
              <Icon name={r.result === 'unknown' ? 'help' : r.result === 'ignored' || r.result === 'duplicate' ? 'info' : 'check'} className="muted" />
              <div className="grow ellipsis">
                <span className="strong">{r.item?.name ?? r.product?.name ?? r.barcode}</span>
                <span className="small muted">
                  {' '}
                  {r.result === 'added' ? 'hinzugefügt' : r.result === 'incremented' ? '+1' : r.result === 'ignored' ? 'schon auf der Liste' : r.result === 'duplicate' ? 'schon erfasst' : 'unbekannt'}
                </span>
              </div>
              {(r.result === 'added' || r.result === 'incremented') && (
                <Button size="small" variant="ghost" onClick={() => void act('POST', `/api/scan/${r.scanId}/undo`, {}, { topics: ['shopping', 'scans'], label: 'Rückgängig', ok: 'Rückgängig gemacht' }).then(() => setRecent((l) => l.filter((x) => x.scanId !== r.scanId)))}>
                  Rückgängig
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </Sheet>
  );
}

function ProductsSheet({ onClose, categories }: { onClose: () => void; categories: string[] }) {
  const [search, setSearch] = useState('');
  const q = useApi<Product[]>(['products', 'all', search], `/api/products?limit=200${search ? `&q=${encodeURIComponent(search)}` : ''}`);
  const [edit, setEdit] = useState<Product | null>(null);
  return (
    <Sheet open onClose={onClose} title="Gemerkte Produkte">
      <input className="input" placeholder="Suchen …" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="list">
        {(q.data ?? []).map((p) => (
          <div key={p.id} className="list-item click" onClick={() => setEdit(p)}>
            <Icon name={p.barcode ? 'scan' : 'history'} className="muted" />
            <div className="grow">
              <div className="strong ellipsis">{p.name}</div>
              <div className="small muted ellipsis">
                {p.category}
                {p.barcode ? ` · ${p.barcode}` : ''}
                {p.timesBought ? ` · ${p.timesBought}× gekauft` : ''}
              </div>
            </div>
          </div>
        ))}
      </div>
      {q.data && !q.data.length && <Empty icon="package" title="Noch keine Produkte" />}
      <Button
        variant="ghost"
        size="small"
        onClick={async () => {
          if (await confirmDialog({ title: 'Kaufhistorie löschen?', text: 'Vorschläge aus der Historie werden entfernt. Barcode-Zuordnungen bleiben.', ok: 'Löschen', danger: true }))
            await act('POST', '/api/products/reset-history', {}, { topics: ['products'], label: 'Historie löschen', ok: 'Historie gelöscht' });
        }}
      >
        Kaufhistorie löschen
      </Button>
      {edit && <ProductEdit p={edit} categories={categories} onClose={() => setEdit(null)} />}
    </Sheet>
  );
}

function ProductEdit({ p, categories, onClose }: { p: Product; categories: string[]; onClose: () => void }) {
  const [d, setD] = useState({ name: p.name, category: p.category, brand: p.brand, unit: p.unit, barcode: p.barcode });
  return (
    <Sheet
      open
      onClose={onClose}
      title="Produkt"
      footer={
        <>
          <IconButton
            icon="trash-2"
            label="Vergessen"
            onClick={async () => {
              const r = await act('DELETE', `/api/products/${p.id}`, undefined, { topics: ['products'], label: 'Produkt vergessen', ok: 'Vergessen' });
              if (r.ok) onClose();
            }}
          />
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            variant="primary"
            onClick={async () => {
              const r = await act('PATCH', `/api/products/${p.id}`, d, { topics: ['products', 'shopping'], label: 'Produkt ändern', ok: 'Gespeichert' });
              if (r.ok) onClose();
            }}
          >
            Speichern
          </Button>
        </>
      }
    >
      <Field label="Name">
        <input className="input" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
      </Field>
      <Field label="Kategorie">
        <select className="select" value={d.category} onChange={(e) => setD({ ...d, category: e.target.value })}>
          {[...new Set([...categories, d.category])].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Field>
      <Field label="Marke">
        <input className="input" value={d.brand ?? ''} onChange={(e) => setD({ ...d, brand: e.target.value || null })} />
      </Field>
      <Field label="Barcode">
        <input className="input num" value={d.barcode ?? ''} inputMode="numeric" onChange={(e) => setD({ ...d, barcode: e.target.value || null })} />
      </Field>
    </Sheet>
  );
}
