/**
 * Chat zwischen den beiden: Text, Bilder, Videos, Zeichnungen (Editor in Draw.tsx). Lange drücken → Reaktionen,
 * Antworten, Kopieren, Weitermalen, Bearbeiten, Löschen. Doppeltippen → ❤️. Nur in der persönlichen App.
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import type { ChatMessage } from '@shared/types';
import { act } from '../../lib/actions';
import { api, ApiError, errorText, fileUrl, shrinkImage, uuid } from '../../lib/api';
import { qc, useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { dateOf, dayLabel, timeOf } from '../../lib/format';
import { toast, toastError } from '../../lib/toast';
import { burst, buzz } from '../../lib/fx';
import { PageHead } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Avatar, Empty, IconButton, Popover, Skeleton, useLongPress } from '../../ui/kit';

const DrawEditor = lazy(() => import('./Draw').then((m) => ({ default: m.DrawEditor })));

interface ChatData {
  messages: ChatMessage[];
  more: boolean;
  reads: Record<string, string>;
}
interface Pending {
  id: string;
  kind: ChatMessage['kind'];
  text: string | null;
  preview: string | null;
  progress: number;
  error?: string;
  file?: Blob;
  name?: string;
  replyTo: string | null;
}

const KEY = ['chat', 'list'];
const REACTIONS = ['❤️', '😂', '👍', '😮', '😢', '🔥'];
const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

/** Upload mit Fortschritt (fetch kann das nicht) */
function uploadChat(file: Blob, name: string, onProgress: (p: number) => void): Promise<{ id: string; mime: string }> {
  return new Promise((res, rej) => {
    const fd = new FormData();
    fd.append('file', file, name);
    const x = new XMLHttpRequest();
    x.open('POST', '/api/chat/upload');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      let body: { id?: string; mime?: string; message?: string } = {};
      try {
        body = JSON.parse(x.responseText);
      } catch {
        /* kein JSON */
      }
      if (x.status >= 200 && x.status < 300 && body.id) res(body as { id: string; mime: string });
      else rej(new Error(body.message || (x.status === 413 ? 'Datei ist zu groß' : `Hochladen fehlgeschlagen (${x.status})`)));
    };
    x.onerror = () => rej(new Error('Keine Verbindung zum Server'));
    x.send(fd);
  });
}

