/**
 * Anstupsen & Anfragen: kleines Blatt mit Grund (Anstupsen) bzw. Frage (Anfrage). Bei der anderen Person poppt es
 * sofort auf und vibriert mehrmals; Anfragen beantwortet sie mit Ja / Später / Nein – die Antwort poppt beim Absender auf.
 * Öffnen von überall mit `openNudge()`; `NudgeHost` sitzt einmal im Rahmen der App.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Nudge, NudgeAnswer, NudgeKind } from '@shared/types';
import { act } from '../lib/actions';
import { uuid } from '../lib/api';
import { useApi } from '../lib/query';
import { useSession } from '../lib/session';
import { sounds } from '../lib/fx';
import { Avatar, Button, Segmented, Sheet } from './kit';

const NUDGE_REASONS: { emoji: string; text: string }[] = [
  { emoji: '👀', text: 'Schau mal aufs Handy' },
  { emoji: '📞', text: 'Ruf mich bitte an' },
  { emoji: '🙋', text: 'Komm mal kurz her' },
  { emoji: '💕', text: 'Ich denk an dich' },
  { emoji: '⏰', text: 'Wir müssen los' },
];
const REQUESTS: { emoji: string; text: string }[] = [
  { emoji: '🍕', text: 'Was zu essen holen?' },
  { emoji: '🚬', text: 'Eine rauchen gehen?' },
  { emoji: '☕', text: 'Kaffee?' },
  { emoji: '🚶', text: 'Kurz raus, spazieren?' },
  { emoji: '🛋️', text: 'Film schauen?' },
  { emoji: '🛒', text: 'Einkaufen fahren?' },
];
const ANSWERS: { value: NudgeAnswer; label: string; emoji: string }[] = [
  { value: 'yes', label: 'Ja', emoji: '👍' },
  { value: 'later', label: 'Später', emoji: '⏳' },
  { value: 'no', label: 'Nein', emoji: '🙅' },
];
const ANSWER_TEXT: Record<NudgeAnswer, string> = { yes: 'Ja! 👍', later: 'Später ⏳', no: 'Nein 🙅', seen: 'Gesehen 👀' };

// ---------------------------------------------------------------- von überall öffnen
let openKind: NudgeKind | null = null;
const subs = new Set<() => void>();
export function openNudge(kind: NudgeKind = 'nudge') {
  openKind = kind;
  subs.forEach((f) => f());
}
function closeNudge() {
  openKind = null;
  subs.forEach((f) => f());
}
function useOpenKind() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => openKind,
  );
}

/** Vibrieren – nur am Handy und erst, nachdem einmal getippt wurde (sonst blockiert der Browser mit Warnung) */
function vibrate(pattern: number[]) {
  try {
    const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (ua && !ua.hasBeenActive) return;
    navigator.vibrate?.(pattern);
  } catch {
    /* egal */
  }
}
/** Kräftig, mehrmals */
const strongBuzz = () => vibrate([500, 150, 500, 150, 500, 150, 800]);

export function NudgeHost() {
  const { me, isWall } = useSession();
  const kind = useOpenKind();
  const q = useApi<{ incoming: Nudge[]; answers: Nudge[] }>(['nudges'], isWall || !me.user ? null : '/api/nudges', { refetchInterval: 60_000 });
  const incoming = q.data?.incoming[0] ?? null;
  const answer = incoming ? null : (q.data?.answers[0] ?? null);
  const buzzed = useRef(new Set<string>());
  // Neues beim Ankommen einmal kräftig vibrieren lassen
  useEffect(() => {
    const n = incoming ?? answer;
    if (!n || buzzed.current.has(n.id)) return;
    buzzed.current.add(n.id);
    if (incoming) strongBuzz();
    else vibrate([200, 100, 200]);
    sounds.done();
  }, [incoming, answer]);
  if (isWall || !me.user) return null;
  return (
    <>
      {kind && <NudgeSheet initial={kind} onClose={closeNudge} />}
      {incoming && <IncomingPopup n={incoming} />}
      {answer && <AnswerPopup n={answer} />}
    </>
  );
}

