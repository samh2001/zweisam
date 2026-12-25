/** Titel, Details und Kategorie zu einem Bild oder Video (beides freiwillig) */
import { useState } from 'react';
import type { SpicyMeta } from '../../lib/spicy';
import { useCats } from './Cats';
import { Button, Chips, Field, Sheet } from '../../ui/kit';

export type Details = Pick<SpicyMeta, 'title' | 'note' | 'cat'>;

export function DetailsSheet({ start, title, ok = 'Speichern', onClose, onSave }: { start?: Details; title: string; ok?: string; onClose: () => void; onSave: (d: Details) => Promise<unknown> | void }) {
  const [name, setName] = useState(start?.title ?? '');
  const [note, setNote] = useState(start?.note ?? '');
  const [cat, setCat] = useState(start?.cat);
  const cats = useCats().list;
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      open
      onClose={onClose}
      title={title}
      footer={
        <Button
          variant="primary"
          block
          loading={busy}
          onClick={async () => {
            setBusy(true);
            await onSave({ title: name.trim() || undefined, note: note.trim() || undefined, cat });
            setBusy(false);
          }}
        >
          {ok}
        </Button>
      }
    >
      <Field label="Titel (optional)">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" />
      </Field>
      {!!cats?.length && (
        <Field label="Kategorie (optional)">
          <Chips value={cat ?? null} onChange={(v) => setCat(v === cat ? undefined : v)} options={cats.map((c) => ({ value: c.id, label: c.name }))} />
        </Field>
      )}
      <Field label="Details (optional)">
        <textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} autoComplete="off" />
      </Field>
    </Sheet>
  );
}
