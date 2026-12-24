/** Einkaufsliste: Schnelleingabe mit Vorschlägen, Kategorien, Abhaken, Scannen (Kamera dauerhaft), unbekannte Barcodes. */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Person, Product, ShoppingItem, ShoppingTrip, UnknownScan } from '@shared/types';
import { SHOPPING_CATEGORIES } from '@shared/settings';
import { autoSplit, formatQty, guessCategory, parseQuickInput, UNITS } from '@shared/shopping';
import { act } from '../../lib/actions';
import { fileUrl, get, uuid } from '../../lib/api';
import { addToList, patchInList, removeFromList, useApi } from '../../lib/query';
import { scrollPageTop } from '../../lib/scroll';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { ago } from '../../lib/format';
import { buzz, burst, confetti, sfx } from '../../lib/fx';
import { startHidScanner } from '../../lib/scanner';
import { PageHead, useModules, useOutbox } from '../../shell/Shell';
import { LIST_ID, ShareButton, ShareSheet, type RefTarget } from '../chat/share';
import { AssignSheet, submitScan } from '../../shell/ScanHost';
import { ScanScreen } from './ScanScreen';
import { Icon } from '../../ui/icons';
import { Avatar, Button, Empty, Field, IconButton, Menu, Popover, Segmented, Sheet, Skeleton, chooseDialog, confirmDialog, useLongPress, NumInput } from '../../ui/kit';
import { PhotoField } from '../../ui/PhotoField';
import { Fab } from '../../ui/Fab';
import { useNewParam } from '../../lib/deeplink';
import { toast } from '../../lib/toast';

const KEY = ['shopping'];
// Finanzen nur laden, wenn wirklich ein Beleg fotografiert wird
const ReceiptFlow = lazy(() => import('../finance/Receipts').then((m) => ({ default: m.ReceiptFlow })));

