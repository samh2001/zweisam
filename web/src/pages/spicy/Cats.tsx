/** Kategorien im Tresor: gemeinsam für beide, Namen nur verschlüsselt gespeichert. Verwalten über ⋯ oben rechts. */
import { useEffect, useState } from 'react';
import type { SpicyCats } from '@shared/types';
import { act } from '../../lib/actions';
import { ApiError, uuid } from '../../lib/api';
import { openJson, sealJson } from '../../lib/spicy';
import { useApi } from '../../lib/query';
import { Button, ErrorBox, IconButton, Sheet, Skeleton } from '../../ui/kit';

export interface Cat {
  id: string;
  name: string;
}
const CTX = 'kategorien';
const MAX = 30;

/** list ist null, solange nichts sicher gelesen ist – dann auch nichts überschreiben */
export function useCats() {
  const q = useApi<SpicyCats>(['spicy', 'cats'], '/api/spicy/cats');
  const [d, setD] = useState<{ list: Cat[]; rev: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!q.data) return;
    const { box, rev } = q.data;
    let on = true;
    (box ? openJson<Cat[]>(CTX, box) : Promise.resolve([])).then(
      (list) => on && (setD({ list, rev }), setError(null)),
      (e) => on && setError(e),
    );
    return () => void (on = false);
  }, [q.data]);
  return { list: d?.list ?? null, rev: d?.rev ?? 0, error: error ?? (d ? null : q.error), refetch: q.refetch };
}

export function CatsSheet({ onClose }: { onClose: () => void }) {
  const cats = useCats();
  // beim Öffnen festhalten: ändert der andere gleichzeitig, meldet es der Server
  const [draft, setDraft] = useState<{ list: Cat[]; rev: number } | null>(null);
  /** nach einem Zusammenstoß: erst weiter, wenn der neue Stand da ist */
  const [min, setMin] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (cats.list && !draft && cats.rev >= min) setDraft({ list: cats.list.length ? cats.list : [{ id: uuid(), name: '' }], rev: cats.rev });
  }, [cats.list, cats.rev, draft, min]);
  const set = (list: Cat[]) => setDraft((d) => d && { ...d, list });
  return (
    <Sheet
      open
      onClose={onClose}
      title="Kategorien"
      footer={
        <Button
          variant="primary"
          block
          loading={busy}
          disabled={!draft}
          onClick={async () => {
            setBusy(true);
            const list = draft!.list.map((c) => ({ ...c, name: c.name.trim() })).filter((c) => c.name);
            const r = await act('PUT', '/api/spicy/cats', { box: await sealJson(CTX, list), rev: draft!.rev }, { closes: true, topics: ['spicy'], label: 'Kategorien', ok: 'Gespeichert' });
            setBusy(false);
            if (r.ok) onClose();
            else if (!r.queued && r.error instanceof ApiError && r.error.status === 409) {
              setMin(draft!.rev + 1);
              setDraft(null);
            }
          }}
        >
          Speichern
        </Button>
      }
    >
      {cats.error ? <ErrorBox error={cats.error} retry={() => void cats.refetch()} /> : !draft && <Skeleton rows={2} />}
      {draft?.list.map((c, i) => (
        <div key={c.id} className="row" style={{ gap: 8 }}>
          <input
            className="input grow"
            aria-label={`Kategorie ${i + 1}`}
            placeholder="Name"
            value={c.name}
            maxLength={40}
            autoComplete="off"
            onChange={(e) => set(draft.list.map((x) => (x.id === c.id ? { ...x, name: e.target.value } : x)))}
          />
          <IconButton icon="trash-2" label={`${c.name || 'Kategorie'} entfernen`} onClick={() => set(draft.list.filter((x) => x.id !== c.id))} />
        </div>
      ))}
      {draft && draft.list.length < MAX && (
        <Button icon="plus" onClick={() => set([...draft.list, { id: uuid(), name: '' }])}>
          Kategorie
        </Button>
      )}
    </Sheet>
  );
}
