/** Rauchen: Daten und der Bogen mit den zwei großen Knöpfen (auch für Widget und Schnellwahl). */
import type { SmokeData, SmokeKind } from '@shared/types';
import { SMOKE_KINDS } from '@shared/smoke';
import { act } from '../../lib/actions';
import { uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { toast } from '../../lib/toast';
import { Icon } from '../../ui/icons';
import { Sheet } from '../../ui/kit';

export const useSmoke = () => useApi<SmokeData>(['smoke'], '/api/smoke');

export const removeSmoke = (id: string) => act('DELETE', `/api/smoke/${id}`, undefined, { topics: ['smoke'], label: 'Eintrag entfernen' });

async function logSmoke(kind: SmokeKind) {
  const id = uuid();
  const r = await act<{ over: Array<{ title: string; penalty: string | null }> }>('POST', '/api/smoke', { id, kind, at: new Date().toISOString() }, { topics: ['smoke'], label: SMOKE_KINDS[kind].one, queue: true });
  if (!r.ok) return;
  const over = r.data.over[0];
  toast(over ? `Ziel überschritten${over.penalty ? ` · Strafe: ${over.penalty}` : ''}` : `${SMOKE_KINDS[kind].one} eingetragen`, {
    area: 'smoke',
    action: { label: 'Rückgängig', run: () => void removeSmoke(id) },
  });
}

/** Zigarette oder Joint? Ein Tipp trägt ein und schließt. */
export function SmokeSheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet open onClose={onClose} title="Was hast du geraucht?">
      <div className="smoke-pick">
        {(Object.keys(SMOKE_KINDS) as SmokeKind[]).map((k) => (
          <button key={k} type="button" className={`smoke-big ${k}`} onClick={() => (onClose(), void logSmoke(k))}>
            <Icon name={SMOKE_KINDS[k].icon} size={54} strokeWidth={1.8} />
            {SMOKE_KINDS[k].one}
          </button>
        ))}
      </div>
    </Sheet>
  );
}