function focusQuick() {
  const el = document.getElementById('shop-quick') as HTMLInputElement | null;
  scrollPageTop(true);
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
  const closeScan = useCallback(() => setScanOpen(false), []);
  const tripQ = useApi<{ trip: ShoppingTrip | null }>(['shopping', 'trip'], '/api/shopping/trip');
  const trip = tripQ.data?.trip ?? null;
  const [tripSetup, setTripSetup] = useState<'start' | 'edit' | null>(null);
  const [tripView, setTripView] = useState<'mine' | 'all'>('mine');
  const [assign, setAssign] = useState<{ scanId: string; barcode: string } | null>(null);
  const [productsOpen, setProductsOpen] = useState(false);
  const [share, setShare] = useState<RefTarget | null>(null);
  const modules = useModules();
  const hidden = useHidden();
  const cam = useRef<HTMLInputElement>(null);
  const [receipt, setReceipt] = useState<File | null>(null);
  const receipts = !isWall && modules.includes('office') && !hidden('office.finance') && !hidden('finance.receipts');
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

  // Einkaufsmodus: wer hat welche Kategorie, Fortschritt seit Start
  const myId = me.user?.id ?? null;
  const split = trip?.mode === 'split';
  const ownerOf = (cat: string) => (split ? (trip!.split[cat] ?? null) : null);
  const mineOnly = split && tripView === 'mine' && !!myId;
  const shownGroups = mineOnly ? grouped.filter(([c]) => !ownerOf(c) || ownerOf(c) === myId) : grouped;
  const tripDone = trip ? done.filter((i) => (i.doneAt ?? '') >= trip.startedAt) : [];
  const countFor = (list: ShoppingItem[]) => (mineOnly ? list.filter((i) => { const o = ownerOf(cats.includes(i.category) ? i.category : 'Sonstiges'); return !o || o === myId; }).length : list.length);
  const tripOpenN = countFor(open);
  const tripDoneN = countFor(tripDone);
  useWakeLock(!!trip && !isWall);

  const endTrip = async () => {
    const v = await chooseDialog({
      title: 'Einkauf beenden?',
      choices: [
        ...(done.length ? [{ value: 'clear', label: 'Beenden + Abgehakte entfernen', variant: 'primary' as const }] : []),
        { value: 'end', label: 'Nur beenden', variant: done.length ? undefined : ('primary' as const) },
      ],
    });
    if (!v) return;
    await act('POST', '/api/shopping/trip/end', {}, { topics: ['shopping'], label: 'Einkauf beenden', silent: true });
    if (v === 'clear') await clearDone();
  };

  const check = async (i: ShoppingItem, doneNow: boolean) => {
    buzz(10);
    if (doneNow) {
      burst('sparkle', null, 8);
      sfx.pop();
      if (open.length === 1 && open[0].id === i.id) setTimeout(() => confetti({ count: 120 }), 200);
      else if (mineOnly && tripOpenN === 1 && countFor([i]) === 1) {
        setTimeout(() => confetti({ count: 90 }), 200);
        toast('Dein Teil ist geschafft');
      }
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
            {!trip && open.length > 0 && !hidden('shopping.trip') && (
              <Button size="small" variant="soft" icon="shopping-basket" onClick={() => setTripSetup('start')}>
                Einkaufen
              </Button>
            )}
            <Menu
              items={[
                { label: 'Einkauf aufteilen', icon: 'shuffle', onClick: () => setTripSetup('edit'), hidden: !trip || me.members.length < 2 },
                { label: 'Einkauf beenden', icon: 'x-circle', onClick: () => void endTrip(), hidden: !trip },
                { label: 'Im Chat teilen', icon: 'share-chat', onClick: () => setShare({ type: 'list', id: LIST_ID }), hidden: !canShare },
                { label: 'Erledigte entfernen', icon: 'trash-2', onClick: () => void clearDone(), hidden: !done.length },
                { label: 'Gemerkte Produkte', icon: 'package', onClick: () => setProductsOpen(true), hidden: hidden('shopping.products') },
              ]}
            />
          </>
        }
      />
      <div className={`col${trip ? ' shop-trip' : ''}`} style={{ gap: 12 }}>
        {trip && (
          <TripBar
            trip={trip}
            members={me.members}
            openN={tripOpenN}
            doneN={tripDoneN}
            view={tripView}
            onView={setTripView}
            onEnd={() => void endTrip()}
          />
        )}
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
        {mineOnly && grouped.length > 0 && !shownGroups.length && (
          <Empty icon="party-popper" title="Dein Teil ist geschafft">
            {open.length} Artikel hat noch die andere Person.
          </Empty>
        )}
        {shownGroups.map(([cat, items]) => (
          <div key={cat} className="shop-cat">
            <h3>
              {split && ownerOf(cat) && <Avatar person={me.members.find((m) => m.id === ownerOf(cat))} size="small" />}
              {cat}
            </h3>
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
      {scanOpen && <ScanScreen onClose={closeScan} />}
      {assign && <AssignSheet scan={assign} onClose={() => setAssign(null)} />}
      {tripSetup && (
        <TripSheet
          edit={tripSetup === 'edit' ? trip : null}
          members={me.members}
          me={myId}
          groups={grouped.map(([c, l]) => [c, l.length] as [string, number])}
          onClose={() => setTripSetup(null)}
        />
      )}
      {productsOpen && <ProductsSheet onClose={() => setProductsOpen(false)} categories={cats} />}
      <Fab
        label="Hinzufügen"
        actions={[
          { label: 'Beleg fotografieren', icon: 'receipt', onClick: () => cam.current?.click(), hidden: !receipts },
          { label: 'Barcode scannen', icon: 'scan', onClick: () => setScanOpen(true), hidden: hidden('shopping.scan') },
          { label: 'Gemerkte Produkte', icon: 'package', onClick: () => setProductsOpen(true), hidden: hidden('shopping.products') },
          { label: 'Artikel eintippen', icon: 'pencil', onClick: focusQuick },
        ]}
      />
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => (setReceipt(e.target.files?.[0] ?? null), (e.target.value = ''))} />
      {receipt && (
        <Suspense fallback={null}>
          <ReceiptFlow file={receipt} onClose={() => setReceipt(null)} />
        </Suspense>
      )}
    </>
  );
}

/** Bildschirm bleibt beim Einkaufen an */
function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on) return;
    type Lock = { release(): Promise<void> };
    const wl = (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<Lock> } }).wakeLock;
    if (!wl) return;
    let lock: Lock | null = null;
    let off = false;
    const get = () => {
      if (document.visibilityState !== 'visible') return;
      void wl
        .request('screen')
        .then((l) => (off ? void l.release() : (lock = l)))
        .catch(() => undefined);
    };
    get();
    document.addEventListener('visibilitychange', get);
    return () => {
      off = true;
      document.removeEventListener('visibilitychange', get);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

function TripBar({ trip, members, openN, doneN, view, onView, onEnd }: { trip: ShoppingTrip; members: Person[]; openN: number; doneN: number; view: 'mine' | 'all'; onView: (v: 'mine' | 'all') => void; onEnd: () => void }) {
  const total = openN + doneN;
  const pct = total ? Math.round((doneN / total) * 100) : 100;
  const split = trip.mode === 'split';
  return (
    <div className="trip-bar card">
      <div className="row">
        <Icon name={split ? 'shuffle' : 'users'} />
        <div className="grow">
          <div className="strong">{split ? 'Einkauf aufgeteilt' : 'Gemeinsamer Einkauf'}</div>
          <div className="small muted num">
            {doneN} von {total} im Wagen
          </div>
        </div>
        {split && members.length > 1 && (
          <span className="trip-who">
            {members.map((m) => (
              <Avatar key={m.id} person={m} size="small" />
            ))}
          </span>
        )}
        <Button size="small" onClick={onEnd}>
          Beenden
        </Button>
      </div>
      <div className="trip-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Fortschritt">
        <i style={{ width: `${pct}%` }} />
      </div>
      {split && (
        <Segmented<'mine' | 'all'>
          value={view}
          onChange={onView}
          label="Anzeige"
          options={[
            { value: 'mine', label: 'Meins' },
            { value: 'all', label: 'Alles' },
          ]}
        />
      )}
    </div>
  );
}

/** Einkauf starten: zusammen (eine Liste) oder Kategorien auf beide verteilen */
function TripSheet({ edit, members, me, groups, onClose }: { edit: ShoppingTrip | null; members: Person[]; me: string | null; groups: Array<[string, number]>; onClose: () => void }) {
  const two = members.length >= 2;
  const [a, b] = [members.find((m) => m.id === me) ?? members[0], members.find((m) => m.id !== me) ?? members[1]];
  const [mode, setMode] = useState<ShoppingTrip['mode'] | null>(edit ? 'split' : two ? null : 'together');
  const [split, setSplit] = useState<Record<string, string>>(() => {
    const auto = two ? autoSplit(groups, a.id, b.id) : {};
    return edit ? { ...auto, ...edit.split } : auto;
  });
  const [busy, setBusy] = useState(false);
  const sum = (uid: string) => groups.reduce((n, [c, k]) => n + (split[c] === uid ? k : 0), 0);
  const go = async (m: ShoppingTrip['mode']) => {
    setBusy(true);
    const r = edit
      ? await act('PATCH', '/api/shopping/trip', { mode: m, split }, { topics: ['shopping'], label: 'Aufteilung ändern', silent: true })
      : await act('POST', '/api/shopping/trip', { mode: m, split: m === 'split' ? split : undefined }, { topics: ['shopping'], label: 'Einkauf starten', silent: true });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={edit ? 'Einkauf aufteilen' : 'Einkaufen'}
      footer={
        mode === 'split' ? (
          <>
            <Button onClick={() => (edit ? onClose() : setMode(null))}>{edit ? 'Abbrechen' : 'Zurück'}</Button>
            <Button variant="primary" loading={busy} onClick={() => void go('split')}>
              {edit ? 'Speichern' : 'Los geht’s'}
            </Button>
          </>
        ) : undefined
      }
    >
      {mode === null && (
        <div className="trip-modes">
          <button type="button" className="trip-mode" onClick={() => void go('together')} disabled={busy}>
            <span className="trip-mode-ic">
              <Icon name="users" size={26} />
            </span>
            <span className="grow">
              <span className="strong">Zusammen einkaufen</span>
              <span className="small muted">Eine gemeinsame Checkliste</span>
            </span>
            <Icon name="chevron-right" className="muted" />
          </button>
          <button type="button" className="trip-mode" onClick={() => setMode('split')} disabled={busy || !groups.length}>
            <span className="trip-mode-ic">
              <Icon name="shuffle" size={26} />
            </span>
            <span className="grow">
              <span className="strong">Aufteilen</span>
              <span className="small muted">Kategorien auf euch beide verteilen</span>
            </span>
            <Icon name="chevron-right" className="muted" />
          </button>
        </div>
      )}
      {mode === 'together' && !two && (
        <Button variant="primary" block loading={busy} onClick={() => void go('together')}>
          Einkauf starten
        </Button>
      )}
      {mode === 'split' && two && (
        <>
          <div className="trip-sums">
            {[a, b].map((p) => (
              <span key={p.id} className="trip-sum">
                <Avatar person={p} size="small" />
                <span className="strong">{p.name.split(' ')[0]}</span>
                <span className="muted num">{sum(p.id)} Artikel</span>
              </span>
            ))}
          </div>
          <div className="list trip-split">
            {groups.map(([cat, n]) => (
              <div key={cat} className="list-item">
                <div className="grow">
                  <div className="strong">{cat}</div>
                  <div className="small muted num">{n} Artikel</div>
                </div>
                <div className="trip-pick" role="group" aria-label={`${cat}: wer?`}>
                  {[a, b].map((p) => (
                    <button key={p.id} type="button" className="chip" aria-pressed={split[cat] === p.id} aria-label={`${cat}: ${p.name}`} onClick={() => setSplit({ ...split, [cat]: p.id })}>
                      <Avatar person={p} size="small" />
                      {p.name.split(' ')[0]}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <Button variant="ghost" size="small" icon="shuffle" onClick={() => setSplit(autoSplit(groups, a.id, b.id))}>
            Automatisch verteilen
          </Button>
        </>
      )}
    </Sheet>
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
