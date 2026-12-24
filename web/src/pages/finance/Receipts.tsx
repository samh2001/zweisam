/** Belege: fotografieren/hochladen, erkennen lassen, prüfen (unsichere Werte markiert), buchen. Nichts wird ungeprüft gebucht. */
import { useEffect, useRef, useState } from 'react';
import type { Receipt, Tx } from '@shared/types';
import { type Cents, type TxItem } from '@shared/money';
import { fmtDate } from '@shared/dates';
import { act } from '../../lib/actions';
import { errorText, fileUrl, shrinkImage, uploadFile, uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { ago, money, today } from '../../lib/format';
import { toastError } from '../../lib/toast';
import { Icon } from '../../ui/icons';
import { Button, Empty, Field, MoneyInput, Sheet, Skeleton, ToggleRow, confirmDialog } from '../../ui/kit';
import { useReceipts } from './fin';
import { TxSheet, type TxPreset } from './TxSheet';

/** Beleg hochladen und gleich öffnen */
export function useReceiptUpload(onUploaded: (r: Receipt) => void) {
  const [busy, setBusy] = useState(false);
  /** true = hochgeladen */
  const upload = async (f: File | undefined): Promise<boolean> => {
    if (!f) return false;
    setBusy(true);
    try {
      const blob = f.type.startsWith('image/') ? await shrinkImage(f, 2400, 0.9) : f;
      const up = await uploadFile(blob, f.name, { private: true });
      const r = await act<Receipt>('POST', '/api/finance/receipts', { id: uuid(), fileId: up.id }, { topics: ['finance'], label: 'Beleg hochladen' });
      if (r.ok) onUploaded(r.data);
      return r.ok;
    } catch (e) {
      toastError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, upload };
}

/** Von außerhalb der Finanzen (z. B. Einkauf): fotografierten Beleg hochladen, dann der übliche Beleg-Bogen */
export function ReceiptFlow({ file, onClose }: { file: File; onClose: () => void }) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const { upload } = useReceiptUpload(setReceipt);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void upload(file).then((ok) => !ok && onClose());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (receipt) return <ReceiptSheet receipt={receipt} onClose={onClose} />;
  return (
    <Sheet open onClose={onClose} title="Beleg">
      <Skeleton rows={4} />
    </Sheet>
  );
}

/** Beleg als Datei/PDF hochladen (Fotografieren läuft über das Plus unten rechts) */
export function ReceiptFileButton({ onUploaded }: { onUploaded: (r: Receipt) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const { busy, upload } = useReceiptUpload(onUploaded);
  return (
    <>
      <Button icon="upload" loading={busy} onClick={() => file.current?.click()}>
        Datei / PDF
      </Button>
      <input ref={file} type="file" accept="image/*,application/pdf" hidden onChange={(e) => (void upload(e.target.files?.[0]), (e.target.value = ''))} />
    </>
  );
}

export function Receipts() {
  const q = useReceipts();
  const [open, setOpen] = useState<Receipt | null>(null);
  const year = today().slice(0, 4);
  const list = q.data ?? [];
  const pending = list.filter((r) => r.status !== 'booked');
  const booked = list.filter((r) => r.status === 'booked');
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row wrap">
        <ReceiptFileButton onUploaded={setOpen} />
        <span className="spacer" />
        {booked.length > 0 && (
          <a className="btn ghost small" href={`/api/finance/receipts.zip?from=${year}-01-01&to=${year}-12-31`} download>
            <Icon name="download" size={16} /> Belege {year} (ZIP)
          </a>
        )}
      </div>
      {q.isLoading && <Skeleton rows={3} />}
      {q.data && list.length === 0 && (
        <Empty icon="receipt" title="Noch keine Belege">
          Foto machen, Werte prüfen, buchen.
        </Empty>
      )}
      {pending.length > 0 && (
        <section>
          <h3 className="section-title">Zu prüfen</h3>
          <div className="receipt-grid">
            {pending.map((r) => (
              <ReceiptTile key={r.id} r={r} onOpen={setOpen} />
            ))}
          </div>
        </section>
      )}
      {booked.length > 0 && (
        <section>
          <h3 className="section-title">Gebucht</h3>
          <div className="receipt-grid">
            {booked.slice(0, 60).map((r) => (
              <ReceiptTile key={r.id} r={r} onOpen={setOpen} />
            ))}
          </div>
        </section>
      )}
      {open && <ReceiptSheet receipt={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ReceiptTile({ r, onOpen }: { r: Receipt; onOpen: (r: Receipt) => void }) {
  return (
    <button type="button" className="receipt-tile" onClick={() => onOpen(r)}>
      {r.mime.startsWith('image/') ? <img src={fileUrl(r.file)} alt="" loading="lazy" /> : <span className="receipt-pdf"><Icon name="file-text" size={34} /></span>}
      <span className="receipt-meta">
        <span className="strong ellipsis">{r.merchant ?? 'Beleg'}</span>
        <span className="small muted">
          {r.total !== null ? money(r.total) : r.status === 'new' ? 'nicht erkannt' : '–'} · {r.date ? fmtDate(r.date, { short: true }) : ago(r.createdAt)}
        </span>
      </span>
    </button>
  );
}

export function ReceiptSheet({ receipt, onClose }: { receipt: Receipt; onClose: () => void }) {
  const { me } = useSession();
  const engine = me.household.receipts.engine;
  const live = useReceipts().data?.find((r) => r.id === receipt.id) ?? receipt;
  const [recognizing, setRecognizing] = useState(false);
  const [merchant, setMerchant] = useState<string>(live.merchant ?? '');
  const [date, setDate] = useState<string>(live.date ?? today());
  const [total, setTotal] = useState<Cents | null>(live.total);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [useItems, setUseItems] = useState(false);
  const [book, setBook] = useState<TxPreset | null>(null);
  const started = useRef(false);
  const dups = useApi<Tx[]>(['finance', 'receipts', 'dup', live.id, live.total ?? 0, live.date ?? ''], live.total && live.date && live.status !== 'booked' ? `/api/finance/receipts/${live.id}/duplicates` : null);

  const recognize = async (force = false, eng?: 'claude' | 'openai') => {
    setRecognizing(true);
    const r = await act<Receipt>('POST', `/api/finance/receipts/${live.id}/recognize`, { force, engine: eng }, { topics: ['finance'], label: 'Beleg erkennen', silent: false });
    setRecognizing(false);
    if (r.ok) {
      setMerchant(r.data.merchant ?? merchant);
      if (r.data.date) setDate(r.data.date);
      if (r.data.total !== null) setTotal(r.data.total);
      setTouched({});
    }
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!live.ocr && engine !== 'off' && live.status !== 'booked') void recognize();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ocr = live.ocr;
  const low = (k: 'merchant' | 'date' | 'total') => !!ocr && ocr[k].confidence === 'low' && !touched[k];
  const items: TxItem[] = (ocr?.items ?? []).map((i) => ({ id: uuid(), name: i.name, amount: i.amount, qty: i.qty, kind: i.kind, alloc: { mode: 'joint' }, uncertain: i.uncertain }));

  const remove = async () => {
    if (!(await confirmDialog({ title: 'Beleg löschen?', ok: 'Löschen', danger: true }))) return;
    const r = await act('DELETE', `/api/finance/receipts/${live.id}`, undefined, {
      topics: ['finance'],
      label: 'Beleg löschen',
      ok: 'Beleg gelöscht',
      undo: () => void act('POST', `/api/finance/receipts/${live.id}/restore`, {}, { topics: ['finance'], label: 'Wiederherstellen' }),
    });
    if (r.ok) onClose();
  };

  if (book) return <TxSheet preset={book} onClose={onClose} />;

  return (
    <Sheet
      open
      wide
      onClose={onClose}
      title={live.status === 'booked' ? 'Beleg (gebucht)' : 'Beleg prüfen'}
      footer={
        <div className="row" style={{ width: '100%' }}>
          <Button variant="ghost" icon="trash-2" onClick={() => void remove()}>
            Löschen
          </Button>
          <span className="spacer" />
          {live.status !== 'booked' && (
            <Button
              variant="primary"
              icon="check"
              disabled={!total || recognizing}
              onClick={() =>
                setBook({ kind: 'expense', amount: total, date, merchant: merchant || null, description: merchant || 'Einkauf', receiptId: live.id, items: useItems && items.length ? items : undefined })
              }
            >
              Weiter zur Buchung
            </Button>
          )}
        </div>
      }
    >
      <div className="receipt-review">
        <div className="receipt-preview">
          {live.mime.startsWith('image/') ? (
            <a href={fileUrl(live.file)} target="_blank" rel="noreferrer">
              <img src={fileUrl(live.file)} alt="Beleg" />
            </a>
          ) : (
            <a className="btn" href={fileUrl(live.file)} target="_blank" rel="noreferrer">
              <Icon name="file-text" size={18} /> PDF öffnen
            </a>
          )}
        </div>
        <div className="col" style={{ gap: 12 }}>
          {recognizing && (
            <div className="banner">
              <span className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} /> Wird erkannt …
            </div>
          )}
          {ocr && (
            <div className="small muted row wrap" style={{ gap: 6 }}>
              <Icon name="sparkles" size={14} />
              {ocr.engine === 'openai' ? 'Erkannt mit ChatGPT' : ocr.engine === 'claude' ? 'Erkannt mit Claude' : ocr.engine === 'pdf-text' ? 'Aus PDF-Text gelesen' : 'Lokal erkannt'} – bitte prüfen
            </div>
          )}
          {ocr?.warnings.map((w) => (
            <div key={w} className="banner warn small">
              <Icon name="alert" size={16} /> {w}
            </div>
          ))}
          <Field label="Händler" error={low('merchant') ? 'unsicher – bitte prüfen' : null}>
            <input className={`input${low('merchant') ? ' uncertain' : ''}`} value={merchant} onChange={(e) => (setMerchant(e.target.value), setTouched((t) => ({ ...t, merchant: true })))} />
          </Field>
          <div className="grid-2">
            <Field label="Datum" error={low('date') ? 'unsicher' : null}>
              <input className={`input${low('date') ? ' uncertain' : ''}`} type="date" value={date} onChange={(e) => (setDate(e.target.value), setTouched((t) => ({ ...t, date: true })))} />
            </Field>
            <Field label="Summe" error={low('total') ? 'unsicher' : !total && ocr ? 'nicht erkannt' : null}>
              <div className={low('total') ? 'uncertain-wrap' : undefined}>
                <MoneyInput value={total} onChange={(c) => (setTotal(c), setTouched((t) => ({ ...t, total: true })))} />
              </div>
            </Field>
          </div>
          {(dups.data?.length ?? 0) > 0 && (
            <div className="banner warn small">
              <Icon name="copy" size={16} />
              <span>
                Mögliche Doppelbuchung: {dups.data!.map((t) => `${t.description} (${fmtDate(t.date, { short: true })}, ${money(t.amount)})`).join(', ')}
              </span>
            </div>
          )}
          {items.length > 0 && live.status !== 'booked' && (
            <>
              <ToggleRow label="Nach Positionen aufteilen" sub={`${items.length} Positionen erkannt`} checked={useItems} onChange={setUseItems} />
              {useItems && (
                <div className="ocr-items">
                  {items.map((i) => (
                    <div key={i.id} className={`row small${i.uncertain ? ' uncertain-text' : ''}`}>
                      <span className="grow ellipsis">
                        {i.qty && i.qty !== 1 ? `${i.qty} × ` : ''}
                        {i.name}
                      </span>
                      {i.uncertain && <Icon name="alert" size={13} />}
                      <span className="strong">{money(i.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          {live.status !== 'booked' && (
            <div className="row wrap">
              {engine !== 'off' && (
                <Button size="small" variant="ghost" icon="refresh" onClick={() => void recognize(true)} disabled={recognizing}>
                  Neu erkennen
                </Button>
              )}
              {engine === 'local' && me.features.receiptsOpenai && (
                <Button
                  size="small"
                  variant="ghost"
                  icon="sparkles"
                  disabled={recognizing}
                  onClick={async () => {
                    if (await confirmDialog({ title: 'Mit ChatGPT erkennen?', text: 'Das Belegbild wird dafür an OpenAI (ChatGPT) übertragen.', ok: 'Übertragen' })) void recognize(true, 'openai');
                  }}
                >
                  Mit ChatGPT erkennen
                </Button>
              )}
              {engine === 'local' && me.features.receiptsClaude && (
                <Button
                  size="small"
                  variant="ghost"
                  icon="sparkles"
                  disabled={recognizing}
                  onClick={async () => {
                    if (await confirmDialog({ title: 'Mit Claude erkennen?', text: 'Das Belegbild wird dafür an Anthropic (Claude) übertragen.', ok: 'Übertragen' })) void recognize(true, 'claude');
                  }}
                >
                  Mit Claude erkennen
                </Button>
              )}
            </div>
          )}
          {engine === 'off' && !ocr && <div className="small muted">Belegerkennung ist ausgeschaltet – Werte bitte selbst eintragen.</div>}
        </div>
      </div>
    </Sheet>
  );
}
