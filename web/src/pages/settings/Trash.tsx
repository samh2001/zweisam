/** Papierkorb: Gelöschtes aus allen Bereichen wiederherstellen oder endgültig löschen. */
import { useState } from 'react';
import { MODULES, type ModuleKey } from '@shared/settings';
import type { TrashItem, TrashType } from '@shared/types';
import { act } from '../../lib/actions';
import { useApi } from '../../lib/query';
import { ago } from '../../lib/format';
import { fmtDate } from '@shared/dates';
import { Icon } from '../../ui/icons';
import { Button, Empty, ErrorBox, Help, IconButton, Skeleton, confirmDialog } from '../../ui/kit';

/** Wiederherstellen über die Route des jeweiligen Bereichs */
const RESTORE: Record<TrashType, (id: string) => [string, unknown, string[]]> = {
  task: (id) => [`/api/tasks/${id}/restore`, {}, ['tasks']],
  event: (id) => [`/api/calendar/events/${encodeURIComponent(`l:${id}`)}/restore`, { scope: 'all' }, ['calendar']],
  dish: (id) => [`/api/dishes/${id}/restore`, {}, ['meals']],
  shopping: (id) => ['/api/shopping/restore', { ids: [id] }, ['shopping']],
  pin: (id) => [`/api/pins/${id}/restore`, {}, ['pins']],
  countdown: (id) => [`/api/countdowns/${id}/restore`, {}, ['pins']],
  doc: (id) => [`/api/documents/${id}/restore`, {}, ['documents']],
  case: (id) => [`/api/cases/${id}/restore`, {}, ['cases']],
  tx: (id) => [`/api/finance/tx/${id}/restore`, {}, ['finance']],
  rule: (id) => [`/api/rules/${id}/restore`, {}, ['rules']],
  aim: (id) => [`/api/goals/${id}/restore`, {}, ['goals']],
  receipt: (id) => [`/api/finance/receipts/${id}/restore`, {}, ['finance']],
};

const KIND: Record<TrashType, string> = {
  task: 'Aufgabe',
  event: 'Termin',
  dish: 'Rezept',
  shopping: 'Einkauf',
  pin: 'Notiz',
  countdown: 'Countdown',
  doc: 'Dokument',
  case: 'Vorgang',
  tx: 'Buchung',
  receipt: 'Beleg',
  rule: 'Regel',
  aim: 'Ziel',
};

const FEW = 6;

export function TrashSettings() {
  const q = useApi<{ items: TrashItem[]; days: number }>(['trash'], '/api/trash');
  const [open, setOpen] = useState<Set<ModuleKey>>(new Set());
  if (q.error) return <ErrorBox error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton rows={4} />;
  const { items, days } = q.data;
  const areas = (Object.keys(MODULES) as ModuleKey[]).filter((a) => items.some((i) => i.area === a));

  const restore = (i: TrashItem) => {
    const [url, body, topics] = RESTORE[i.type](i.id);
    void act('POST', url, body, { topics: [...topics, 'trash'], label: 'Wiederherstellen', ok: `„${i.title}“ ist wieder da` });
  };
  const purge = async (i: TrashItem) => {
    const ok = await confirmDialog({ title: 'Endgültig löschen?', text: `„${i.title}“ lässt sich danach nicht mehr wiederherstellen.`, ok: 'Endgültig löschen', danger: true });
    if (ok) void act('DELETE', `/api/trash/${i.type}/${i.id}`, null, { topics: ['trash'], label: 'Endgültig löschen' });
  };
  const empty = async () => {
    const ok = await confirmDialog({
      title: 'Papierkorb leeren?',
      text: `${items.length} ${items.length === 1 ? 'Eintrag wird' : 'Einträge werden'} endgültig gelöscht.`,
      ok: 'Leeren',
      danger: true,
    });
    if (ok) void act('DELETE', '/api/trash', null, { topics: ['trash'], label: 'Papierkorb leeren', ok: 'Papierkorb geleert' });
  };

  if (!items.length) {
    return (
      <Empty icon="trash-2" title="Der Papierkorb ist leer" mood="sleepy">
        <span className="small muted">Gelöschtes bleibt {days} Tage hier.</span>
      </Empty>
    );
  }

  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row trash-head">
        <span className="small muted grow">
          {items.length} {items.length === 1 ? 'Eintrag' : 'Einträge'} · {days} Tage aufbewahrt
        </span>
        <Help>Gelöschtes bleibt {days} Tage im Papierkorb und wird danach automatisch endgültig entfernt. Private Einträge der anderen Person siehst du hier nicht.</Help>
      </div>
      {areas.map((a) => {
        const list = items.filter((i) => i.area === a);
        const all = open.has(a) || list.length <= FEW + 1;
        return (
          <div key={a} className="card trash-area">
            <div className="row trash-area-head">
              <span className="trash-ic"><Icon name={MODULES[a].icon} size={16} /></span>
              <span className="strong grow">{MODULES[a].short}</span>
              <span className="tiny muted">{list.length}</span>
            </div>
            {(all ? list : list.slice(0, FEW)).map((i) => (
              <div key={`${i.type}:${i.id}`} className="trash-row">
                <div className="grow trash-text">
                  <div className="trash-title">{i.title}</div>
                  <div className="tiny muted">
                    {KIND[i.type]}
                    {i.sub ? ` · ${/^\d{4}-\d{2}-\d{2}$/.test(i.sub) ? fmtDate(i.sub, { short: true }) : i.sub}` : ''} · gelöscht {ago(i.deletedAt)} · noch {left(i.deletedAt, days)}
                  </div>
                </div>
                <IconButton icon="undo" label="Wiederherstellen" onClick={() => restore(i)} />
                <IconButton icon="x" label="Endgültig löschen" onClick={() => void purge(i)} />
              </div>
            ))}
            {!all && (
              <Button variant="ghost" size="small" block onClick={() => setOpen((s) => new Set(s).add(a))}>
                Alle {list.length} zeigen
              </Button>
            )}
          </div>
        );
      })}
      <Button variant="outline" icon="trash-2" block className="trash-empty" onClick={() => void empty()}>
        Papierkorb leeren
      </Button>
    </div>
  );
}

function left(deletedAt: string, days: number) {
  const d = Math.max(0, Math.ceil(days - (Date.now() - Date.parse(deletedAt)) / 86400_000));
  return d === 1 ? '1 Tag' : `${d} Tage`;
}
