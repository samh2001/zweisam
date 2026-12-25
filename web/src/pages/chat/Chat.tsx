/**
 * Chat zwischen den beiden: Text, Bilder, Videos, Zeichnungen (Editor in Draw.tsx), Sprachnachrichten, Abstimmungen,
 * Standort und geteilte Einträge (Aufgabe, Termin, Rezept …, Bausteine in parts.tsx). Plus rechts neben dem Eingabefeld.
 * Lange drücken → Reaktionen, Antworten, Kopieren, Anheften, Weitermalen, Bearbeiten, Löschen. Doppeltippen → ❤️,
 * nach rechts wischen → Antworten. Nur in der persönlichen App.
 */
import { CallButton } from '../../ui/Call';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import type { ChatMessage, ChatRefType, Person } from '@shared/types';
import { act } from '../../lib/actions';
import { api, ApiError, errorText, fileUrl, shrinkImage, uuid } from '../../lib/api';
import { qc, useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { dateOf, dayLabel, timeOf } from '../../lib/format';
import { toast, toastError } from '../../lib/toast';
import { burst, buzz } from '../../lib/fx';
import { PageHead } from '../../shell/Shell';
import { openNudge } from '../../ui/Nudge';
import { Icon } from '../../ui/icons';
import { Avatar, Empty, IconButton, Popover, Skeleton, useLongPress } from '../../ui/kit';
import { currentPosition } from '../../lib/geo';
import { AudioPlayer, LocationCard, PlusSheet, PollCard, PollSheet, RefCard, RefPicker, REF_META, SearchSheet, SpicyCard, type PlusChoice } from './parts';
import { RefAttachment, type RefTarget } from './share';
import { canRecord, fmtSeconds, useRecorder, type Recording } from './recorder';
import { useKeyboardOpen } from '../../lib/keyboard';
import { clearTyping, useTyping } from '../../lib/typing';
import { countEmojis, graphemes } from '../../lib/emojis';
import { EmojiPanel } from './EmojiPanel';

const DrawEditor = lazy(() => import('./Draw').then((m) => ({ default: m.DrawEditor })));

interface ChatData {
  messages: ChatMessage[];
  more: boolean;
  reads: Record<string, string>;
  pinned?: ChatMessage[];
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
  duration?: number;
}

const KEY = ['chat', 'list'];
const BARS = [0.5, 0.8, 0.4, 1, 0.7, 0.9, 0.35, 0.75, 1, 0.55, 0.85, 0.45, 0.95, 0.6];
const REACTIONS = ['❤️', '😂', '👍', '😮', '😢', '🔥'];
const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

/** Upload mit Fortschritt (fetch kann das nicht) */
function uploadChat(file: Blob, name: string, onProgress: (p: number) => void, audio = false): Promise<{ id: string; mime: string }> {
  return new Promise((res, rej) => {
    const fd = new FormData();
    fd.append('file', file, name);
    const x = new XMLHttpRequest();
    x.open('POST', `/api/chat/upload${audio ? '?kind=audio' : ''}`);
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

const blank = (id: string, uid: string, kind: ChatMessage['kind'], extra: Partial<ChatMessage>): ChatMessage => ({
  id,
  from: uid,
  kind,
  text: null,
  file: null,
  replyTo: null,
  reactions: {},
  ref: null,
  poll: null,
  location: null,
  spicy: null,
  duration: null,
  pinnedAt: null,
  createdAt: new Date().toISOString(),
  editedAt: null,
  deletedAt: null,
  ...extra,
});

export default function Chat() {
  const nav = useNavigate();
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
  const [plus, setPlus] = useState(false);
  /** Emoji-Tastatur offen (am Handy statt der Bildschirmtastatur) */
  const [emoji, setEmoji] = useState(false);
  /** Schreibmarke merken: beim Öffnen der Emoji-Tastatur verliert das Feld am Handy den Fokus */
  const caret = useRef<number | null>(null);
  const [pollOpen, setPollOpen] = useState(false);
  const [picker, setPicker] = useState<ChatRefType | null>(null);
  /** gewählter Verweis, der mit der nächsten Nachricht mitgeht */
  const [attach, setAttach] = useState<RefTarget | null>(null);
  const [search, setSearch] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [pinIdx, setPinIdx] = useState(0);
  const rec = useRecorder();
  const list = useRef<HTMLDivElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const camIn = useRef<HTMLInputElement>(null);
  const atBottom = useRef(true);
  const lastTypingSent = useRef(0);

  const all = useMemo(() => {
    const seen = new Set<string>();
    return [...older, ...(q.data?.messages ?? [])].filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  }, [older, q.data]);
  const byId = useMemo(() => new Map(all.map((m) => [m.id, m])), [all]);
  const partnerRead = partner ? q.data?.reads[partner.id] ?? '' : '';
  const lastMine = [...all].reverse().find((m) => m.from === uid && !m.deletedAt);
  const pinned = q.data?.pinned ?? [];
  const pin = pinned.length ? pinned[pinIdx % pinned.length] : null;

  // ------------------------------------------------------------ Seitenaufbau: volle Höhe, Liste scrollt innen
  // Layout-Effekt: muss vor dem ersten „nach unten scrollen“ greifen, sonst ist die Liste noch nicht begrenzt
  useLayoutEffect(() => {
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
  // Leiste unten weg beim Aufnehmen und bei offener Tastatur (am Handy: echte Tastatur, nicht nur Fokus – sonst bleibt sie
  // nach „Tastatur zu per Zurück“ verschwunden)
  const kb = useKeyboardOpen();
  useEffect(() => {
    document.body.classList.toggle('chat-typing', (typing && (kb || !coarse)) || emoji || rec.state !== 'idle');
  }, [typing, kb, emoji, rec.state]);

  // ------------------------------------------------------------ „schreibt …“ der anderen Person (lib/typing, app-weit)
  const partnerTyping = useTyping(partner?.id);
  const lastPartnerMsg = [...(q.data?.messages ?? [])].reverse().find((m) => m.from !== uid)?.id;
  // nur bei einer wirklich neuen Nachricht aufhören (nicht schon beim ersten Laden der Liste)
  const seenPartnerMsg = useRef<string | null>(null);
  const loaded = !!q.data;
  useEffect(() => {
    if (!loaded) return;
    if (seenPartnerMsg.current !== null && (lastPartnerMsg ?? '') !== seenPartnerMsg.current) clearTyping(partner?.id);
    seenPartnerMsg.current = lastPartnerMsg ?? '';
  }, [loaded, lastPartnerMsg, partner?.id]);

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

  // ------------------------------------------------------------ Scrollen: startet bei der letzten Nachricht, bleibt unten
  const toBottom = (smooth = false) => {
    const el = list.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
  };
  useLayoutEffect(() => {
    if (atBottom.current) toBottom();
  }, [all.length, pending.length, q.data, partnerTyping]);
  // Später geladene Bilder/Videos und Größenänderungen (Tastatur, Eingabefeld) schieben sonst nach oben
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const stick = () => {
      if (atBottom.current) el.scrollTop = el.scrollHeight;
    };
    const ro = new ResizeObserver(stick);
    ro.observe(el);
    el.addEventListener('load', stick, true);
    el.addEventListener('loadedmetadata', stick, true);
    return () => {
      ro.disconnect();
      el.removeEventListener('load', stick, true);
      el.removeEventListener('loadedmetadata', stick, true);
    };
  }, [isWall]);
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

  /** Zu einer Nachricht springen (Zitat, Angeheftetes, Suche) – lädt ältere bei Bedarf nach */
  const jumpTo = async (m: { id: string; createdAt: string }) => {
    const show = () => {
      const el = document.getElementById(`msg-${m.id}`);
      if (!el) return false;
      atBottom.current = false;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setFlash(m.id);
      window.setTimeout(() => setFlash((f) => (f === m.id ? null : f)), 1600);
      return true;
    };
    if (show()) return;
    const first = all[0];
    if (!first) return;
    try {
      const r = await api<ChatData>('GET', `/api/chat?limit=500&since=${encodeURIComponent(m.createdAt)}&before=${encodeURIComponent(first.createdAt)}`);
      setOlder((o) => [...r.messages, ...o]);
      setMoreOld(true);
      requestAnimationFrame(() => requestAnimationFrame(() => show()));
    } catch (e) {
      toastError(errorText(e));
    }
  };

  // ------------------------------------------------------------ Senden
  const optimistic = (msg: ChatMessage) => {
    atBottom.current = true;
    qc.setQueryData<ChatData>(KEY, (o) => (o ? { ...o, messages: [...o.messages, msg] } : o));
  };

  const sendText = async () => {
    const t = text.trim();
    lastTypingSent.current = 0;
    if (attach && !editing) {
      const ref = attach;
      setAttach(null);
      setText('');
      if (ta.current) ta.current.style.height = 'auto';
      const ok = await sendSpecial('ref', { ref, text: t || null }, REF_META[ref.type].share);
      if (!ok) {
        setAttach(ref);
        setText(t);
      }
      return;
    }
    if (!t) return;
    caret.current = null;
    countEmojis(uid, t);
    if (editing) {
      const was = editing;
      setEditing(null);
      setText('');
      const r = await act('PATCH', `/api/chat/${was.id}`, { text: t }, { topics: ['chat'], label: 'Nachricht ändern' });
      if (!r.ok) {
        setEditing(was);
        setText(t);
      }
      return;
    }
    const id = uuid();
    const replyTo = reply?.id ?? null;
    setText('');
    setReply(null);
    if (ta.current) ta.current.style.height = 'auto';
    optimistic(blank(id, uid, 'text', { text: t, replyTo }));
    buzz(6);
    await act('POST', '/api/chat', { id, kind: 'text', text: t, replyTo }, { topics: ['chat'], label: 'Nachricht', queue: true });
    // Emoji-Tastatur offen: Bildschirmtastatur nicht dazwischenschieben
    if (!emoji || !coarse) ta.current?.focus();
  };

  /** Abstimmung, Standort, Verweis: kleine Nachricht ohne Datei */
  const sendSpecial = async (kind: ChatMessage['kind'], body: Record<string, unknown>, label: string) => {
    const id = uuid();
    const replyTo = reply?.id ?? null;
    setReply(null);
    atBottom.current = true;
    const r = await act('POST', '/api/chat', { id, kind, replyTo, ...body }, { topics: ['chat'], label });
    if (r.ok) {
      buzz(6);
      requestAnimationFrame(() => toBottom(true));
    }
    return r.ok;
  };

  /** Verweis gewählt → hängt über dem Eingabefeld, Nachricht dazu tippen, dann senden */
  const sendRef = (ref: RefTarget) => {
    setPicker(null);
    setEditing(null);
    setAttach(ref);
    window.setTimeout(() => ta.current?.focus(), 80);
  };

  const sendLocation = async () => {
    try {
      toast('Standort wird bestimmt …');
      const p = await currentPosition();
      await sendSpecial('location', { location: { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy ?? null } }, 'Standort senden');
    } catch (e) {
      toastError(e instanceof Error ? e.message : 'Standort nicht verfügbar');
    }
  };

  const sendFile = async (p: Pending) => {
    setPending((l) => [...l.filter((x) => x.id !== p.id), { ...p, progress: 0, error: undefined }]);
    atBottom.current = true;
    try {
      const f = await uploadChat(p.file!, p.name ?? 'datei', (pr) => setPending((l) => l.map((x) => (x.id === p.id ? { ...x, progress: pr } : x))), p.kind === 'audio');
      const r = await act('POST', '/api/chat', { id: p.id, kind: p.kind, fileId: f.id, text: p.text, replyTo: p.replyTo, duration: p.duration ?? null }, { topics: ['chat'], label: 'Datei senden', silent: true });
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

  const sendVoice = (r: Recording | null) => {
    if (!r) return;
    if (r.duration < 0.6) {
      toast('Zu kurz – zum Aufnehmen tippen, zum Senden nochmal');
      return;
    }
    void sendFile({ id: uuid(), kind: 'audio', text: null, preview: null, progress: 0, file: r.blob, name: r.name, replyTo: reply?.id ?? null, duration: r.duration });
    setReply(null);
  };
  rec.onAutoStop(sendVoice);
  const startVoice = async () => {
    try {
      await rec.start();
      buzz(10);
    } catch (e) {
      toastError(e instanceof Error ? e.message : 'Mikrofon nicht verfügbar');
    }
  };

  const onPlus = (c: PlusChoice) => {
    if (c === 'gallery') fileIn.current?.click();
    else if (c === 'camera') camIn.current?.click();
    else if (c === 'draw') setDraw({ bg: null });
    else if (c === 'voice') void startVoice();
    else if (c === 'poll') setPollOpen(true);
    else if (c === 'location') void sendLocation();
    else if (c === 'spicy') nav('/spicy?neu=1');
    else setPicker(c);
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

  const startReply = (m: ChatMessage) => {
    setReply(m);
    setEditing(null);
    buzz(8);
    ta.current?.focus();
  };

  /** „schreibt …“ an die andere Person: beim Tippen alle 3,5 s, „aufgehört“ sofort, wenn das Feld leer wird */
  const onType = (v: string) => {
    setText(v);
    if (v.trim() && Date.now() - lastTypingSent.current > 3500) {
      lastTypingSent.current = Date.now();
      void api('POST', '/api/chat/typing', { active: true }).catch(() => undefined);
    } else if (!v.trim() && lastTypingSent.current) {
      lastTypingSent.current = 0;
      void api('POST', '/api/chat/typing', { active: false }).catch(() => undefined);
    }
  };

  // ------------------------------------------------------------ Emoji-Tastatur
  const grow = () =>
    requestAnimationFrame(() => {
      const el = ta.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.min(140, el.scrollHeight)}px`;
      if (document.activeElement === el && caret.current !== null) el.setSelectionRange(caret.current, caret.current);
    });
  const caretAt = () => Math.min(caret.current ?? text.length, text.length);
  const putEmoji = (e: string) => {
    const i = caretAt();
    const next = text.slice(0, i) + e + text.slice(i);
    if (next.length > 4000) return;
    caret.current = i + e.length;
    onType(next);
    grow();
  };
  const backspace = () => {
    const i = caretAt();
    const last = graphemes(text.slice(0, i)).pop();
    if (!last) return;
    caret.current = i - last.length;
    onType(text.slice(0, i - last.length) + text.slice(i));
    grow();
  };
  const toggleEmoji = () => {
    if (emoji) {
      setEmoji(false);
      ta.current?.focus();
    } else {
      setEmoji(true);
      if (coarse) ta.current?.blur();
      else ta.current?.focus();
    }
  };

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
        uid={uid}
        mine={m.from === uid}
        cont={cont}
        flash={flash === m.id}
        quote={m.replyTo ? byId.get(m.replyTo) ?? null : null}
        quoteName={(id) => person(id)?.name ?? ''}
        person={person}
        read={m.id === lastMine?.id && partnerRead >= m.createdAt}
        onMenu={(el) => setMenu({ m, el })}
        onHeart={() => react(m, '❤️')}
        onOpen={() => setView(m)}
        onQuote={(qm) => void jumpTo(qm)}
        onReply={() => startReply(m)}
      />,
    );
    prev = m;
  }

  const hasText = !!text.trim();
  const canSend = hasText || (!!attach && !editing);
  const hidden = useHidden();
  const voiceOk = canRecord() && !hidden('chat.voice');

  return (
    <div className="chat">
      <PageHead
        title={partner ? partner.name : 'Chat'}
        sub={partnerTyping ? 'schreibt …' : partner ? 'Chat' : undefined}
        actions={
          <>
            {partner && <CallButton />}
            {partner && <IconButton icon="pointer" label="Anstupsen" onClick={() => openNudge('nudge')} />}
            <IconButton icon="search" label="Im Chat suchen" onClick={() => setSearch(true)} />
            {partner && <Avatar person={partner} />}
          </>
        }
      />
      {pin && (
        <div className="chat-pinbar">
          <Icon name="pin" size={16} className="accent-text" />
          <button type="button" className="grow pinbar-main" onClick={() => void jumpTo(pin)}>
            <span className="pinbar-label">Angeheftet{pinned.length > 1 ? ` · ${(pinIdx % pinned.length) + 1}/${pinned.length}` : ''}</span>
            <span className="ellipsis">{snippet(pin)}</span>
          </button>
          {pinned.length > 1 && <IconButton icon="chevron-down" size="small" label="Nächste angeheftete" onClick={() => setPinIdx((i) => i + 1)} />}
          <IconButton icon="pin-off" size="small" label="Lösen" onClick={() => void act('POST', `/api/chat/${pin.id}/pin`, { pinned: false }, { topics: ['chat'], label: 'Lösen' })} />
        </div>
      )}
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
            {p.kind === 'audio' ? (
              <div className="bubble voice-pending">
                <Icon name="mic" size={18} /> {fmtSeconds(p.duration ?? 0)}
                {!p.error && <span className="muted small">{Math.round(p.progress * 100)}%</span>}
                {p.error && (
                  <button type="button" className="up-retry small" onClick={() => void sendFile(p)}>
                    <Icon name="refresh" size={16} /> Nochmal
                  </button>
                )}
              </div>
            ) : (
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
            )}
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
        {partnerTyping && (
          <div className="msg theirs typing-msg" aria-label={`${partner?.name ?? ''} schreibt`}>
            <div className="bubble typing-dots">
              <i />
              <i />
              <i />
            </div>
          </div>
        )}
      </div>

      <div className="chat-compose">
        {(reply || editing) && rec.state === 'idle' && (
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
        {attach && !editing && rec.state === 'idle' && <RefAttachment target={attach} onRemove={() => setAttach(null)} />}
        {rec.state !== 'idle' ? (
          <div className="compose-row rec-row" role="group" aria-label="Sprachnachricht">
            <IconButton icon="trash-2" label="Verwerfen" className="compose-btn" onClick={() => void rec.stop(false)} />
            <div className="rec-live">
              <span className="rec-dot" />
              <span className="rec-time">{fmtSeconds(rec.seconds)}</span>
              <span className="rec-level" aria-hidden="true">
                {BARS.map((f, i) => (
                  <i key={i} style={{ height: 4 + Math.round(rec.level * 20 * f) }} />
                ))}
              </span>
            </div>
            <button type="button" className="compose-send" aria-label="Sprachnachricht senden" disabled={rec.state !== 'recording'} onClick={() => void rec.stop(true).then(sendVoice)}>
              <Icon name="send" size={20} />
            </button>
          </div>
        ) : (
          <div className="compose-row">
            {!editing && (
              <IconButton
                icon="plus"
                label="Anhängen"
                className="compose-btn compose-plus"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => (setEmoji(false), setPlus(true))}
              />
            )}
            <div className="compose-field">
              <textarea
                ref={ta}
                className="compose-input"
                rows={1}
                value={text}
                placeholder="Nachricht"
                aria-label="Nachricht"
                maxLength={4000}
                onFocus={() => {
                  setTyping(true);
                  if (coarse) setEmoji(false);
                }}
                onSelect={(e) => (caret.current = e.currentTarget.selectionEnd)}
                onBlur={() => setTyping(false)}
                onChange={(e) => {
                  caret.current = e.target.selectionEnd;
                  onType(e.target.value);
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
              <button type="button" className="compose-emoji" aria-label={emoji ? 'Emojis schließen' : 'Emojis'} aria-expanded={emoji} onPointerDown={(e) => e.preventDefault()} onClick={toggleEmoji}>
                <Icon name={emoji && coarse ? 'keyboard' : 'smile'} size={22} />
              </button>
            </div>
            {canSend || editing || !voiceOk ? (
              <button
                type="button"
                className="compose-send"
                aria-label={editing ? 'Speichern' : 'Senden'}
                disabled={!canSend}
                onPointerDown={(e) => e.preventDefault() /* Tastatur bleibt offen */}
                onClick={() => void sendText()}
              >
                <Icon name={editing ? 'check' : 'send'} size={20} />
              </button>
            ) : (
              <button type="button" className="compose-send mic" aria-label="Sprachnachricht aufnehmen" onClick={() => void startVoice()}>
                <Icon name="mic" size={21} />
              </button>
            )}
          </div>
        )}
        {emoji && rec.state === 'idle' && <EmojiPanel uid={uid} onPick={putEmoji} onBackspace={backspace} />}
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
        <input
          ref={camIn}
          type="file"
          accept="image/*"
          capture="environment"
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
                  startReply(menu.m);
                  setMenu(null);
                }}
              />
            )}
            {!menu.m.deletedAt && (
              <MenuBtn
                icon={menu.m.pinnedAt ? 'pin-off' : 'pin'}
                label={menu.m.pinnedAt ? 'Lösen' : 'Anheften'}
                onClick={() => {
                  void act('POST', `/api/chat/${menu.m.id}/pin`, { pinned: !menu.m.pinnedAt }, { topics: ['chat'], label: 'Anheften', ok: menu.m.pinnedAt ? undefined : 'Angeheftet' });
                  setPinIdx(0);
                  setMenu(null);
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
            {menu.m.poll && menu.m.from === uid && (
              <MenuBtn
                icon={menu.m.poll.closedAt ? 'refresh' : 'check-circle'}
                label={menu.m.poll.closedAt ? 'Abstimmung wieder öffnen' : 'Abstimmung beenden'}
                onClick={() => {
                  void act('POST', `/api/chat/${menu.m.id}/close`, { closed: !menu.m.poll!.closedAt }, { topics: ['chat'], label: 'Abstimmung' });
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

      <PlusSheet open={plus} onClose={() => setPlus(false)} onPick={onPlus} voice={voiceOk} />
      {pollOpen && <PollSheet onClose={() => setPollOpen(false)} onSend={(question, options) => sendSpecial('poll', { poll: { question, options } }, 'Abstimmung senden')} />}
      {picker && <RefPicker type={picker} onClose={() => setPicker(null)} onPick={sendRef} />}
      {search && (
        <SearchSheet
          snippet={snippet}
          onClose={() => setSearch(false)}
          onJump={(m) => {
            setSearch(false);
            void jumpTo(m);
          }}
        />
      )}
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
  if (m.kind === 'ref' && m.ref) {
    const label = REF_META[m.ref.type].label;
    return `${label === m.ref.title ? label : `${label}: ${m.ref.title}`}${m.text ? ` – ${m.text}` : ''}`;
  }
  if (m.kind === 'poll' && m.poll) return `Abstimmung: ${m.poll.question}`;
  if (m.kind === 'location') return 'Standort';
  if (m.kind === 'spicy') return 'Spicy Inhalt';
  if (m.kind === 'audio') return `Sprachnachricht${m.duration ? ` (${fmtSeconds(m.duration)})` : ''}`;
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
  uid,
  mine,
  cont,
  flash,
  quote,
  quoteName,
  person,
  read,
  onMenu,
  onHeart,
  onOpen,
  onQuote,
  onReply,
}: {
  m: ChatMessage;
  uid: string;
  mine: boolean;
  cont: boolean;
  flash: boolean;
  quote: ChatMessage | null;
  quoteName: (id: string) => string;
  person: (id: string) => Person | undefined;
  read: boolean;
  onMenu: (el: HTMLElement) => void;
  onHeart: () => void;
  onOpen: () => void;
  onQuote: (m: ChatMessage) => void;
  onReply: () => void;
}) {
  const lp = useLongPress(onMenu);
  const lastTap = useRef(0);
  const openT = useRef(0);
  const swipe = useSwipeReply(m.deletedAt ? null : onReply);
  const big = m.kind === 'text' && !!m.text && EMOJI_ONLY.test(m.text.trim());
  const reactions = Object.values(m.reactions);
  const media = (m.kind === 'image' || m.kind === 'drawing' || m.kind === 'video') && m.file && !m.deletedAt;
  const rich = !m.deletedAt && (m.kind === 'ref' || m.kind === 'poll' || m.kind === 'location' || m.kind === 'spicy');
  return (
    <div id={`msg-${m.id}`} className={`msg${mine ? ' mine' : ' theirs'}${cont ? ' cont' : ''}${flash ? ' flash' : ''}`} {...swipe.handlers} style={swipe.style}>
      {swipe.hint}
      <div
        className={`bubble${big ? ' big' : ''}${media ? ' media' : ''}${rich ? ' rich' : ''}${m.kind === 'audio' ? ' audio' : ''}${m.kind === 'drawing' ? ' drawing' : ''}${m.deletedAt ? ' deleted' : ''}`}
        {...lp}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button, a, audio, video, [role="slider"]')) return;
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
              onQuote(quote);
            }}
          >
            <span className="strong">{quoteName(quote.from)}</span>
            <span className="ellipsis">{snippet(quote)}</span>
          </button>
        )}
        {m.pinnedAt && !m.deletedAt && (
          <span className="msg-pin" aria-label="Angeheftet">
            <Icon name="pin" size={12} />
          </span>
        )}
        {m.deletedAt ? (
          <span className="muted">
            <Icon name="ban" size={14} /> Nachricht gelöscht
          </span>
        ) : m.kind === 'ref' && m.ref ? (
          <RefCard r={m.ref} />
        ) : m.kind === 'poll' && m.poll ? (
          <PollCard m={m} uid={uid} person={person} />
        ) : m.kind === 'location' && m.location ? (
          <LocationCard loc={m.location} name={person(m.from)?.name ?? ''} />
        ) : m.kind === 'spicy' && m.spicy ? (
          <SpicyCard spicy={m.spicy} />
        ) : m.kind === 'audio' && m.file ? (
          <AudioPlayer m={m} />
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
        {m.text && !m.deletedAt && <div className={media || rich ? 'caption' : 'text'}>{linkify(m.text)}</div>}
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

/** Nach rechts wischen (Touch) → Antworten, wie in Messengern üblich */
function useSwipeReply(onReply: (() => void) | null) {
  const st = useRef<{ x: number; y: number; dx: number; active: boolean; locked: boolean } | null>(null);
  const [dx, setDx] = useState(0);
  if (!onReply) return { handlers: {}, style: undefined, hint: null };
  const end = () => {
    if (st.current?.active && st.current.dx > 64) onReply();
    st.current = null;
    setDx(0);
  };
  return {
    handlers: {
      onTouchStart: (e: React.TouchEvent) => {
        const t = e.touches[0];
        st.current = { x: t.clientX, y: t.clientY, dx: 0, active: false, locked: false };
      },
      onTouchMove: (e: React.TouchEvent) => {
        const s = st.current;
        if (!s || s.locked) return;
        const t = e.touches[0];
        const x = t.clientX - s.x;
        const y = t.clientY - s.y;
        if (!s.active) {
          if (Math.abs(y) > 10 && Math.abs(y) > Math.abs(x)) {
            s.locked = true;
            return;
          }
          if (x > 12) s.active = true;
          else return;
        }
        s.dx = Math.max(0, Math.min(90, x));
        setDx(s.dx);
      },
      onTouchEnd: end,
      onTouchCancel: end,
    },
    style: dx ? ({ transform: `translateX(${dx}px)`, transition: 'none' } as CSSProperties) : undefined,
    hint: dx ? (
      <span className={`swipe-hint${dx > 64 ? ' on' : ''}`} style={{ opacity: Math.min(1, dx / 64) }}>
        <Icon name="reply" size={18} />
      </span>
    ) : null,
  };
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
