/** Spicy: Tresor für Bilder und Videos + „Ausprobieren“ (Wünsche mit Antwort). Alles Ende-zu-Ende verschlüsselt. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SpicyItem, SpicyWish } from '@shared/types';
import { act } from '../../lib/actions';
import { errorText, uuid } from '../../lib/api';
import { useNewParam } from '../../lib/deeplink';
import { ago } from '../../lib/format';
import { fmtSeconds } from '../chat/recorder';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { allowPick, cleanPhoto, holdKey, openDraft, itemMeta, itemThumb, lock, openJson, saveItem, sealJson, sealMeta, useUnlocked, videoLength, type Draft, type SpicyMeta, type VaultKey } from '../../lib/spicy';
import { toast, toastError } from '../../lib/toast';
import { PageHead } from '../../shell/Shell';
import { Fab } from '../../ui/Fab';
import { Icon } from '../../ui/icons';
import { Button, Chips, Empty, ErrorBox, Field, Menu, Segmented, Sheet, confirmDialog, useLongPress } from '../../ui/kit';
import { CatsSheet, useCats } from './Cats';
import { Decrypting } from './Decrypting';
import { SpicyCamera, type Shot } from './Camera';
import { DetailsSheet, type Details } from './Details';
import { RevealSheet, SpicyGate, WipeSheet } from './Gate';
import { SpicyViewer } from './Viewer';

type Size = 's' | 'm' | 'l';
const SIZES: Array<{ value: Size; label: string }> = [
  { value: 's', label: 'Klein' },
  { value: 'm', label: 'Mittel' },
  { value: 'l', label: 'Groß' },
];
const SIZE_KEY = 'zw.spicy.size';
const savedSize = (): Size => {
  const v = localStorage.getItem(SIZE_KEY);
  return v === 's' || v === 'l' ? v : 'm';
};

export default function Spicy() {
  const [size, setSize] = useState<Size>(savedSize);
  const [tab, setTab] = useState<'vault' | 'wishes'>('vault');
  const [cam, setCam] = useState(false);
  const [sheet, setSheet] = useState<'code' | 'wipe' | 'size' | 'cats' | null>(null);
  const unlocked = useUnlocked();
  // aus dem Chat: nach der PIN gleich die Kamera
  useNewParam(() => setCam(true));
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !unlocked) {
      setSheet(null);
      setCam(false);
    }
    was.current = unlocked;
  }, [unlocked]);
  return (
    <>
      <PageHead
        title="Spicy"
        actions={
          unlocked && (
            <Menu
              items={[
                { label: 'Größe der Vorschau', icon: 'image', onClick: () => setSheet('size'), hidden: tab !== 'vault' },
                { label: 'Kategorien', icon: 'tag', onClick: () => setSheet('cats'), hidden: tab !== 'vault' },
                { label: 'Sperren', icon: 'lock', onClick: lock },
                { label: 'Code zeigen', icon: 'qr-code', onClick: () => setSheet('code') },
                { label: 'Alles löschen', icon: 'trash-2', onClick: () => setSheet('wipe'), danger: true },
              ]}
            />
          )
        }
        tabs={
          unlocked && (
            <Segmented
              value={tab}
              onChange={setTab}
              label="Bereich"
              options={[
                { value: 'vault', label: 'Tresor' },
                { value: 'wishes', label: 'Ausprobieren' },
              ]}
            />
          )
        }
      />
      <SpicyGate>
        {tab === 'vault' ? <Vault size={size} cam={cam} setCam={setCam} /> : <Wishes />}
        {sheet === 'size' && (
          <Sheet open onClose={() => setSheet(null)} title="Größe der Vorschau">
            <Segmented
              value={size}
              onChange={(v) => {
                setSize(v);
                localStorage.setItem(SIZE_KEY, v);
              }}
              label="Größe"
              full
              options={SIZES}
            />
          </Sheet>
        )}
        {sheet === 'cats' && <CatsSheet onClose={() => setSheet(null)} />}
        {sheet === 'code' && <RevealSheet onClose={() => setSheet(null)} />}
        {sheet === 'wipe' && <WipeSheet onClose={() => setSheet(null)} onDone={() => undefined} />}
      </SpicyGate>
    </>
  );
}

// ---------------------------------------------------------------- Tresor

async function sendToChat(id: string): Promise<boolean> {
  const r = await act('POST', '/api/chat', { id: uuid(), kind: 'spicy', spicyId: id }, { topics: ['chat'], label: 'Senden', ok: 'Geschickt' });
  return r.ok;
}

function Vault({ size, cam, setCam }: { size: Size; cam: boolean; setCam: (v: boolean) => void }) {
  const q = useApi<SpicyItem[]>(['spicy', 'items'], '/api/spicy/items');
  const [view, setView] = useState<SpicyItem | null>(null);
  const [busy, setBusy] = useState(0);
  const [picked, setPicked] = useState<File[] | null>(null);
  const [edit, setEdit] = useState<{ item: SpicyItem; meta: SpicyMeta } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  // Kategorien: welche hat was, und wonach wird gefiltert
  const cats = useCats().list ?? [];
  const [metas, setMetas] = useState<Record<string, SpicyMeta>>({});
  const [only, setOnly] = useState('');
  const cat = cats.some((c) => c.id === only) ? only : '';
  useEffect(() => {
    let on = true;
    void Promise.all((q.data ?? []).map(async (i) => [i.id, await itemMeta(i).catch(() => null)] as const)).then((l) => on && setMetas(Object.fromEntries(l.filter((x): x is [string, SpicyMeta] => !!x[1]))));
    return () => void (on = false);
  }, [q.data]);
  const list = q.data?.filter((i) => !cat || metas[i.id]?.cat === cat);

  const { me } = useSession();
  const uid = me.user!.id;
  // Aufnahme vom letzten Mal, die noch nicht gespeichert war
  const [left, setLeft] = useState<(Shot & { draft: Draft }) | null>(null);
  const look = useCallback(async () => {
    const d = await openDraft(uid).catch(() => null);
    setLeft(d);
    if (d) toast('Deine letzte Aufnahme war noch nicht gespeichert');
  }, [uid]);
  useEffect(() => void look(), [look]);

  const save = async (s: Shot & { id?: string; vault: VaultKey }, send: boolean) => {
    try {
      const i = await saveItem(s.blob, s.meta, s.vault, s.id);
      void q.refetch();
      if (send) await sendToChat(i.id);
      return true;
    } catch (e) {
      toastError(errorText(e));
      return false;
    }
  };
  const pick = async (files: File[], info: Details) => {
    setPicked(null);
    setBusy(files.length);
    const vault = holdKey();
    let n = 0;
    for (const f of files) {
      try {
        const video = f.type.startsWith('video/');
        if (video && f.size > 200 * 1024 * 1024) throw new Error('Video ist zu groß (höchstens 200 MB)');
        const meta: SpicyMeta = video ? { kind: 'video', mime: f.type, duration: await videoLength(f) } : { kind: 'image', mime: 'image/jpeg', duration: null };
        if (await save({ vault, blob: video ? f : await cleanPhoto(f), meta: { ...meta, ...info } }, false)) n++;
      } catch (e) {
        toastError(errorText(e));
      }
      setBusy((b) => b - 1);
    }
    setBusy(0);
    // die App kann das Original nicht selbst löschen
    if (n) toast('Im Tresor – das Original liegt noch in deiner Galerie');
  };

  return (
    <>
      {q.isLoading && <Decrypting />}
      {q.error && !q.data && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
      {q.data?.length === 0 && !busy && <Empty icon="flame" title="Noch leer" />}
      {!!cats.length && !!q.data?.length && <Chips scroll value={cat} onChange={setOnly} options={[{ value: '', label: 'Alle' }, ...cats.map((c) => ({ value: c.id, label: c.name }))]} />}
      {cat && !busy && !list?.length && <Empty icon="tag" title="Nichts in dieser Kategorie" />}
      <div className={`spicy-grid ${size}`}>
        {Array.from({ length: busy }, (_, i) => (
          <span key={`b${i}`} className="spicy-tile">
            <span className="spinner" />
          </span>
        ))}
        {list?.map((i) => <Tile key={i.id} item={i} onOpen={() => setView(i)} onEdit={(meta) => setEdit({ item: i, meta })} />)}
      </div>
      <input
        ref={file}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        onChange={(e) => {
          const l = [...(e.target.files ?? [])];
          e.target.value = '';
          if (l.length) setPicked(l);
        }}
      />
      <Fab
        label="Hinzufügen"
        actions={[
          {
            label: 'Aus der Galerie',
            icon: 'image',
            onClick: () => {
              allowPick();
              file.current?.click();
            },
          },
          { label: 'Aufnehmen', icon: 'camera', onClick: () => setCam(true) },
        ]}
      />
      {(cam || left) && (
        <SpicyCamera
          key={left?.draft.id ?? 'neu'}
          start={left ?? undefined}
          onClose={() => {
            setCam(false);
            void look();
          }}
          onSave={save}
        />
      )}
      {picked && <DetailsSheet title={picked.length > 1 ? `${picked.length} Dateien in den Tresor` : 'In den Tresor'} onClose={() => setPicked(null)} onSave={(d) => void pick(picked, d)} />}
      {view && (
        <SpicyViewer
          item={view}
          onClose={() => setView(null)}
          onSend={async () => {
            if (await confirmDialog({ title: 'In den Chat schicken?', text: 'Dort steht nur eine Warnung. Öffnen geht mit PIN.', ok: 'Schicken' })) await sendToChat(view.id);
          }}
          onEdit={(meta) => setEdit({ item: view, meta })}
          onDelete={async () => {
            if (!(await confirmDialog({ title: 'Endgültig löschen?', text: 'Für euch beide, ohne Papierkorb.', ok: 'Löschen', danger: true }))) return;
            const r = await act('DELETE', `/api/spicy/items/${view.id}`, undefined, { topics: ['spicy', 'chat'], label: 'Löschen', ok: 'Gelöscht' });
            if (r.ok) setView(null);
          }}
        />
      )}
      {edit && (
        <DetailsSheet
          title="Titel und Details"
          start={edit.meta}
          onClose={() => setEdit(null)}
          onSave={async (d) => {
            const metaBox = await sealMeta(edit.item.id, { ...edit.meta, ...d });
            const r = await act('PATCH', `/api/spicy/items/${edit.item.id}`, { metaBox }, { closes: true, topics: ['spicy'], label: 'Titel' });
            if (!r.ok) return;
            setView((v) => v && { ...edit.item, metaBox });
            setEdit(null);
          }}
        />
      )}
    </>
  );
}

/** Kachel mit scharfer Vorschau – zu sehen erst nach der PIN */
function Tile({ item, onOpen, onEdit }: { item: SpicyItem; onOpen: () => void; /** lang drücken */ onEdit: (m: SpicyMeta) => void }) {
  const { members } = useSession();
  const [d, setD] = useState<{ url: string | null; meta: SpicyMeta } | null>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    let on = true;
    let url: string | null = null;
    Promise.all([itemMeta(item), itemThumb(item)]).then(
      ([meta, t]) => {
        if (!on) return;
        url = t ? URL.createObjectURL(t) : null;
        setD({ url, meta });
      },
      () => on && setBad(true),
    );
    return () => {
      on = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [item]);
  const lp = useLongPress(() => d && onEdit(d.meta));
  const who = members.find((m) => m.id === item.by)?.name ?? '';
  return (
    <button type="button" className="spicy-tile" disabled={bad} aria-label={`${d?.meta.kind === 'video' ? 'Video' : 'Bild'}${d?.meta.title ? ` „${d.meta.title}“` : ''} von ${who}, ${ago(item.createdAt)}`} onClick={onOpen} {...lp}>
      {d?.url && <img src={d.url} alt="" draggable={false} />}
      {(bad || !d?.url || d.meta.kind === 'video') && <Icon name={bad ? 'alert' : d?.meta.kind === 'video' ? 'play' : 'image'} size={24} />}
      {d?.meta.title && <span className="spicy-title">{d.meta.title}</span>}
      {!!d?.meta.duration && <small>{fmtSeconds(d.meta.duration)}</small>}
    </button>
  );
}

