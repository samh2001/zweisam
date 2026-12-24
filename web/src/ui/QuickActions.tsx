/** Schnellaktionen im Plus der Übersicht: Menü und Auswahl/Reihenfolge (je Person, auch unter Einstellungen → Aussehen) */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { DEFAULT_QUICK, QUICK_ACTIONS, QUICK_KEYS, QUICK_MAX, type QuickKey } from '@shared/quick';
import { act } from '../lib/actions';
import { canCall, startCall } from '../lib/call';
import { useHidden } from '../lib/hidden';
import { useSession } from '../lib/session';
import { useModules } from '../shell/Shell';
import { Fab } from './Fab';
import { Icon } from './icons';
import { Button, IconButton, Sheet } from './kit';
import { openNudge } from './Nudge';
import { scanReceipt, useCanScanReceipt } from './ReceiptScan';

/** Welche Aktionen gibt es für mich gerade (Bereich an, nicht ausgeblendet)? */
function useAvailable(): (k: QuickKey) => boolean {
  const { me, isWall } = useSession();
  const modules = useModules();
  const hidden = useHidden();
  const receipt = useCanScanReceipt(modules);
  const both = !isWall && !!me.user && me.members.length > 1;
  const phone = both && modules.includes('chat') && !hidden('chat.call') && canCall();
  const money = !isWall && (modules.includes('office') || modules.includes('finance')) && !hidden('office.finance');
  const map: Record<QuickKey, boolean> = {
    request: both,
    nudge: both,
    smoke: modules.includes('smoke'),
    receipt,
    shopping: modules.includes('shopping'),
    event: modules.includes('calendar'),
    task: modules.includes('tasks'),
    note: modules.includes('board'),
    star: both && modules.includes('stars'),
    expense: money,
    income: money,
    meal: modules.includes('meals'),
    barcode: modules.includes('shopping') && !hidden('shopping.scan'),
    goal: modules.includes('goals'),
    rule: modules.includes('rules'),
    case: modules.includes('office') && !hidden('office.cases'),
    document: modules.includes('office') && me.household.documents.enabled,
    videocall: phone,
    call: phone,
    location: modules.includes('location'),
  };
  return (k) => map[k];
}

const PATHS: Partial<Record<QuickKey, string>> = {
  smoke: '/rauchen?neu=1',
  shopping: '/einkauf?neu=1',
  event: '/kalender?neu=1',
  task: '/aufgaben?neu=1',
  note: '/pinnwand?neu=1',
  star: '/sterne?neu=1',
  expense: '/finanzen?neu=expense',
  income: '/finanzen?neu=income',
  meal: '/essen?neu=1',
  barcode: '/einkauf?neu=scan',
  goal: '/ziele?neu=1',
  rule: '/regeln?neu=1',
  case: '/buero?neu=1',
  document: '/buero/dokumente?neu=1',
  location: '/standort',
};

export function QuickFab() {
  const { me } = useSession();
  const nav = useNavigate();
  const available = useAvailable();
  const [edit, setEdit] = useState(false);
  const run = (k: QuickKey) => {
    if (k === 'request' || k === 'nudge') openNudge(k);
    else if (k === 'receipt') scanReceipt();
    else if (k === 'call' || k === 'videocall') void startCall(k === 'videocall');
    else nav(PATHS[k]!);
  };
  const list = (me.user?.quick ?? DEFAULT_QUICK).filter(available).slice(0, QUICK_MAX);
  return (
    <>
      <Fab label="Schnell hinzufügen" actions={list.map((k) => ({ ...QUICK_ACTIONS[k], onClick: () => run(k) }))} onEdit={() => setEdit(true)} />
      {edit && (
        <Sheet open onClose={() => setEdit(false)} title="Schnellaktionen">
          <QuickEditor />
        </Sheet>
      )}
    </>
  );
}

export function QuickEditor() {
  const { me } = useSession();
  const available = useAvailable();
  // sofort anzeigen und beim schnellen Tippen auf dem eigenen Stand weiterbauen, nicht auf dem vom Server
  const [draft, setDraft] = useState<QuickKey[] | null | undefined>(undefined);
  const seq = useRef(0);
  const stored = draft === undefined ? (me.user?.quick ?? null) : draft;
  const all = stored ?? DEFAULT_QUICK;
  const list = all.filter(available);
  const others = QUICK_KEYS.filter((k) => available(k) && !list.includes(k));
  const save = async (next: QuickKey[] | null) => {
    const n = ++seq.current;
    // gerade nicht verfügbare (Bereich aus) behalten – sie kommen mit dem Bereich zurück
    const quick = next && [...next, ...all.filter((k) => !available(k))];
    setDraft(quick);
    await act('PATCH', '/api/me/profile', { quick }, { topics: ['users', 'me'], label: 'Schnellaktionen', ok: quick ? undefined : 'Standard wiederhergestellt' });
    if (seq.current === n) setDraft(undefined);
  };
  const move = (i: number, dir: -1 | 1) => {
    const l = [...list];
    [l[i], l[i + dir]] = [l[i + dir], l[i]];
    void save(l);
  };
  const full = list.length >= QUICK_MAX;
  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="col" role="list" aria-label="Im Plus">
        {list.map((k, i) => {
          const { label, icon } = QUICK_ACTIONS[k];
          return (
            <div key={k} role="listitem" className="row nav-order-row">
              <Icon name={icon} size={20} className="muted" />
              <span className="grow">{label}</span>
              <IconButton icon="chevron-up" label={`${label} nach oben`} size="small" disabled={i === 0} onClick={() => move(i, -1)} />
              <IconButton icon="chevron-down" label={`${label} nach unten`} size="small" disabled={i === list.length - 1} onClick={() => move(i, 1)} />
              <IconButton icon="minus" label={`${label} entfernen`} size="small" disabled={list.length <= 1} onClick={() => void save(list.filter((x) => x !== k))} />
            </div>
          );
        })}
      </div>
      {others.length > 0 && (
        <>
          <div className="palette-sub">{full ? `Voll (${QUICK_MAX}) – erst etwas entfernen` : 'Hinzufügen'}</div>
          <div className="chips wrap">
            {others.map((k) => (
              <button key={k} type="button" className="chip" disabled={full} aria-label={`${QUICK_ACTIONS[k].label} hinzufügen`} onClick={() => void save([...list, k])}>
                <Icon name={QUICK_ACTIONS[k].icon} size={15} /> {QUICK_ACTIONS[k].label}
              </button>
            ))}
          </div>
        </>
      )}
      {stored && (
        <Button size="small" variant="ghost" onClick={() => void save(null)}>
          Standard wiederherstellen
        </Button>
      )}
    </div>
  );
}
