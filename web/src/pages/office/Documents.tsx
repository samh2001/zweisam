/** Dokumente (Büro → Dokumente, auch an der Pinnwand): Unterlagen als Foto oder Datei, mit Kategorie und Ablaufdatum. */
import { useRef, useState, type CSSProperties } from 'react';
import type { DocumentItem } from '@shared/types';
import { addDays, fmtDate } from '@shared/dates';
import { act } from '../../lib/actions';
import { errorText, fileUrl, uploadFile, uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { bytes, today } from '../../lib/format';
import { toastError } from '../../lib/toast';
import { Wizard } from '../../ui/Wizard';
import { Icon } from '../../ui/icons';
import { Button, Empty, Field, IconButton, Sheet, Skeleton, ToggleRow, confirmDialog } from '../../ui/kit';
import { ShareButton } from '../chat/share';
import { canCamera } from '../../ui/PhotoPick';
import { LinkedItems } from '../../ui/Links';
import { Fab } from '../../ui/Fab';
import { useNewParam, useOpenParam } from '../../lib/deeplink';

/** Kategorien mit Symbol/Farbe und dem, was der Assistent dazu fragt */
const DOC_CATS: Array<{ name: string; icon: string; color: string; until?: string; note: string }> = [
  { name: 'Versicherung', icon: 'shield', color: '#3d74c5', until: 'Läuft bis', note: 'z. B. Versicherungsnummer, Gesellschaft' },
  { name: 'Verträge', icon: 'file-pen-line', color: '#8b6fe0', until: 'Kündbar / läuft bis', note: 'z. B. Vertragsnummer, Kündigungsfrist' },
  { name: 'Ausweise', icon: 'fingerprint', color: '#b03a6a', until: 'Gültig bis', note: 'z. B. Ausweisnummer' },
  { name: 'Gesundheit', icon: 'heart-pulse', color: '#e8684a', note: 'z. B. Arzt, Befund, Impfung' },
  { name: 'Fahrzeug', icon: 'car', color: '#2f7d68', until: 'Nächster TÜV', note: 'z. B. Kennzeichen, Fahrgestellnummer' },
  { name: 'Wohnung', icon: 'home', color: '#c98a2b', note: 'z. B. Mietvertrag, Nebenkosten' },
  { name: 'Steuer', icon: 'receipt', color: '#2f9e6b', note: 'z. B. Steuerjahr, Steuernummer' },
  { name: 'Garantie', icon: 'award', color: '#d9a400', until: 'Garantie bis', note: 'z. B. Gerät, Händler, Kaufdatum' },
  { name: 'Rechnungen', icon: 'banknote', color: '#d9468a', note: 'z. B. Betrag, Firma' },
  { name: 'Allgemein', icon: 'archive', color: '#7c8581', until: 'Gültig bis', note: 'z. B. Nummer, Ansprechpartner' },
];
const catOf = (name: string) => DOC_CATS.find((c) => c.name === name);


export function Documents() {
  const q = useApi<DocumentItem[]>(['documents'], '/api/documents');
  const { person } = useSession();
  const [edit, setEdit] = useState<DocumentItem | 'new' | null>(null);
  useOpenParam('d', q.data, setEdit);
  useNewParam(() => setEdit('new'));
  const [search, setSearch] = useState('');
  const t0 = today();
  const list = (q.data ?? []).filter((d) => !search || `${d.title} ${d.category} ${d.note ?? ''}`.toLowerCase().includes(search.toLowerCase()));
  const groups = [...new Set(list.map((d) => d.category))];
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="quick-add">
        <Icon name="search" className="muted" />
        <input placeholder="Dokumente durchsuchen …" aria-label="Suchen" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {q.isLoading && <Skeleton rows={4} />}
      {q.data && !list.length && <Empty icon="file-text" title="Keine Dokumente">Versicherungen, Verträge, Garantien – griffbereit für beide.</Empty>}
      {groups.map((g) => (
        <section key={g}>
          <h2 className="section-title">{g}</h2>
          <div className="card" style={{ padding: '4px 12px' }}>
            <div className="list">
              {list
                .filter((d) => d.category === g)
                .map((d) => (
                  <div key={d.id} className="list-item click" onClick={() => setEdit(d)}>
                    {d.mime.startsWith('image/') ? (
                      <img className="receipt-thumb" style={{ width: 42, height: 42 }} src={fileUrl(d.file)} alt="" loading="lazy" />
                    ) : (
                      <span className="receipt-thumb" style={{ width: 42, height: 42 }}>
                        <Icon name="file-text" />
                      </span>
                    )}
                    <div className="grow">
                      <div className="strong ellipsis">
                        {d.title} {d.visibility === 'private' && <Icon name="lock" size={13} />}
                      </div>
                      <div className="small muted ellipsis">
                        {bytes(d.size)}
                        {d.validUntil ? ` · gültig bis ${fmtDate(d.validUntil, { short: true, year: true })}` : ''}
                        {d.visibility === 'private' ? ` · ${person(d.ownerId)?.name}` : ''}
                      </div>
                    </div>
                    {d.validUntil && d.validUntil < addDays(t0, 30) && <span className={`badge ${d.validUntil < t0 ? 'danger' : 'warn'}`}>{d.validUntil < t0 ? 'abgelaufen' : 'läuft ab'}</span>}
                    <a className="icon-btn" href={fileUrl(d.file, true)} onClick={(e) => e.stopPropagation()} aria-label="Herunterladen">
                      <Icon name="download" />
                    </a>
                  </div>
                ))}
            </div>
          </div>
        </section>
      ))}
      <Fab label="Dokument hochladen" icon="upload" onClick={() => setEdit('new')} />
      {edit === 'new' && <DocWizard onClose={() => setEdit(null)} />}
      {edit && edit !== 'new' && <DocSheet doc={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

/** Vorhandenes Dokument ansehen und bearbeiten (Neues läuft über den Assistenten) */
function DocSheet({ doc, onClose }: { doc: DocumentItem | null; onClose: () => void }) {
  const { acting, isWall } = useSession();
  const [d, setD] = useState({ title: doc?.title ?? '', category: doc?.category ?? 'Allgemein', visibility: doc?.visibility ?? ('shared' as const), note: doc?.note ?? '', validUntil: doc?.validUntil ?? null });
  const [file, setFile] = useState<{ id: string; name: string } | null>(doc ? { id: doc.file, name: doc.title } : null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const camIn = useRef<HTMLInputElement>(null);
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const r = await uploadFile(f, f.name, { private: d.visibility === 'private' });
      setFile({ id: r.id, name: f.name });
      if (!d.title) setD((x) => ({ ...x, title: f.name.replace(/\.[a-z0-9]+$/i, '') }));
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!file) return;
    setBusy(true);
    const body = { ...d, note: d.note || null };
    const r = doc
      ? await act('PATCH', `/api/documents/${doc.id}`, body, { topics: ['documents'], label: 'Dokument', ok: 'Gespeichert' })
      : await act('POST', '/api/documents', { ...body, id: uuid(), fileId: file.id }, { topics: ['documents'], label: 'Dokument', ok: 'Gespeichert' });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={doc ? doc.title : 'Dokument hochladen'}
      actions={doc && doc.visibility !== 'private' ? <ShareButton type="doc" id={doc.id} /> : undefined}
      footer={
        <>
          {doc && (
            <IconButton
              icon="trash-2"
              label="Löschen"
              onClick={async () => {
                if (!(await confirmDialog({ title: 'Dokument löschen?', ok: 'Löschen', danger: true }))) return;
                const r = await act('DELETE', `/api/documents/${doc.id}`, undefined, {
                  topics: ['documents'],
                  label: 'Dokument löschen',
                  ok: 'Gelöscht',
                  undo: () => void act('POST', `/api/documents/${doc.id}/restore`, {}, { topics: ['documents'], label: 'Wiederherstellen' }),
                });
                if (r.ok) onClose();
              }}
            />
          )}
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" onClick={() => void save()} loading={busy} disabled={!file || !d.title.trim()}>
            Speichern
          </Button>
        </>
      }
    >
      <input ref={input} type="file" hidden accept="application/pdf,image/*,.doc,.docx,.odt,.txt" onChange={(e) => void upload(e.target.files?.[0])} />
      <input ref={camIn} type="file" hidden accept="image/*" capture="environment" onChange={(e) => (void upload(e.target.files?.[0]), (e.target.value = ''))} />
      {file ? (
        <div className="row">
          <Icon name="file-text" />
          <a className="grow ellipsis" href={fileUrl(file.id)} target="_blank" rel="noreferrer">
            {file.name}
          </a>
          {!doc && (
            <Button size="small" onClick={() => input.current?.click()} loading={busy}>
              Andere Datei
            </Button>
          )}
        </div>
      ) : (
        <div className="row">
          {canCamera() && (
            <Button icon="camera" size="big" onClick={() => camIn.current?.click()} loading={busy}>
              Fotografieren
            </Button>
          )}
          <Button icon="upload" size="big" onClick={() => input.current?.click()} loading={busy && !canCamera()}>
            Datei auswählen
          </Button>
        </div>
      )}
      <Field label="Titel">
        <input className="input" value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} />
      </Field>
      <Field label="Kategorie">
        <input className="input" list="doc-cats" value={d.category} onChange={(e) => setD({ ...d, category: e.target.value })} />
        <datalist id="doc-cats">
          {DOC_CATS.map((c) => (
            <option key={c.name} value={c.name} />
          ))}
        </datalist>
      </Field>
      <Field label="Gültig bis">
        <input className="input" type="date" value={d.validUntil ?? ''} onChange={(e) => setD({ ...d, validUntil: e.target.value || null })} />
      </Field>
      <Field label="Notiz">
        <textarea className="textarea" value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} placeholder="z. B. Vertragsnummer, Ansprechpartner" />
      </Field>
      {doc && doc.visibility !== 'private' && (
        <Field label="Verknüpft">
          <LinkedItems type="doc" id={doc.id} />
        </Field>
      )}
      {!doc && (
        <ToggleRow label="Privat" sub={isWall ? 'nur mit PIN sichtbar' : 'Nur für dich sichtbar'} checked={d.visibility === 'private'} disabled={!acting || !!file} onChange={(v) => setD({ ...d, visibility: v ? 'private' : 'shared' })} />
      )}
    </Sheet>
  );
}

/** Neues Dokument: Datei → Was ist es? → Das Wichtigste dazu */
function DocWizard({ onClose }: { onClose: () => void }) {
  const { acting, isWall } = useSession();
  const [file, setFile] = useState<{ id: string; name: string; mime: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [own, setOwn] = useState(false);
  const [validUntil, setValidUntil] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [priv, setPriv] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const camIn = useRef<HTMLInputElement>(null);
  const cat = catOf(category);

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const r = await uploadFile(f, f.name);
      setFile({ id: r.id, name: f.name, mime: r.mime });
      if (!title) setTitle(/^(image|IMG|PXL|DSC|Screenshot|photo)[-_ ]?\d/i.test(f.name) ? '' : f.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' '));
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!file) return;
    setBusy(true);
    const r = await act(
      'POST',
      '/api/documents',
      { id: uuid(), fileId: file.id, title: title.trim(), category: category.trim() || 'Allgemein', visibility: priv ? 'private' : 'shared', note: note.trim() || null, validUntil },
      { topics: ['documents'], label: 'Dokument', ok: 'Abgelegt' },
    );
    setBusy(false);
    if (r.ok) onClose();
  };

  return (
    <Wizard
      title="Dokument ablegen"
      onClose={onClose}
      onFinish={() => void save()}
      busy={busy}
      finishLabel="Ablegen"
      dirty={!!file}
      steps={[
        {
          key: 'file',
          label: 'Datei',
          title: 'Foto machen oder Datei wählen',
          valid: !!file && !busy,
          content: (
            <div className="col" style={{ gap: 12 }}>
              <input ref={input} type="file" hidden accept="application/pdf,image/*,.doc,.docx,.odt,.txt,.xls,.xlsx" onChange={(e) => (void upload(e.target.files?.[0]), (e.target.value = ''))} />
              <input ref={camIn} type="file" hidden accept="image/*" capture="environment" onChange={(e) => (void upload(e.target.files?.[0]), (e.target.value = ''))} />
              {file && (
                <div className="doc-preview">
                  {file.mime.startsWith('image/') ? <img src={fileUrl(file.id)} alt="" /> : <Icon name="file-text" size={34} />}
                  <span className="strong ellipsis grow">{file.name}</span>
                  <IconButton icon="x" label="Andere Datei" size="small" onClick={() => setFile(null)} />
                </div>
              )}
              <div className="doc-src">
                {canCamera() && (
                  <Button icon="camera" size="big" variant={file ? undefined : 'primary'} onClick={() => camIn.current?.click()} loading={busy}>
                    Fotografieren
                  </Button>
                )}
                <Button icon="upload" size="big" onClick={() => input.current?.click()} loading={busy && !canCamera()}>
                  {canCamera() ? 'Foto oder Datei' : 'Datei auswählen'}
                </Button>
              </div>
            </div>
          ),
        },
        {
          key: 'what',
          label: 'Art',
          title: 'Was ist es?',
          valid: !!category.trim() && !!title.trim(),
          content: (
            <div className="col" style={{ gap: 14 }}>
              <div className="doc-cats" role="radiogroup" aria-label="Kategorie">
                {DOC_CATS.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    role="radio"
                    aria-checked={!own && category === c.name}
                    className="doc-cat"
                    style={{ '--fc': c.color } as CSSProperties}
                    onClick={() => (setOwn(false), setCategory(c.name))}
                  >
                    <span className="form-ico">
                      <Icon name={c.icon} size={20} />
                    </span>
                    {c.name}
                  </button>
                ))}
                <button type="button" role="radio" aria-checked={own} className="doc-cat" onClick={() => (setOwn(true), setCategory(''))}>
                  <span className="form-ico">
                    <Icon name="pencil" size={20} />
                  </span>
                  Eigene
                </button>
              </div>
              {own && (
                <Field label="Eigene Kategorie">
                  <input className="input" autoFocus value={category} maxLength={40} placeholder="z. B. Schule, Haustier" onChange={(e) => setCategory(e.target.value)} />
                </Field>
              )}
              <Field label="Name">
                <input className="input" value={title} maxLength={120} placeholder={cat ? `z. B. ${cat.name === 'Ausweise' ? 'Personalausweis Alex' : cat.name === 'Fahrzeug' ? 'Fahrzeugschein' : cat.name === 'Versicherung' ? 'Haftpflicht' : cat.name}` : 'z. B. Mietvertrag'} onChange={(e) => setTitle(e.target.value)} />
              </Field>
            </div>
          ),
        },
        {
          key: 'more',
          label: 'Details',
          title: 'Das Wichtigste dazu',
          content: (
            <div className="col" style={{ gap: 14 }}>
              <Field label={`${cat?.until ?? 'Gültig bis'} (freiwillig)`}>
                <input className="input" type="date" value={validUntil ?? ''} onChange={(e) => setValidUntil(e.target.value || null)} />
              </Field>
              <Field label="Notiz (freiwillig)">
                <textarea className="textarea" rows={3} maxLength={1000} value={note} placeholder={cat?.note ?? 'z. B. Nummer, Ansprechpartner'} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <ToggleRow label="Privat" sub={isWall ? 'nur mit PIN sichtbar' : 'Nur für dich sichtbar'} checked={priv} disabled={!acting} onChange={setPriv} />
            </div>
          ),
        },
      ]}
    />
  );
}