// ---------------------------------------------------------------- Ausprobieren

interface Body {
  title: string;
  note: string;
}
type Answer = 'yes' | 'maybe' | 'no';
const ANSWERS: Array<{ value: Answer; label: string }> = [
  { value: 'yes', label: 'Ja, gern' },
  { value: 'maybe', label: 'Vielleicht' },
  { value: 'no', label: 'Lieber nicht' },
];
type Wish = SpicyWish & { body: Body | null; answer: Answer | null };

function Wishes() {
  const q = useApi<SpicyWish[]>(['spicy', 'wishes'], '/api/spicy/wishes');
  const [list, setList] = useState<Wish[] | null>(null);
  const [edit, setEdit] = useState<Wish | 'new' | null>(null);
  useEffect(() => {
    if (!q.data) return;
    let on = true;
    void Promise.all(
      q.data.map(async (w) => ({
        ...w,
        body: await openJson<Body>(`${w.id}:wunsch`, w.bodyBox).catch(() => null),
        answer: w.replyBox ? await openJson<Answer>(`${w.id}:antwort`, w.replyBox).catch(() => null) : null,
      })),
    ).then((l) => on && setList(l));
    return () => void (on = false);
  }, [q.data]);
  const open = list?.filter((w) => !w.doneAt) ?? [];
  const done = list?.filter((w) => w.doneAt) ?? [];
  return (
    <div className="col" style={{ gap: 12 }}>
      {!list && !q.error && <Decrypting />}
      {q.error && !q.data && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
      {list?.length === 0 && <Empty icon="sparkles" title="Worauf hättest du mal Lust?" />}
      {open.map((w) => (
        <WishCard key={w.id} w={w} onEdit={() => setEdit(w)} />
      ))}
      {done.length > 0 && <div className="palette-sub">Ausprobiert</div>}
      {done.map((w) => (
        <WishCard key={w.id} w={w} onEdit={() => setEdit(w)} />
      ))}
      <Fab label="Neuer Wunsch" onClick={() => setEdit('new')} />
      {edit && <WishSheet w={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

const patchWish = (id: string, body: Record<string, unknown>) => act('PATCH', `/api/spicy/wishes/${id}`, body, { topics: ['spicy'], label: 'Wunsch' });

function WishCard({ w, onEdit }: { w: Wish; onEdit: () => void }) {
  const { me, members } = useSession();
  const mine = w.by === me.user?.id;
  const who = members.find((m) => m.id === w.by)?.name ?? '';
  const other = members.find((m) => m.id !== w.by)?.name ?? '';
  return (
    <div className={`card col spicy-wish${w.doneAt ? ' done' : ''}`}>
      <div className="row">
        <div className="grow">
          <div className="strong">{w.body?.title ?? 'Nicht lesbar'}</div>
          <div className="small muted">
            {mine ? 'Du' : who} · {ago(w.createdAt)}
          </div>
        </div>
        <Menu
          size="small"
          items={[
            { label: w.doneAt ? 'Wieder offen' : 'Ausprobiert', icon: w.doneAt ? 'refresh' : 'check', onClick: () => void patchWish(w.id, { done: !w.doneAt }) },
            { label: 'Bearbeiten', icon: 'pencil', onClick: onEdit, hidden: !mine || !w.body },
            { label: 'Löschen', icon: 'trash-2', danger: true, hidden: !mine, onClick: () => void act('DELETE', `/api/spicy/wishes/${w.id}`, undefined, { topics: ['spicy'], label: 'Löschen', ok: 'Gelöscht' }) },
          ]}
        />
      </div>
      {w.body?.note && <div className="spicy-note">{w.body.note}</div>}
      {mine ? (
        <span className={`badge${w.answer === 'yes' ? ' accent' : ''}`}>{w.answer ? `${other}: ${ANSWERS.find((a) => a.value === w.answer)?.label}` : `${other} hat noch nicht geantwortet`}</span>
      ) : (
        !w.doneAt && (
          <Chips<Answer | ''>
            value={w.answer ?? ''}
            options={ANSWERS}
            onChange={async (v) => void patchWish(w.id, { replyBox: v && v !== w.answer ? await sealJson(`${w.id}:antwort`, v) : null })}
          />
        )
      )}
    </div>
  );
}

function WishSheet({ w, onClose }: { w: Wish | null; onClose: () => void }) {
  const [title, setTitle] = useState(w?.body?.title ?? '');
  const [note, setNote] = useState(w?.body?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [id] = useState(() => w?.id ?? uuid());
  const save = async () => {
    setBusy(true);
    const bodyBox = await sealJson(`${id}:wunsch`, { title: title.trim(), note: note.trim() } satisfies Body);
    const r = w ? await patchWish(id, { bodyBox }) : await act('POST', '/api/spicy/wishes', { id, bodyBox }, { closes: true, topics: ['spicy'], label: 'Wunsch' });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={w ? 'Wunsch bearbeiten' : 'Neuer Wunsch'}
      footer={
        <Button variant="primary" block loading={busy} disabled={!title.trim()} onClick={() => void save()}>
          {w ? 'Speichern' : 'Fragen'}
        </Button>
      }
    >
      <Field label="Was möchtest du ausprobieren?">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoComplete="off" autoFocus />
      </Field>
      <Field label="Mehr dazu (optional)">
        <textarea className="input" rows={4} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} autoComplete="off" />
      </Field>
    </Sheet>
  );
}
