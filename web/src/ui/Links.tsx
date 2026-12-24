/**
 * „Verknüpft“: Einträge miteinander verbinden (Notiz ↔ Termin, Aufgabe ↔ Rezept …). Antippen öffnet den anderen Eintrag.
 * Bei neuen Einträgen (noch ohne ID) werden die Verknüpfungen gemerkt und nach dem Speichern angelegt (`saveLinks`).
 */
import { lazy, Suspense, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ChatRef, ChatRefType, LinkItem } from '@shared/types';
import { act } from '../lib/actions';
import { api, fileUrl } from '../lib/api';
import { useApi } from '../lib/query';
import { useSession } from '../lib/session';
import { useHidden } from '../lib/hidden';
import { dateOf, dayLabel, timeOf } from '../lib/format';
import { Icon } from './icons';
import { Button, IconButton, Sheet } from './kit';
import { REF_META, useRefPreview } from '../pages/chat/share';

const RefPicker = lazy(() => import('../pages/chat/parts').then((m) => ({ default: m.RefPicker })));

export interface PendingLink {
  type: ChatRefType;
  id: string;
  title?: string;
  sub?: string;
}

/** Arten zum Verknüpfen (wie „Aus der App“ im Chat), je mit dem Bereich zum Ausblenden */
const LINKABLE: Array<{ key: ChatRefType; label: string; part: string; hide?: (o: { docs: boolean }) => boolean }> = [
  { key: 'event', label: 'Termin', part: 'calendar' },
  { key: 'task', label: 'Aufgabe', part: 'tasks' },
  { key: 'pin', label: 'Notiz', part: 'board' },
  { key: 'dish', label: 'Rezept', part: 'meals.recipes' },
  { key: 'shopping', label: 'Einkauf', part: 'shopping' },
  { key: 'countdown', label: 'Countdown', part: 'board.countdowns' },
  { key: 'doc', label: 'Dokument', part: 'board.docs', hide: (o) => !o.docs },
  { key: 'waste', label: 'Müll', part: 'waste' },
  { key: 'case', label: 'Antrag', part: 'office.cases' },
  { key: 'tx', label: 'Buchung', part: 'office.finance' },
  { key: 'goal', label: 'Sparziel', part: 'finance.plan' },
  { key: 'rule', label: 'Regel', part: 'rules' },
  { key: 'aim', label: 'Ziel', part: 'goals' },
];

/** Nach dem Anlegen eines Eintrags die gemerkten Verknüpfungen speichern */
export async function saveLinks(type: ChatRefType, id: string, list: PendingLink[]) {
  for (const l of list) await api('POST', '/api/links', { from: { type, id }, to: { type: l.type, id: l.id } }).catch(() => undefined);
}

export function LinkedItems({
  type,
  id,
  pending,
  onPending,
  quick,
  createTitle,
}: {
  type: ChatRefType;
  /** null = neuer Eintrag (Verknüpfungen werden gemerkt) */
  id: string | null;
  pending?: PendingLink[];
  onPending?: (l: PendingLink[]) => void;
  /** Art mit eigenem Knopf (z. B. „Termin verknüpfen“ an der Notiz) */
  quick?: ChatRefType;
  /** Titelvorschlag, wenn dabei ein neuer Termin/eine neue Aufgabe angelegt wird */
  createTitle?: string;
}) {
  const nav = useNavigate();
  const { me } = useSession();
  const hidden = useHidden();
  const q = useApi<{ items: LinkItem[] }>(['links', type, id], id ? `/api/links?type=${type}&id=${encodeURIComponent(id)}` : null);
  const [choose, setChoose] = useState(false);
  const [picking, setPicking] = useState<ChatRefType | null>(null);
  const docs = me.household.documents.enabled;
  const kinds = LINKABLE.filter((a) => !a.hide?.({ docs }) && !hidden(a.part));
  const items = q.data?.items ?? [];
  const taken = [id ?? '', ...items.map((i) => i.ref.id), ...(pending ?? []).map((p) => p.id)];

  const add = async (ref: PendingLink) => {
    setPicking(null);
    if (!id) {
      if (!taken.includes(ref.id)) onPending?.([...(pending ?? []), ref]);
      return;
    }
    await act('POST', '/api/links', { from: { type, id }, to: { type: ref.type, id: ref.id } }, { topics: ['links', 'activity', 'pins'], label: 'Verknüpfen', ok: 'Verknüpft' });
  };
  const remove = async (l: LinkItem) => {
    await act('DELETE', `/api/links/${l.id}`, undefined, { topics: ['links', 'activity', 'pins'], label: 'Verknüpfung lösen' });
  };

  return (
    <div className="links">
      {items.map((l) => (
        <LinkRow key={l.id} type={l.ref.type} title={l.ref.title} sub={l.ref.sub} color={l.ref.color} image={l.ref.image} done={l.ref.state === 'done'} doneInfo={l.ref.done} onOpen={l.ref.link ? () => nav(l.ref.link!) : undefined} onRemove={() => void remove(l)} />
      ))}
      {(pending ?? []).map((p) => (
        <PendingRow key={p.id} p={p} onRemove={() => onPending?.((pending ?? []).filter((x) => x.id !== p.id))} />
      ))}
      <div className="row wrap links-add">
        {quick && !hidden(LINKABLE.find((a) => a.key === quick)?.part ?? '') && (
          <Button size="small" icon={REF_META[quick].icon} onClick={() => setPicking(quick)}>
            {REF_META[quick].label} verknüpfen
          </Button>
        )}
        <Button size="small" icon="link" onClick={() => setChoose(true)}>
          {quick ? 'Anderes' : 'Verknüpfen'}
        </Button>
      </div>
      <Sheet open={choose} onClose={() => setChoose(false)} title="Verknüpfen mit …">
        <div className="plus-grid app" role="menu" aria-label="Verknüpfen mit">
          {kinds.map((k) => (
            <button
              key={k.key}
              type="button"
              role="menuitem"
              className="plus-tile"
              onClick={() => {
                setChoose(false);
                setPicking(k.key);
              }}
            >
              <span className="plus-ic">
                <Icon name={REF_META[k.key].icon} size={24} />
              </span>
              <span className="plus-label">{k.label}</span>
            </button>
          ))}
        </div>
      </Sheet>
      {picking && (
        <Suspense fallback={null}>
          <RefPicker
            type={picking}
            title={`${REF_META[picking].label} verknüpfen`}
            pickIcon="link"
            noWhole
            exclude={taken}
            createTitle={createTitle}
            onClose={() => setPicking(null)}
            onPick={(r) => void add({ type: r.type, id: r.id, title: r.title, sub: r.sub })}
          />
        </Suspense>
      )}
    </div>
  );
}

