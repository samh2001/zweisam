/** Spicy: Tresor für Bilder und Videos + „Ausprobieren“ (Wünsche mit Antwort). Alles Ende-zu-Ende verschlüsselt. */
import { useEffect, useRef, useState } from 'react';
import type { SpicyItem, SpicyWish } from '@shared/types';
import { act } from '../../lib/actions';
import { errorText, uuid } from '../../lib/api';
import { useNewParam } from '../../lib/deeplink';
import { ago } from '../../lib/format';
import { fmtSeconds } from '../chat/recorder';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { allowPick, cleanPhoto, itemMeta, itemThumb, lock, openJson, saveItem, sealJson, useUnlocked, videoLength, type SpicyMeta } from '../../lib/spicy';
import { toast, toastError } from '../../lib/toast';
import { PageHead } from '../../shell/Shell';
import { Fab } from '../../ui/Fab';
import { Icon } from '../../ui/icons';
import { Button, Chips, Empty, ErrorBox, Field, Menu, Segmented, Sheet, Skeleton, confirmDialog } from '../../ui/kit';
import { SpicyCamera, type Shot } from './Camera';
import { RevealSheet, SpicyGate, WipeSheet } from './Gate';
import { SpicyViewer } from './Viewer';

export default function Spicy() {
  const [tab, setTab] = useState<'vault' | 'wishes'>('vault');
  const [cam, setCam] = useState(false);
  const [sheet, setSheet] = useState<'code' | 'wipe' | null>(null);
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
        {tab === 'vault' ? <Vault cam={cam} setCam={setCam} /> : <Wishes />}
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

function Vault({ cam, setCam }: { cam: boolean; setCam: (v: boolean) => void }) {
  const q = useApi<SpicyItem[]>(['spicy', 'items'], '/api/spicy/items');
  const [view, setView] = useState<SpicyItem | null>(null);
  const [busy, setBusy] = useState(0);
  const file = useRef<HTMLInputElement>(null);

  const save = async (s: Shot, send: boolean) => {
    try {
      const i = await saveItem(s.blob, s.meta);
      void q.refetch();
      if (send) await sendToChat(i.id);
      return true;
    } catch (e) {
      toastError(errorText(e));
      return false;
    }
  };
  const pick = async (files: File[]) => {
    setBusy(files.length);
    let n = 0;
    for (const f of files) {
      try {
        const video = f.type.startsWith('video/');
        if (video && f.size > 95 * 1024 * 1024) throw new Error('Video ist zu groß (höchstens 95 MB)');
        const meta: SpicyMeta = video ? { kind: 'video', mime: f.type, duration: await videoLength(f) } : { kind: 'image', mime: 'image/jpeg', duration: null };
        if (await save({ blob: video ? f : await cleanPhoto(f), meta }, false)) n++;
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
      {q.isLoading && <Skeleton rows={3} />}
      {q.error && !q.data && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
      {q.data?.length === 0 && !busy && <Empty icon="flame" title="Noch leer" />}
      <div className="spicy-grid">
        {Array.from({ length: busy }, (_, i) => (
          <span key={`b${i}`} className="spicy-tile">
            <span className="spinner" />
          </span>
        ))}
        {q.data?.map((i) => <Tile key={i.id} item={i} onOpen={() => setView(i)} />)}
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
          if (l.length) void pick(l);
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
      {cam && <SpicyCamera onClose={() => setCam(false)} onSave={save} />}
      {view && (
        <SpicyViewer
          item={view}
          onClose={() => setView(null)}
          onSend={async () => {
            if (await confirmDialog({ title: 'In den Chat schicken?', text: 'Dort steht nur eine Warnung. Öffnen geht mit PIN.', ok: 'Schicken' })) await sendToChat(view.id);
          }}
          onDelete={async () => {
            if (!(await confirmDialog({ title: 'Endgültig löschen?', text: 'Für euch beide, ohne Papierkorb.', ok: 'Löschen', danger: true }))) return;
            const r = await act('DELETE', `/api/spicy/items/${view.id}`, undefined, { topics: ['spicy', 'chat'], label: 'Löschen', ok: 'Gelöscht' });
            if (r.ok) setView(null);
          }}
        />
      )}
    </>
  );
}

/** Verschwommene Kachel – scharf erst beim Öffnen */
function Tile({ item, onOpen }: { item: SpicyItem; onOpen: () => void }) {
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
  const who = members.find((m) => m.id === item.by)?.name ?? '';
  return (
    <button type="button" className="spicy-tile" disabled={bad} aria-label={`${d?.meta.kind === 'video' ? 'Video' : 'Bild'} von ${who}, ${ago(item.createdAt)}`} onClick={onOpen}>
      {d?.url && <img src={d.url} alt="" draggable={false} />}
      <Icon name={bad ? 'alert' : d?.meta.kind === 'video' ? 'play' : 'eye'} size={24} />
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
      {!list && !q.error && <Skeleton rows={3} />}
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
    const r = w ? await patchWish(id, { bodyBox }) : await act('POST', '/api/spicy/wishes', { id, bodyBox }, { topics: ['spicy'], label: 'Wunsch' });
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