export default function Chat() {
  const { me, isWall, members, person } = useSession();
  const uid = me.user?.id ?? '';
  const partner = members.find((m) => m.id !== uid) ?? null;
  const q = useApi<ChatData>(KEY, isWall ? null : '/api/chat?limit=80');
  const [older, setOlder] = useState<ChatMessage[]>([]);
  const [moreOld, setMoreOld] = useState<boolean | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [text, setText] = useState('');
  const [reply, setReply] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [menu, setMenu] = useState<{ m: ChatMessage; el: HTMLElement } | null>(null);
  const [draw, setDraw] = useState<{ bg: string | null } | null>(null);
  const [view, setView] = useState<ChatMessage | null>(null);
  const [typing, setTyping] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const atBottom = useRef(true);

  const all = useMemo(() => {
    const seen = new Set<string>();
    return [...older, ...(q.data?.messages ?? [])].filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  }, [older, q.data]);
  const byId = useMemo(() => new Map(all.map((m) => [m.id, m])), [all]);
  const partnerRead = partner ? q.data?.reads[partner.id] ?? '' : '';
  const lastMine = [...all].reverse().find((m) => m.from === uid && !m.deletedAt);

  // ------------------------------------------------------------ Seitenaufbau: volle Höhe, Liste scrollt innen
  useEffect(() => {
    document.body.classList.add('chat-open');
    const nav = () => {
      const h = (document.querySelector('.bottom-nav') as HTMLElement | null)?.offsetHeight ?? 0;
      document.body.style.setProperty('--navh', `${h}px`);
    };
    nav();
    window.addEventListener('resize', nav);
    return () => {
      document.body.classList.remove('chat-open', 'chat-typing');
      window.removeEventListener('resize', nav);
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle('chat-typing', typing);
  }, [typing]);

  // ------------------------------------------------------------ Gelesen + „schaut gerade rein“ (kein Push)
  useEffect(() => {
    if (isWall || !uid) return;
    const ping = (active: boolean) => void api('POST', '/api/chat/read', { active }).then(() => qc.invalidateQueries({ queryKey: ['chat', 'unread'] })).catch(() => undefined);
    const vis = () => ping(document.visibilityState === 'visible');
    if (document.visibilityState === 'visible') ping(true);
    const t = window.setInterval(() => document.visibilityState === 'visible' && ping(true), 30_000);
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
      ping(false);
    };
  }, [isWall, uid]);
  const lastId = q.data?.messages.at(-1)?.id;
  useEffect(() => {
    if (lastId && document.visibilityState === 'visible') void api('POST', '/api/chat/read', { active: true }).catch(() => undefined);
  }, [lastId]);

  // ------------------------------------------------------------ Scrollen: unten bleiben, wenn man unten war
  const toBottom = (smooth = false) => {
    const el = list.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };
  useLayoutEffect(() => {
    if (atBottom.current) toBottom();
  }, [all.length, pending.length, q.data]);
  const onScroll = () => {
    const el = list.current!;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  if (isWall) return <Navigate to="/" replace />;

  const loadOlder = async () => {
    const first = all[0];
    if (!first) return;
    const el = list.current!;
    const h = el.scrollHeight;
    try {
      const r = await api<ChatData>('GET', `/api/chat?limit=60&before=${encodeURIComponent(first.createdAt)}`);
      setOlder((o) => [...r.messages, ...o]);
      setMoreOld(r.more);
      requestAnimationFrame(() => (el.scrollTop = el.scrollHeight - h));
    } catch (e) {
      toastError(errorText(e));
    }
  };

  // ------------------------------------------------------------ Senden
  const sendText = async () => {
    const t = text.trim();
    if (!t) return;
    if (editing) {
      const r = await act('PATCH', `/api/chat/${editing.id}`, { text: t }, { topics: ['chat'], label: 'Nachricht ändern' });
      if (r.ok) {
        setEditing(null);
        setText('');
      }
      return;
    }
    const id = uuid();
    const replyTo = reply?.id ?? null;
    setText('');
    setReply(null);
    atBottom.current = true;
    // sofort anzeigen
    qc.setQueryData<ChatData>(KEY, (o) =>
      o
        ? {
            ...o,
            messages: [...o.messages, { id, from: uid, kind: 'text', text: t, file: null, replyTo, reactions: {}, createdAt: new Date().toISOString(), editedAt: null, deletedAt: null }],
          }
        : o,
    );
    buzz(6);
    await act('POST', '/api/chat', { id, kind: 'text', text: t, replyTo }, { topics: ['chat'], label: 'Nachricht', queue: true });
    ta.current?.focus();
  };

  const sendFile = async (p: Pending) => {
    setPending((l) => [...l.filter((x) => x.id !== p.id), { ...p, progress: 0, error: undefined }]);
    atBottom.current = true;
    try {
      const f = await uploadChat(p.file!, p.name ?? 'datei', (pr) => setPending((l) => l.map((x) => (x.id === p.id ? { ...x, progress: pr } : x))));
      const r = await act('POST', '/api/chat', { id: p.id, kind: p.kind, fileId: f.id, text: p.text, replyTo: p.replyTo }, { topics: ['chat'], label: 'Datei senden', silent: true });
      if (!r.ok) throw r.queued ? new Error('Offline') : (r as { error: unknown }).error;
      await qc.invalidateQueries({ queryKey: KEY });
      setPending((l) => l.filter((x) => x.id !== p.id));
      if (p.preview) setTimeout(() => URL.revokeObjectURL(p.preview!), 5000);
      return true;
    } catch (e) {
      const msg = e instanceof ApiError || e instanceof Error ? e.message : errorText(e);
      setPending((l) => l.map((x) => (x.id === p.id ? { ...x, error: msg } : x)));
      return false;
    }
  };

  const pickFiles = async (files: FileList | null) => {
    if (!files) return;
    const replyTo = reply?.id ?? null;
    setReply(null);
    for (const f of Array.from(files).slice(0, 10)) {
      const video = f.type.startsWith('video/');
      if (!video && !f.type.startsWith('image/')) {
        toastError('Nur Bilder und Videos');
        continue;
      }
      const blob = video ? f : await shrinkImage(f, 2200, 0.86);
      void sendFile({ id: uuid(), kind: video ? 'video' : 'image', text: null, preview: URL.createObjectURL(blob), progress: 0, file: blob, name: f.name, replyTo });
    }
  };

  const sendDrawing = async (png: Blob) => {
    const p: Pending = { id: uuid(), kind: 'drawing', text: null, preview: URL.createObjectURL(png), progress: 0, file: png, name: 'zeichnung.png', replyTo: reply?.id ?? null };
    setReply(null);
    // Editor schließt sofort, Fortschritt läuft im Chat weiter
    void sendFile(p).then((ok) => ok && burst('hearts'));
    return true;
  };

  const react = (m: ChatMessage, emoji: string | null) => {
    const mine = m.reactions[uid];
    const next = mine === emoji ? null : emoji;
    qc.setQueryData<ChatData>(KEY, (o) =>
      o ? { ...o, messages: o.messages.map((x) => (x.id === m.id ? { ...x, reactions: next ? { ...x.reactions, [uid]: next } : Object.fromEntries(Object.entries(x.reactions).filter(([k]) => k !== uid)) } : x)) } : o,
    );
    void act('POST', `/api/chat/${m.id}/react`, { emoji: next }, { topics: ['chat'], label: 'Reaktion' });
  };

  const remove = (m: ChatMessage) =>
    void act('DELETE', `/api/chat/${m.id}`, undefined, { topics: ['chat'], label: 'Nachricht löschen', ok: 'Nachricht gelöscht' });

  // ------------------------------------------------------------ Darstellung
  const rows: ReactNode[] = [];
  let lastDay = '';
  let prev: ChatMessage | null = null;
  for (const m of all) {
    const day = dateOf(m.createdAt);
    if (day !== lastDay) {
      rows.push(
        <div key={`d-${day}`} className="chat-day">
          <span>{dayLabel(day, { weekday: true })}</span>
        </div>,
      );
      lastDay = day;
      prev = null;
    }
    const cont = !!prev && prev.from === m.from && Date.parse(m.createdAt) - Date.parse(prev.createdAt) < 3 * 60_000;
    rows.push(
      <Bubble
        key={m.id}
        m={m}
        mine={m.from === uid}
        cont={cont}
        quote={m.replyTo ? byId.get(m.replyTo) ?? null : null}
        quoteName={(id) => person(id)?.name ?? ''}
        read={m.id === lastMine?.id && partnerRead >= m.createdAt}
        onMenu={(el) => setMenu({ m, el })}
        onHeart={() => react(m, '❤️')}
        onOpen={() => setView(m)}
        onQuote={(id) => document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
      />,
    );
    prev = m;
  }

  return (
    <div className="chat">
      <PageHead
        title={partner ? partner.name : 'Chat'}
        sub={partner ? 'Chat' : undefined}
        actions={partner ? <Avatar person={partner} /> : undefined}
      />
      <div className="chat-list" ref={list} onScroll={onScroll}>
        {q.isLoading && !q.data && <Skeleton rows={5} />}
        {(moreOld ?? q.data?.more) && (
          <button type="button" className="chat-older" onClick={() => void loadOlder()}>
            Ältere Nachrichten
          </button>
        )}
        {q.data && !all.length && !pending.length && (
          <Empty icon="message-circle" title="Noch nichts geschrieben" mood="cheer">
            Schreib was Liebes – oder mal was 🎨
          </Empty>
        )}
        {rows}
        {pending.map((p) => (
          <div key={p.id} className="msg mine pending">
            <div className={`bubble media${p.kind === 'drawing' ? ' drawing' : ''}`}>
              {p.kind === 'video' ? <video src={p.preview ?? undefined} muted playsInline /> : <img src={p.preview ?? undefined} alt="" />}
              <div className="up-cover">
                {p.error ? (
                  <button type="button" className="up-retry" onClick={() => void sendFile(p)}>
                    <Icon name="refresh" size={18} /> Nochmal
                  </button>
                ) : (
                  <span className="up-ring" style={{ '--p': `${Math.round(p.progress * 100)}%` } as CSSProperties}>
                    {Math.round(p.progress * 100)}%
                  </span>
                )}
              </div>
            </div>
            {p.error && (
              <div className="msg-meta error">
                {p.error}
                <button type="button" className="link" onClick={() => setPending((l) => l.filter((x) => x.id !== p.id))}>
                  Verwerfen
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="chat-compose">
        {(reply || editing) && (
          <div className="compose-ctx">
            <Icon name={editing ? 'pencil' : 'reply'} size={16} />
            <div className="grow ellipsis">
              <span className="strong">{editing ? 'Bearbeiten' : person(reply!.from)?.name}</span> <span className="muted">{snippet(editing ?? reply!)}</span>
            </div>
            <IconButton
              icon="x"
              size="small"
              label="Abbrechen"
              onClick={() => {
                if (editing) setText('');
                setReply(null);
                setEditing(null);
              }}
            />
          </div>
        )}
        <div className="compose-row">
          {!editing && (
            <>
              <IconButton icon="image-plus" label="Bild oder Video" className="compose-btn" onClick={() => fileIn.current?.click()} />
              <IconButton icon="brush" label="Zeichnen" className="compose-btn" onClick={() => setDraw({ bg: null })} />
            </>
          )}
          <textarea
            ref={ta}
            className="compose-input"
            rows={1}
            value={text}
            placeholder="Nachricht"
            aria-label="Nachricht"
            maxLength={4000}
            onFocus={() => setTyping(true)}
            onBlur={() => setTyping(false)}
            onChange={(e) => {
              setText(e.target.value);
              const el = e.currentTarget;
              el.style.height = 'auto';
              el.style.height = `${Math.min(140, el.scrollHeight)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !coarse) {
                e.preventDefault();
                void sendText();
              }
            }}
          />
          <button
            type="button"
            className="compose-send"
            aria-label={editing ? 'Speichern' : 'Senden'}
            disabled={!text.trim()}
            onPointerDown={(e) => e.preventDefault() /* Tastatur bleibt offen */}
            onClick={() => void sendText()}
          >
            <Icon name={editing ? 'check' : 'send'} size={20} />
          </button>
        </div>
        <input
          ref={fileIn}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            void pickFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      <Popover anchor={menu?.el ?? null} open={!!menu} onClose={() => setMenu(null)} width={260}>
        {menu && (
          <>
            {!menu.m.deletedAt && (
              <div className="react-row">
                {REACTIONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-label={`Reaktion ${r}`}
                    className={menu.m.reactions[uid] === r ? 'on' : ''}
                    onClick={() => {
                      react(menu.m, r);
                      setMenu(null);
                    }}
                  >
                    {r}
                  </button>
                ))}
              </div>
            )}
            {!menu.m.deletedAt && (
              <MenuBtn
                icon="reply"
                label="Antworten"
                onClick={() => {
                  setReply(menu.m);
                  setEditing(null);
                  setMenu(null);
                  ta.current?.focus();
                }}
              />
            )}
            {menu.m.text && !menu.m.deletedAt && (
              <MenuBtn
                icon="copy"
                label="Kopieren"
                onClick={() => {
                  void navigator.clipboard?.writeText(menu.m.text ?? '').then(() => toast('Kopiert'));
                  setMenu(null);
                }}
              />
            )}
            {(menu.m.kind === 'drawing' || menu.m.kind === 'image') && menu.m.file && (
              <MenuBtn
                icon="brush"
                label="Draufmalen"
                onClick={() => {
                  setDraw({ bg: fileUrl(menu.m.file!.id) ?? null });
                  setReply(menu.m);
                  setMenu(null);
                }}
              />
            )}
            {menu.m.from === uid && menu.m.kind === 'text' && !menu.m.deletedAt && (
              <MenuBtn
                icon="pencil"
                label="Bearbeiten"
                onClick={() => {
                  setEditing(menu.m);
                  setReply(null);
                  setText(menu.m.text ?? '');
                  setMenu(null);
                  setTimeout(() => ta.current?.focus(), 30);
                }}
              />
            )}
            {menu.m.from === uid && !menu.m.deletedAt && (
              <MenuBtn
                icon="trash-2"
                label="Löschen"
                danger
                onClick={() => {
                  remove(menu.m);
                  setMenu(null);
                }}
              />
            )}
          </>
        )}
      </Popover>

      {view?.file && <Lightbox m={view} onClose={() => setView(null)} />}
      {draw && (
        <Suspense fallback={null}>
          <DrawEditor background={draw.bg} onClose={() => setDraw(null)} onSend={sendDrawing} />
        </Suspense>
      )}
    </div>
  );
}

function MenuBtn({ icon, label, onClick, danger }: { icon: string; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" role="menuitem" className={`menu-item${danger ? ' danger' : ''}`} onClick={onClick}>
      <Icon name={icon} size={18} /> {label}
    </button>
  );
}

function snippet(m: ChatMessage): string {
  if (m.deletedAt) return 'Gelöscht';
  if (m.text) return m.text.slice(0, 80);
  return m.kind === 'video' ? 'Video' : m.kind === 'drawing' ? 'Zeichnung' : 'Bild';
}

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*\s*){1,3}$/u;
const URL_RE = /(https?:\/\/[^\s<]+[^\s<.,;:!?)"'])/g;

function linkify(t: string): ReactNode[] {
  return t.split(URL_RE).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

function Bubble({
  m,
  mine,
  cont,
  quote,
  quoteName,
  read,
  onMenu,
  onHeart,
  onOpen,
  onQuote,
}: {
  m: ChatMessage;
  mine: boolean;
  cont: boolean;
  quote: ChatMessage | null;
  quoteName: (id: string) => string;
  read: boolean;
  onMenu: (el: HTMLElement) => void;
  onHeart: () => void;
  onOpen: () => void;
  onQuote: (id: string) => void;
}) {
  const lp = useLongPress(onMenu);
  const lastTap = useRef(0);
  const openT = useRef(0);
  const big = m.kind === 'text' && !!m.text && EMOJI_ONLY.test(m.text.trim());
  const reactions = Object.values(m.reactions);
  const media = (m.kind === 'image' || m.kind === 'drawing' || m.kind === 'video') && m.file && !m.deletedAt;
  return (
    <div id={`msg-${m.id}`} className={`msg${mine ? ' mine' : ' theirs'}${cont ? ' cont' : ''}`}>
      <div
        className={`bubble${big ? ' big' : ''}${media ? ' media' : ''}${m.kind === 'drawing' ? ' drawing' : ''}${m.deletedAt ? ' deleted' : ''}`}
        {...lp}
        onClick={(e) => {
          const now = Date.now();
          if (now - lastTap.current < 300 && !m.deletedAt) {
            onHeart();
            burst('hearts', e.currentTarget, 6);
            lastTap.current = 0;
            return;
          }
          lastTap.current = now;
        }}
      >
        {quote && (
          <button
            type="button"
            className="quote"
            onClick={(e) => {
              e.stopPropagation();
              onQuote(quote.id);
            }}
          >
            <span className="strong">{quoteName(quote.from)}</span>
            <span className="ellipsis">{snippet(quote)}</span>
          </button>
        )}
        {m.deletedAt ? (
          <span className="muted">
            <Icon name="ban" size={14} /> Nachricht gelöscht
          </span>
        ) : media ? (
          m.kind === 'video' ? (
            <video src={fileUrl(m.file!.id)} controls playsInline preload="metadata" />
          ) : (
            <img
              src={fileUrl(m.file!.id)}
              alt={m.kind === 'drawing' ? 'Zeichnung' : 'Bild'}
              loading="lazy"
              onClick={(e) => {
                // einmal tippen = groß ansehen, zweimal = ❤️
                e.stopPropagation();
                const now = Date.now();
                window.clearTimeout(openT.current);
                if (now - lastTap.current < 300) {
                  lastTap.current = 0;
                  onHeart();
                  burst('hearts', e.currentTarget, 6);
                  return;
                }
                lastTap.current = now;
                openT.current = window.setTimeout(onOpen, 300);
              }}
            />
          )
        ) : null}
        {m.text && !m.deletedAt && <div className={media ? 'caption' : 'text'}>{linkify(m.text)}</div>}
      </div>
      {reactions.length > 0 && (
        <div className="msg-reacts" aria-label="Reaktionen">
          {reactions.join('')}
        </div>
      )}
      {(!cont || read) && (
        <div className="msg-meta">
          {timeOf(m.createdAt)}
          {m.editedAt && !m.deletedAt && ' · bearbeitet'}
          {mine && read && (
            <span className="read" aria-label="Gelesen">
              <Icon name="check" size={13} strokeWidth={3} />
              <Icon name="check" size={13} strokeWidth={3} />
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function Lightbox({ m, onClose }: { m: ChatMessage; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="Bild" onClick={onClose}>
      <img src={fileUrl(m.file!.id)} alt="" onClick={(e) => e.stopPropagation()} />
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <a className="icon-btn" href={fileUrl(m.file!.id, true)} aria-label="Speichern" download>
          <Icon name="download" size={21} />
        </a>
        <IconButton icon="x" label="Schließen" onClick={onClose} />
      </div>
    </div>
  );
}