/** Nur ansehen (z. B. in den Termin-Details): verknüpfte Einträge, Aufgaben mit „Erledigt von …“ */
export function LinkedList({ type, id }: { type: ChatRefType; id: string }) {
  const nav = useNavigate();
  const q = useApi<{ items: LinkItem[] }>(['links', type, id], `/api/links?type=${type}&id=${encodeURIComponent(id)}`);
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <div className="links">
      {items.map(({ id: key, ref: r }) => (
        <LinkRow key={key} type={r.type} title={r.title} sub={r.sub} color={r.color} image={r.image} done={r.state === 'done'} doneInfo={r.done} onOpen={r.link ? () => nav(r.link!) : undefined} />
      ))}
    </div>
  );
}

function PendingRow({ p, onRemove }: { p: PendingLink; onRemove: () => void }) {
  // frisch angelegt (ohne Titel aus der Auswahl): Titel nachladen
  const prev = useRefPreview(p.title ? null : { type: p.type, id: p.id });
  return <LinkRow type={p.type} title={p.title ?? prev.data?.title ?? REF_META[p.type].label} sub={p.sub ?? prev.data?.sub ?? null} onRemove={onRemove} />;
}

function LinkRow({
  type,
  title,
  sub,
  color,
  image,
  done,
  doneInfo,
  onOpen,
  onRemove,
}: {
  type: ChatRefType;
  title: string;
  sub?: string | null;
  color?: string | null;
  image?: string | null;
  done?: boolean;
  doneInfo?: ChatRef['done'];
  onOpen?: () => void;
  onRemove?: () => void;
}) {
  const meta = REF_META[type];
  const { person } = useSession();
  const by = doneInfo?.by ? person(doneInfo.by)?.name.split(' ')[0] : null;
  const at = doneInfo?.at ? `${dayLabel(dateOf(doneInfo.at))}, ${timeOf(doneInfo.at)}` : null;
  return (
    <div className={`link-row${done ? ' done' : ''}`}>
      <button type="button" className="link-open" onClick={onOpen} disabled={!onOpen} aria-label={`${meta.label}: ${title} öffnen`}>
        {image ? (
          <img className="link-img" src={fileUrl(image)} alt="" loading="lazy" />
        ) : (
          <span className="link-ic" style={color ? ({ '--rc': color } as CSSProperties) : undefined}>
            <Icon name={doneInfo ? 'check' : meta.icon} size={17} strokeWidth={doneInfo ? 3 : undefined} />
          </span>
        )}
        <span className="grow link-text">
          <span className="link-title">{title}</span>
          {doneInfo ? (
            <span className="link-sub link-done">{[by ? `Erledigt von ${by}` : 'Erledigt', at].filter(Boolean).join(' · ')}</span>
          ) : (
            <span className="link-sub">{[meta.label, sub].filter(Boolean).join(' · ')}</span>
          )}
        </span>
        {onOpen && <Icon name="chevron-right" size={16} className="muted" />}
      </button>
      {onRemove && <IconButton icon="x" size="small" label={`Verknüpfung mit „${title}“ lösen`} onClick={onRemove} />}
    </div>
  );
}