function NudgeSheet({ initial, onClose }: { initial: NudgeKind; onClose: () => void }) {
  const { me, person } = useSession();
  const partner = me.members.find((m) => m.id !== me.user?.id) ?? null;
  const [kind, setKind] = useState<NudgeKind>(initial);
  const [pick, setPick] = useState<{ emoji: string; text: string } | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const list = kind === 'nudge' ? NUDGE_REASONS : REQUESTS;
  const finalText = text.trim() || pick?.text || '';
  const send = async () => {
    setBusy(true);
    const r = await act<Nudge>(
      'POST',
      '/api/nudges',
      { id: uuid(), kind, emoji: pick?.emoji ?? null, text: finalText },
      { closes: true, topics: ['nudges'], label: kind === 'nudge' ? 'Anstupsen' : 'Anfrage', ok: kind === 'nudge' ? `${partner?.name ?? 'Partner'} angestupst` : 'Anfrage gesendet' },
    );
    setBusy(false);
    if (r.ok) onClose();
  };
  if (!partner) {
    return (
      <Sheet open onClose={onClose} title="Anstupsen">
        <div className="muted">Erst jemanden einladen (Einstellungen → Personen).</div>
      </Sheet>
    );
  }
  return (
    <Sheet
      open
      onClose={onClose}
      title={
        <span className="row" style={{ gap: 8 }}>
          <Avatar person={person(partner.id)} size="small" /> {partner.name}
        </span>
      }
      footer={
        <Button variant="primary" block icon={kind === 'nudge' ? 'pointer' : 'send'} loading={busy} disabled={kind === 'request' && !finalText} onClick={() => void send()}>
          {kind === 'nudge' ? 'Anstupsen' : 'Anfrage senden'}
        </Button>
      }
    >
      <Segmented
        full
        label="Art"
        value={kind}
        onChange={(k) => (setKind(k), setPick(null))}
        options={[
          { value: 'nudge', label: 'Anstupsen', icon: 'pointer' },
          { value: 'request', label: 'Anfrage', icon: 'help' },
        ]}
      />
      <div className="nudge-picks" role="group" aria-label={kind === 'nudge' ? 'Grund' : 'Anfrage'}>
        {list.map((p) => (
          <button key={p.text} type="button" className="chip" aria-pressed={pick?.text === p.text} onClick={() => (setPick(pick?.text === p.text ? null : p), setText(''))}>
            <span aria-hidden="true">{p.emoji}</span> {p.text}
          </button>
        ))}
      </div>
      <input
        className="input"
        value={text}
        maxLength={200}
        onChange={(e) => setText(e.target.value)}
        aria-label={kind === 'nudge' ? 'Grund' : 'Eigene Anfrage'}
        placeholder={kind === 'nudge' ? 'Oder eigener Grund (freiwillig)' : 'Oder eigene Frage, z. B. Pizza bestellen?'}
        onKeyDown={(e) => e.key === 'Enter' && finalText && void send()}
      />
    </Sheet>
  );
}

function IncomingPopup({ n }: { n: Nudge }) {
  const { person } = useSession();
  const from = person(n.from);
  const [busy, setBusy] = useState<NudgeAnswer | null>(null);
  const answer = async (a: NudgeAnswer) => {
    setBusy(a);
    await act('POST', `/api/nudges/${n.id}/answer`, { answer: a }, { topics: ['nudges'], label: 'Antworten' });
    setBusy(null);
  };
  return (
    <div className="nudge-pop" role="alertdialog" aria-label={n.kind === 'nudge' ? 'Angestupst' : 'Anfrage'}>
      <div className="nudge-card">
        <div className="nudge-emoji" aria-hidden="true">
          {n.emoji ?? (n.kind === 'nudge' ? '👉' : '🙋')}
        </div>
        <div className="nudge-who">
          <Avatar person={from} size="small" /> {from?.name ?? 'Jemand'} {n.kind === 'nudge' ? 'stupst dich an' : 'fragt'}
        </div>
        <div className="nudge-text">{n.text}</div>
        {n.kind === 'nudge' ? (
          <Button variant="primary" block onClick={() => void answer('seen')} loading={busy === 'seen'}>
            Okay 👍
          </Button>
        ) : (
          <div className="nudge-answers">
            {ANSWERS.map((a) => (
              <Button key={a.value} variant={a.value === 'yes' ? 'primary' : undefined} onClick={() => void answer(a.value)} loading={busy === a.value} disabled={!!busy}>
                {a.emoji} {a.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function AnswerPopup({ n }: { n: Nudge }) {
  const { person } = useSession();
  const to = person(n.to);
  const ok = () => void act('POST', `/api/nudges/${n.id}/seen`, {}, { topics: ['nudges'], label: 'Gesehen' });
  return (
    <div className="nudge-pop" role="alertdialog" aria-label="Antwort">
      <div className="nudge-card">
        <div className="nudge-emoji" aria-hidden="true">
          {n.answer === 'yes' ? '🎉' : n.answer === 'no' ? '🙅' : n.answer === 'later' ? '⏳' : '👀'}
        </div>
        <div className="nudge-who">
          <Avatar person={to} size="small" /> {to?.name ?? 'Antwort'}: {n.answer ? ANSWER_TEXT[n.answer] : ''}
        </div>
        <div className="nudge-text small muted">
          {n.emoji} {n.text}
        </div>
        <Button variant="primary" block onClick={ok}>
          Okay
        </Button>
      </div>
    </div>
  );
}
