/** Fenster zum frisch fotografierten Beleg: sofort offen, lädt im Hintergrund hoch, wird dann zum üblichen Prüfen-Fenster. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Receipt } from '@shared/types';
import { act } from '../../lib/actions';
import { api, errorText, OfflineError, shrinkImage, uploadFile, uuid } from '../../lib/api';
import { hold, release } from '../../lib/hold';
import { invalidateTopics } from '../../lib/query';
import { toast } from '../../lib/toast';
import { Icon } from '../../ui/icons';
import { Button, chooseDialog, Sheet } from '../../ui/kit';
import { ReceiptSheet, type ReceiptTyped } from './Receipts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Hochladen mit Wiederholung: direkt nach der Kamera ist die Verbindung am Handy oft noch eingeschlafen */
async function send(file: File, id: string): Promise<Receipt> {
  const blob = file.type.startsWith('image/') ? await shrinkImage(file, 2400, 0.9) : file;
  for (let n = 0; ; n++) {
    try {
      const up = await uploadFile(blob, file.name, { private: true });
      const r = await api<Receipt>('POST', '/api/finance/receipts', { id, fileId: up.id });
      invalidateTopics(['finance']);
      return r;
    } catch (e) {
      if (!(e instanceof OfflineError) || n >= 3) throw e;
      await wait(1000 * 2 ** n);
    }
  }
}

const finishInBackground = (r: Receipt, typed: ReceiptTyped) =>
  act('POST', `/api/finance/receipts/${r.id}/auto`, typed, { topics: ['finance'], label: 'Beleg hinzufügen', queue: true });

export default function ReceiptScanSheet({ file, onClose }: { file: File; onClose: () => void }) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useRef(uuid());
  /** was nach dem Hochladen passieren soll, falls das Fenster schon zu ist */
  const after = useRef<'show' | 'background' | 'drop'>('show');
  const asking = useRef(false);
  const preview = useMemo(() => (file.type.startsWith('image/') ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const upload = async () => {
    const key = `receipt-${id.current}`;
    setError(null);
    hold(key);
    try {
      const r = await send(file, id.current);
      if (after.current === 'show') setReceipt(r);
      else if (after.current === 'background') await finishInBackground(r, {});
      else await act('DELETE', `/api/finance/receipts/${r.id}`, undefined, { topics: ['finance'], label: 'Beleg verwerfen', silent: true });
    } catch (e) {
      if (after.current === 'show') setError(errorText(e));
      else if (after.current === 'background') toast('Beleg nicht hochgeladen', { kind: 'error', area: 'finance', ms: 15_000, action: { label: 'Nochmal', run: () => void upload() } });
    } finally {
      release(key);
    }
  };
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void upload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requestClose = async (typed: ReceiptTyped = {}) => {
    if (asking.current) return;
    asking.current = true;
    const v = await chooseDialog({
      title: 'Beleg noch nicht gebucht',
      choices: [
        { value: 'drop', label: 'Abbrechen', variant: 'danger' },
        { value: 'background', label: 'Im Hintergrund hinzufügen', variant: 'primary' },
      ],
    });
    asking.current = false;
    if (v !== 'drop' && v !== 'background') return;
    after.current = v;
    // während der Frage kann das Hochladen fertig geworden sein → den aktuellen Stand nehmen
    const r = latest.current;
    if (v === 'background') {
      toast('Beleg wird im Hintergrund hinzugefügt', { area: 'finance' });
      if (r) void finishInBackground(r, typed);
      else if (error) void upload();
    } else if (r) void act('DELETE', `/api/finance/receipts/${r.id}`, undefined, { topics: ['finance'], label: 'Beleg verwerfen' });
    onClose();
  };
  const latest = useRef<Receipt | null>(null);
  latest.current = receipt;

  if (receipt) return <ReceiptSheet receipt={receipt} onClose={onClose} onLeave={(t) => void requestClose(t)} />;
  return (
    <Sheet open wide onClose={() => void requestClose()} title="Beleg prüfen">
      <div className="receipt-review">
        <div className="receipt-preview">{preview ? <img src={preview} alt="Beleg" /> : <Icon name="file-text" size={40} className="muted" />}</div>
        <div className="col" style={{ gap: 12 }}>
          {error ? (
            <>
              <div className="banner warn small">
                <Icon name="alert" size={16} /> {error}
              </div>
              <Button variant="primary" icon="refresh" onClick={() => void upload()}>
                Nochmal versuchen
              </Button>
            </>
          ) : (
            <div className="banner">
              <span className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} /> Wird hochgeladen …
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}
