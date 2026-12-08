/** Foto/Datei aufnehmen oder auswählen, hochladen, Vorschau. Wert = Datei-ID. */
import { useRef, useState } from 'react';
import { errorText, fileUrl, shrinkImage, uploadFile } from '../lib/api';
import { toastError } from '../lib/toast';
import { Button, IconButton } from './kit';

export function PhotoField({
  value,
  onChange,
  label = 'Foto',
  accept = 'image/*',
  privateFile,
  capture,
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  label?: string;
  accept?: string;
  privateFile?: boolean;
  capture?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const blob = await shrinkImage(f);
      const r = await uploadFile(blob, f.name, { private: privateFile });
      onChange(r.id);
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  };
  return (
    <div className="row">
      <input ref={ref} type="file" accept={accept} capture={capture ? 'environment' : undefined} hidden onChange={(e) => void pick(e.target.files?.[0])} />
      {value ? (
        <>
          <a href={fileUrl(value)} target="_blank" rel="noreferrer">
            <img src={fileUrl(value)} alt="" className="receipt-thumb" />
          </a>
          <Button size="small" onClick={() => ref.current?.click()} loading={busy}>
            Ändern
          </Button>
          <IconButton icon="x" label="Entfernen" size="small" onClick={() => onChange(null)} />
        </>
      ) : (
        <Button size="small" icon="camera" onClick={() => ref.current?.click()} loading={busy}>
          {label}
        </Button>
      )}
    </div>
  );
}
