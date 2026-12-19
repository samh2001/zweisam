/** Foto/Datei aufnehmen oder auswählen, hochladen, Vorschau. Wert = Datei-ID. */
import { useState } from 'react';
import { errorText, fileUrl, shrinkImage, uploadFile } from '../lib/api';
import { toastError } from '../lib/toast';
import { Button, IconButton } from './kit';
import { usePhotoPick } from './PhotoPick';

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
  /** Kamera zuerst (hervorgehoben), z. B. Nachweis beim Abhaken */
  capture?: boolean;
}) {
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
    }
  };
  const p = usePhotoPick((files) => void pick(files[0]), { accept });
  return (
    <div className="row photo-field">
      {p.inputs}
      {value ? (
        <>
          <a href={fileUrl(value)} target="_blank" rel="noreferrer">
            <img src={fileUrl(value)} alt="" className="receipt-thumb" />
          </a>
          {p.hasCamera && <IconButton icon="camera" label="Neu aufnehmen" size="small" onClick={p.camera} disabled={busy} />}
          <IconButton icon="image" label={`${label} ändern`} size="small" onClick={p.gallery} disabled={busy} />
          <IconButton icon="x" label="Entfernen" size="small" onClick={() => onChange(null)} />
        </>
      ) : (
        <>
          {p.hasCamera && (
            <Button size="small" icon="camera" variant={capture ? 'primary' : undefined} onClick={p.camera} loading={busy}>
              Kamera
            </Button>
          )}
          <Button size="small" icon={accept === 'image/*' ? 'image' : 'paperclip'} onClick={p.gallery} loading={busy && !p.hasCamera}>
            {label}
          </Button>
        </>
      )}
    </div>
  );
}
