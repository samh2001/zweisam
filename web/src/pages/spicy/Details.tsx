/** Titel und Details zu einem Bild oder Video (beides freiwillig) */
import { useState } from 'react';
import type { SpicyMeta } from '../../lib/spicy';
import { Button, Field, Sheet } from '../../ui/kit';

export type Details = Pick<SpicyMeta, 'title' | 'note'>;

export function DetailsSheet({ start, title, ok = 'Speichern', onClose, onSave }: { start?: Details; title: string; ok?: string; onClose: () => void; onSave: (d: Details) => Promise<unknown> | void }) {
  const [name, setName] = useState(start?.title ?? '');
  const [note, setNote] = useState(start?.note ?? '');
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
            await onSave({ title: name.trim() || undefined, note: note.trim() || undefined });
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
      <Field label="Details (optional)">
        <textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} autoComplete="off" />
      </Field>
    </Sheet>
  );
}
