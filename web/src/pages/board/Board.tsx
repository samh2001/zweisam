/** Pinnwand: Notizen und Fotos, Countdowns (Geburtstage, Urlaub, Jahrestage) und wichtige Dokumente. */
import { useMemo, useRef, useState, type CSSProperties } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import type { Countdown, DocumentItem, Pin } from '@shared/types';
import { addDays, diffDays, fmtDate, nextAnnual, parseDate } from '@shared/dates';
import { act } from '../../lib/actions';
import { burst, heartRain } from '../../lib/fx';
import { errorText, fileUrl, uploadFile, uuid } from '../../lib/api';
import { addToList, invalidateTopics, removeFromList, useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { ago, bytes, today } from '../../lib/format';
import { toastError } from '../../lib/toast';
import { PageHead } from '../../shell/Shell';
import { Wizard } from '../../ui/Wizard';
import { Icon, PICKABLE } from '../../ui/icons';
import { Glyph } from '../../ui/Glyph';
import { Button, COLORS, Empty, Field, IconButton, IconPick, PersonPicker, Sheet, Skeleton, Swatches, ToggleRow, confirmDialog } from '../../ui/kit';
import { ShareButton } from '../chat/share';
import { PhotoField } from '../../ui/PhotoField';
import { canCamera } from '../../ui/PhotoPick';
import { LinkedItems, saveLinks, type PendingLink } from '../../ui/Links';
import { REF_META } from '../chat/share';
import { Fab } from '../../ui/Fab';
import { useNewParam, useOpenParam } from '../../lib/deeplink';

const PIN_COLORS = ['yellow', 'pink', 'blue', 'green', 'orange', 'purple', 'white'];
const PIN_HEX: Record<string, string> = { yellow: '#fff3a8', pink: '#ffd6e3', blue: '#d4e7ff', green: '#d6f2dc', orange: '#ffe0c2', purple: '#e6dcff', white: '#ffffff' };

export function usePins() {
  return useApi<Pin[]>(['pins'], '/api/pins');
}
export function useCountdowns() {
  return useApi<Countdown[]>(['countdowns'], '/api/countdowns');
}

/** Nächster Termin eines Countdowns (jährlich → nächstes Jahr, 29.2. → 28.2. in Nicht-Schaltjahren) */
export function nextDate(c: Countdown, t0 = today()): { date: string; days: number; years: number | null } {
  const date = nextAnnual(c.date, c.yearly, t0);
  return { date, days: diffDays(t0, date), years: c.yearly ? parseDate(date).y - parseDate(c.date).y : null };
}

function NewParam({ run }: { run: () => void }) {
  useNewParam(run);
  return null;
}

export default function Board() {
  const { me } = useSession();
  const hidden = useHidden();
  const { pathname } = useLocation();
  // Ausgeblendete Teile nur zeigen, wenn man gerade über einen Link dort ist
  const cd = !hidden('board.countdowns') || pathname.startsWith('/pinnwand/countdowns');
  const docs = me.household.documents.enabled && (!hidden('board.docs') || pathname.startsWith('/pinnwand/dokumente'));
  return (
    <>
      <PageHead
        title="Pinnwand"
        tabs={
          (cd || docs) && (
            <nav className="segmented" aria-label="Bereich">
              <NavLink to="/pinnwand" end className={({ isActive }) => (isActive ? 'seg-on' : '')}>
                Notizen
              </NavLink>
              {cd && (
                <NavLink to="/pinnwand/countdowns" className={({ isActive }) => (isActive ? 'seg-on' : '')}>
                  Countdowns
                </NavLink>
              )}
              {docs && (
                <NavLink to="/pinnwand/dokumente" className={({ isActive }) => (isActive ? 'seg-on' : '')}>
                  Dokumente
                </NavLink>
              )}
            </nav>
          )
        }
      />
      <Routes>
        <Route index element={<Pins />} />
        <Route path="countdowns" element={<Countdowns />} />
        <Route path="dokumente" element={me.household.documents.enabled ? <Documents /> : <Navigate to="/pinnwand" replace />} />
      </Routes>
    </>
  );
}

// ---------------------------------------------------------------- Notizen

function Pins() {
  const q = usePins();
  const { person } = useSession();
  const [edit, setEdit] = useState<Pin | 'new' | null>(null);
  const list = useMemo(() => [...(q.data ?? [])].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt)), [q.data]);
  return (
    <div className="col" style={{ gap: 14 }}>
      {q.isLoading && <Skeleton rows={4} />}
      {q.data && !list.length && (
        <Empty icon="sticky-note" title="Die Pinnwand ist leer">
          Notizen, Fotos und Zettel für euch beide.
        </Empty>
      )}
      <div className="pins">
        {list.map((p, i) => (
          <PinCard key={p.id} p={p} rot={((i * 37) % 5) - 2} onOpen={() => setEdit(p)} author={person(p.authorId)?.name} forName={person(p.forUser)?.name} />
        ))}
      </div>
      <Fab label="Neue Notiz" onClick={() => setEdit('new')} />
      <NewParam run={() => setEdit('new')} />
      {edit && <PinSheet pin={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

export function PinCard({ p, rot = 0, onOpen, author, forName, compact }: { p: Pin; rot?: number; onOpen: () => void; author?: string; forName?: string; compact?: boolean }) {
  return (
    <div className={`pin ${p.color}`} style={{ '--rot': `${rot * 0.6}deg` } as CSSProperties} onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen()}>
      <span className="pin-tack" />
      {p.photo && <img src={fileUrl(p.photo)} alt="" loading="lazy" />}
      {p.text && <div className="pin-text" style={compact ? { fontSize: '0.9rem' } : undefined}>{p.text}</div>}
      {!!p.links?.length && (
        <div className="pin-links">
          {p.links.map((l) => (
            <span key={`${l.type}:${l.id}`} className="pin-link">
              <Icon name={REF_META[l.type].icon} size={13} />
              <span className="ellipsis">{l.sub && l.type === 'event' ? `${l.sub.split(' · ')[0]} · ${l.title}` : l.title}</span>
            </span>
          ))}
        </div>
      )}
      {!compact && (
        <div className="tiny" style={{ opacity: 0.6, marginTop: 8 }}>
          {forName ? `für ${forName} · ` : ''}
          {author ? `${author} · ` : ''}
          {ago(p.createdAt)}
          {p.expiresAt ? ` · bis ${fmtDate(p.expiresAt, { short: true })}` : ''}
          {p.pinned && (
            <>
              {' · '}
              <Glyph emoji="📌" icon="pin" size={12} level="mark" />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function PinSheet({ pin, onClose }: { pin: Pin | null; onClose: () => void }) {
  const { members, acting } = useSession();
  const [d, setD] = useState({ text: pin?.text ?? '', color: pin?.color ?? 'yellow', photo: pin?.photo ?? null, pinned: pin?.pinned ?? false, expiresAt: pin?.expiresAt ?? null, forUser: pin?.forUser ?? null });
  const [links, setLinks] = useState<PendingLink[]>([]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!d.text.trim() && !d.photo) return;
    setBusy(true);
    let r;
    if (pin) r = await act('PATCH', `/api/pins/${pin.id}`, { ...d, baseVersion: pin.version }, { topics: ['pins'], label: 'Notiz', queue: true, ok: 'Gespeichert' });
    else {
      const id = uuid();
      addToList<Pin>(['pins'], { id, ...d, authorId: acting, createdAt: new Date().toISOString(), version: 0 }, true);
      if (d.forUser) heartRain(14);
      else burst('hearts', null, 9);
      r = await act('POST', '/api/pins', { id, ...d }, { topics: ['pins'], label: 'Notiz', queue: true });
      if (r.ok && links.length) {
        await saveLinks('pin', id, links);
        invalidateTopics(['pins', 'links']);
      }
    }
    setBusy(false);
    if (r.ok || r.queued) onClose();
  };
  const removePin = async () => {
    if (!pin) return;
    removeFromList<Pin>(['pins'], pin.id);
    onClose();
    await act('DELETE', `/api/pins/${pin.id}`, undefined, {
      topics: ['pins'],
      label: 'Notiz löschen',
      queue: true,
      ok: 'Notiz entfernt',
      undo: () => void act('POST', `/api/pins/${pin.id}/restore`, {}, { topics: ['pins'], label: 'Wiederherstellen' }),
    });
  };
  return (
    <Wizard
      title={pin ? 'Notiz bearbeiten' : 'Neue Notiz'}
      editing={!!pin}
      busy={busy}
      onClose={onClose}
      onFinish={() => void save()}
      onDelete={pin ? () => void removePin() : undefined}
      menu={pin ? <ShareButton type="pin" id={pin.id} /> : undefined}
      finishLabel="Anpinnen"
      steps={[
        {
          key: 'text',
          label: 'Notiz',
          title: 'Was möchtest du anpinnen?',
          valid: !!d.text.trim() || !!d.photo,
          content: (
            <>
              <textarea className="textarea" style={{ background: PIN_HEX[d.color], color: '#2c2a1f', minHeight: 140, fontSize: '1.05rem' }} value={d.text} placeholder="Notiz …" aria-label="Notiz" onChange={(e) => setD({ ...d, text: e.target.value })} maxLength={1000} />
              <div className="swatches">
                {PIN_COLORS.map((c) => (
                  <button key={c} type="button" className="swatch" style={{ background: PIN_HEX[c] }} aria-pressed={d.color === c} aria-label={c} onClick={() => setD({ ...d, color: c })} />
                ))}
              </div>
              <Field label="Foto">
                <PhotoField value={d.photo} onChange={(photo) => setD({ ...d, photo })} />
              </Field>
              <Field label="Verknüpft" help="Termin, Aufgabe oder anderes dazu – erscheint an der Notiz und lässt sich von dort öffnen.">
                <LinkedItems type="pin" id={pin?.id ?? null} pending={links} onPending={setLinks} quick="event" createTitle={d.text.split('\n')[0].slice(0, 120)} />
              </Field>
            </>
          ),
        },
        {
          key: 'who',
          label: 'Für wen',
          title: 'Für wen und wie lange?',
          content: (
            <>
              <Field label="Für">
                <PersonPicker members={members} value={d.forUser} allowBoth={false} noneLabel="Beide" onChange={(v) => setD({ ...d, forUser: v as string | null })} />
              </Field>
              <Field label="Bis (danach automatisch ausgeblendet)">
                <div className="row">
                  <input className="input" type="date" value={d.expiresAt ?? ''} min={today()} onChange={(e) => setD({ ...d, expiresAt: e.target.value || null })} />
                  {d.expiresAt && <IconButton icon="x" label="Ohne Ablauf" onClick={() => setD({ ...d, expiresAt: null })} />}
                </div>
              </Field>
              <ToggleRow label="Oben anheften" checked={d.pinned} onChange={(pinned) => setD({ ...d, pinned })} />
            </>
          ),
        },
      ]}
    />
  );
}

// ---------------------------------------------------------------- Countdowns

const KINDS: Record<Countdown['kind'], { label: string; icon: string }> = {
  birthday: { label: 'Geburtstag', icon: 'cake' },
  anniversary: { label: 'Jahrestag', icon: 'heart' },
  vacation: { label: 'Urlaub', icon: 'plane' },
  custom: { label: 'Ereignis', icon: 'party-popper' },
};

export function countdownText(days: number): string {
  if (days === 0) return 'Heute!';
  if (days === 1) return 'Morgen';
  return `in ${days} Tagen`;
}

function Countdowns() {
  const q = useCountdowns();
  const [edit, setEdit] = useState<Countdown | 'new' | null>(null);
  useOpenParam('c', q.data, setEdit);
  const t0 = today();
  const list = useMemo(
    () =>
      (q.data ?? [])
        .map((c) => ({ c, n: nextDate(c, t0) }))
        .filter((x) => x.n.days >= 0 || x.c.yearly)
        .sort((a, b) => a.n.days - b.n.days),
    [q.data, t0],
  );
  const past = (q.data ?? []).filter((c) => !c.yearly && c.date < t0);
  return (
    <div className="col" style={{ gap: 14 }}>
      {q.isLoading && <Skeleton rows={3} />}
      {q.data && !list.length && (
        <Empty icon="party-popper" title="Keine Countdowns">
          Geburtstage, Urlaub, Jahrestage …
        </Empty>
      )}
      <div className="cd-grid">
        {list.map(({ c, n }) => (
          <button key={c.id} type="button" className="card cd-card" style={{ '--pc': c.color } as CSSProperties} onClick={() => setEdit(c)}>
            <span className="form-ico" style={{ '--fc': c.color } as CSSProperties}>
              <Icon name={c.icon} size={22} />
            </span>
            <div className="cd-days num">{n.days}</div>
            <div className="small muted">{n.days === 1 ? 'Tag' : 'Tage'}</div>
            <div className="strong ellipsis" style={{ maxWidth: '100%' }}>
              {c.title}
            </div>
            <div className="tiny muted">
              {fmtDate(n.date, { weekday: true, short: true })}
              {n.years !== null && c.kind !== 'custom' && n.years > 0 ? ` · ${n.years}.` : ''}
            </div>
          </button>
        ))}
      </div>
      {past.length > 0 && (
        <details className="more">
          <summary>
            <Icon name="chevron-right" size={16} /> Vergangen ({past.length})
          </summary>
          <div className="list">
            {past.map((c) => (
              <div key={c.id} className="list-item click" onClick={() => setEdit(c)}>
                <Icon name={c.icon} className="muted" />
                <span className="grow">{c.title}</span>
                <span className="small muted">{fmtDate(c.date, { year: true, short: true })}</span>
              </div>
            ))}
          </div>
        </details>
      )}
      <Fab label="Neuer Countdown" onClick={() => setEdit('new')} />
      {edit && <CountdownSheet cd={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function CountdownSheet({ cd, onClose }: { cd: Countdown | null; onClose: () => void }) {
  const { members } = useSession();
  const [d, setD] = useState({
    title: cd?.title ?? '',
    date: cd?.date ?? addDays(today(), 30),
    kind: cd?.kind ?? ('custom' as Countdown['kind']),
    yearly: cd?.yearly ?? false,
    icon: cd?.icon ?? 'party-popper',
    color: cd?.color ?? COLORS[0],
    personId: cd?.personId ?? null,
  });
  const save = async () => {
    const r = cd
      ? await act('PUT', `/api/countdowns/${cd.id}`, d, { topics: ['countdowns'], label: 'Countdown', ok: 'Gespeichert' })
      : await act('POST', '/api/countdowns', { ...d, id: uuid() }, { topics: ['countdowns'], label: 'Countdown', queue: true, ok: 'Countdown angelegt' });
    if (r.ok || r.queued) onClose();
  };
  const removeCd = async () => {
    if (!cd) return;
    const r = await act('DELETE', `/api/countdowns/${cd.id}`, undefined, {
      topics: ['countdowns'],
      label: 'Countdown löschen',
      ok: 'Gelöscht',
      undo: () => void act('POST', `/api/countdowns/${cd.id}/restore`, {}, { topics: ['countdowns'], label: 'Wiederherstellen' }),
    });
    if (r.ok) onClose();
  };
  return (
    <Wizard
      title={cd ? 'Countdown bearbeiten' : 'Neuer Countdown'}
      editing={!!cd}
      onClose={onClose}
      menu={cd ? <ShareButton type="countdown" id={cd.id} /> : undefined}
      onFinish={() => void save()}
      onDelete={cd ? () => void removeCd() : undefined}
      finishLabel={cd ? 'Speichern' : 'Countdown anlegen'}
      steps={[
        {
          key: 'kind',
          label: 'Art',
          title: 'Worauf freut ihr euch?',
          valid: !!d.title.trim(),
          content: (
            <>
              <div className="wiz-tiles">
                {(Object.keys(KINDS) as Countdown['kind'][]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="wiz-tile"
                    aria-pressed={d.kind === k}
                    onClick={() => setD({ ...d, kind: k, icon: KINDS[k].icon, yearly: k === 'birthday' || k === 'anniversary' ? true : k === 'vacation' ? false : d.yearly })}
                  >
                    <Icon name={KINDS[k].icon} size={20} />
                    <span className="strong">{KINDS[k].label}</span>
                  </button>
                ))}
              </div>
              <input className="input wiz-big" value={d.title} aria-label="Titel" onChange={(e) => setD({ ...d, title: e.target.value })} placeholder={d.kind === 'vacation' ? 'z. B. Sommerurlaub Italien' : d.kind === 'birthday' ? 'z. B. Mama' : 'Titel'} />
            </>
          ),
        },
        {
          key: 'when',
          label: 'Wann',
          title: d.kind === 'birthday' ? 'Wann ist der Geburtstag?' : 'Wann ist es so weit?',
          valid: !!d.date,
          content: (
            <>
              <input className="input" type="date" aria-label="Datum" value={d.date} onChange={(e) => setD({ ...d, date: e.target.value })} />
              <ToggleRow label="Jedes Jahr" checked={d.yearly} onChange={(yearly) => setD({ ...d, yearly })} />
              {(d.kind === 'birthday' || d.kind === 'anniversary') && (
                <Field label="Gehört zu">
                  <PersonPicker members={members} value={d.personId} allowBoth={false} noneLabel="Niemand von uns" onChange={(v) => setD({ ...d, personId: v as string | null })} />
                </Field>
              )}
            </>
          ),
        },
        {
          key: 'look',
          label: 'Aussehen',
          title: 'Wie soll es aussehen?',
          content: (
            <>
              <Field label="Farbe">
                <Swatches value={d.color} colors={COLORS} onChange={(color) => setD({ ...d, color })} />
              </Field>
              <Field label="Symbol">
                <IconPick value={d.icon} onChange={(icon) => setD({ ...d, icon })} icons={PICKABLE} />
              </Field>
              {cd && (
                <Field label="Verknüpft">
                  <LinkedItems type="countdown" id={cd.id} quick="event" />
                </Field>
              )}
            </>
          ),
        },
      ]}
    />
  );
}

// ---------------------------------------------------------------- Dokumente

const DOC_CATS = ['Allgemein', 'Versicherung', 'Verträge', 'Ausweise', 'Gesundheit', 'Fahrzeug', 'Wohnung', 'Steuer', 'Garantie'];

function Documents() {
  const q = useApi<DocumentItem[]>(['documents'], '/api/documents');
  const { person } = useSession();
  const [edit, setEdit] = useState<DocumentItem | 'new' | null>(null);
  useOpenParam('d', q.data, setEdit);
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
                    <span className="receipt-thumb" style={{ width: 42, height: 42 }}>
                      <Icon name={d.mime.startsWith('image/') ? 'image' : 'file-text'} />
                    </span>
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
      {edit && <DocSheet doc={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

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
            <option key={c} value={c} />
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
