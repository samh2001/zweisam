/**
 * Einträge der App im Chat teilen (Aufgabe, Termin, Rezept, Einkauf/Einkaufszettel, Notiz, Countdown, Dokument, Antrag,
 * Buchung, Sparziel, Müll, Regel, Ziel): Verweis-Karte, Knopf „Im Chat teilen“ (rund, im Kopf neben „Schließen“)
 * und Blatt mit Vorschau + Nachricht dazu. Gesendet wird erst auf „Senden“.
 */
import { useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ChatRef, ChatRefType } from '@shared/types';
import { act } from '../../lib/actions';
import { fileUrl } from '../../lib/api';
import { shareToChat } from '../../lib/chatShare';
import { burst } from '../../lib/fx';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { completeById } from '../tasks/Complete';
import { useModules } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Button, ErrorBox, Field, IconButton, Sheet, Skeleton } from '../../ui/kit';

export const REF_META: Record<ChatRefType, { icon: string; label: string; share: string; done: string }> = {
  task: { icon: 'list-checks', label: 'Aufgabe', share: 'Aufgabe teilen', done: 'erledigt' },
  event: { icon: 'calendar', label: 'Termin', share: 'Termin teilen', done: 'vorbei' },
  dish: { icon: 'chef-hat', label: 'Rezept', share: 'Rezept teilen', done: 'abgeschlossen' },
  shopping: { icon: 'shopping-cart', label: 'Einkauf', share: 'Vom Einkaufszettel', done: 'gekauft' },
  list: { icon: 'list', label: 'Einkaufszettel', share: 'Einkaufszettel teilen', done: 'alles erledigt' },
  pin: { icon: 'sticky-note', label: 'Notiz', share: 'Notiz teilen', done: 'abgeschlossen' },
  countdown: { icon: 'hourglass', label: 'Countdown', share: 'Countdown teilen', done: 'vorbei' },
  doc: { icon: 'file-text', label: 'Dokument', share: 'Dokument teilen', done: 'abgeschlossen' },
  case: { icon: 'stamp', label: 'Antrag', share: 'Antrag teilen', done: 'abgeschlossen' },
  tx: { icon: 'wallet', label: 'Buchung', share: 'Buchung teilen', done: 'storniert' },
  goal: { icon: 'piggy-bank', label: 'Sparziel', share: 'Sparziel teilen', done: 'erreicht' },
  waste: { icon: 'trash-2', label: 'Müll', share: 'Müllabholung teilen', done: 'rausgestellt' },
  rule: { icon: 'scale', label: 'Regel', share: 'Regel teilen', done: 'pausiert' },
  aim: { icon: 'target', label: 'Ziel', share: 'Ziel teilen', done: 'erreicht' },
};

/** Einziger Einkaufszettel des Haushalts (Verweis-ID, wie im Server) */
export const LIST_ID = 'einkauf';

export interface RefTarget {
  type: ChatRefType;
  id: string;
}

/** Aufgelöster Eintrag vor dem Senden (gleiche Prüfungen wie beim Senden: privat/gelöscht → Fehler) */
export function useRefPreview(t: RefTarget | null) {
  return useApi<ChatRef>(['chat', 'ref', t?.type, t?.id], t ? `/api/chat/ref?type=${t.type}&id=${encodeURIComponent(t.id)}` : null, { retry: false, staleTime: 30_000 });
}

// ---------------------------------------------------------------- Verweis-Karte

/** Karte im Chat. `preview` = nur ansehen (beim Teilen): kein Öffnen, kein Abhaken. */
export function RefCard({ r, preview }: { r: ChatRef; preview?: boolean }) {
  const nav = useNavigate();
  const meta = REF_META[r.type];
  const [busy, setBusy] = useState(false);
  const live = r.state === 'open' || r.state === 'done';
  const toggle = async () => {
    setBusy(true);
    if (r.type === 'task') {
      // Erledigen: Bestätigungsblatt wie in der Aufgabenliste
      if (r.state === 'open') await completeById(r.id);
      else await act('POST', `/api/tasks/${r.id}/reopen`, {}, { topics: ['tasks', 'chat', 'activity'], label: `„${r.title}“ wieder öffnen` });
    } else if (r.type === 'shopping') {
      await act('POST', `/api/shopping/${r.id}/check`, { done: r.state === 'open' }, { topics: ['shopping', 'chat'], label: `„${r.title}“ abhaken` });
    } else if (r.type === 'waste') {
      const [typeId, date] = r.id.split(':');
      const done = r.state === 'open';
      if (done) burst('sparkle');
      await act('POST', '/api/waste/done', { typeId, date, done }, { topics: ['waste', 'tasks', 'chat'], label: `„${r.title}“ rausgestellt`, ok: done ? 'Rausgestellt' : undefined });
    }
    setBusy(false);
  };
  const canToggle = !preview && live && (r.type === 'task' || r.type === 'shopping' || r.type === 'waste');
  const link = preview ? null : r.link;
  const inner = (
    <>
      {r.image && live ? (
        <img className="ref-img" src={fileUrl(r.image)} alt="" loading="lazy" />
      ) : (
        <span className="ref-ic">
          <Icon name={r.state === 'gone' ? 'ban' : r.state === 'hidden' ? 'lock' : meta.icon} size={20} />
        </span>
      )}
      <span className="ref-body">
        <span className="ref-kind">
          {meta.label}
          {r.state === 'done' && ` · ${meta.done}`}
          {r.state === 'gone' && ' · gelöscht'}
        </span>
        <span className="ref-title">{r.title}</span>
        {r.sub && <span className="ref-sub">{r.sub}</span>}
      </span>
      {link && <Icon name="chevron-right" size={18} className="ref-go" />}
    </>
  );
  return (
    <div className={`ref-card state-${r.state}${preview ? ' preview' : ''}`} style={r.color ? ({ '--rc': r.color } as CSSProperties) : undefined}>
      {preview ? (
        <div className="ref-main">{inner}</div>
      ) : (
        <button type="button" className="ref-main" disabled={!link} onClick={() => link && nav(link)} aria-label={`${meta.label} öffnen: ${r.title}`}>
          {inner}
        </button>
      )}
      {canToggle && (
        <button type="button" className={`ref-act${r.state === 'done' ? ' on' : ''}`} disabled={busy} onClick={() => void toggle()}>
          <Icon name={r.state === 'done' ? 'undo' : 'check'} size={16} />
          {r.state === 'done' ? (r.type === 'waste' ? 'Doch nicht' : 'Wieder öffnen') : r.type === 'task' ? 'Erledigt' : r.type === 'waste' ? 'Rausgestellt' : 'Abhaken'}
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Teilen

/** Runder Knopf für Blattköpfe – nur in der persönlichen App mit Chat */
export function ShareButton({ type, id, onShared }: RefTarget & { onShared?: () => void }) {
  const { isWall } = useSession();
  const hidden = useHidden();
  const chat = useModules().includes('chat') && !hidden('chat.refs');
  const [open, setOpen] = useState(false);
  if (isWall || !chat) return null;
  return (
    <>
      <IconButton icon="share-chat" label="Im Chat teilen" className="head-btn" onClick={() => setOpen(true)} />
      {open && <ShareSheet target={{ type, id }} onClose={() => setOpen(false)} onShared={onShared} />}
    </>
  );
}

/** Vorschau + Nachricht dazu → „An … senden“ */
export function ShareSheet({ target, onClose, onShared }: { target: RefTarget; onClose: () => void; onShared?: () => void }) {
  const { me, members } = useSession();
  const partner = members.find((m) => m.id !== me.user?.id) ?? null;
  const q = useRefPreview(target);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!q.data || busy) return;
    setBusy(true);
    const ok = await shareToChat(target, { text: text.trim() || null });
    setBusy(false);
    if (ok) {
      onClose();
      onShared?.();
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Im Chat teilen"
      footer={
        <Button variant="primary" block icon="send" loading={busy} disabled={!q.data} onClick={() => void send()}>
          {partner ? `An ${partner.name} senden` : 'Senden'}
        </Button>
      }
    >
      {q.isLoading && <Skeleton rows={1} />}
      {q.error && <ErrorBox error={q.error} />}
      {q.data && (
        <div className="share-preview">
          <RefCard r={q.data} preview />
        </div>
      )}
      <Field label="Nachricht dazu">
        <textarea
          className="input share-text"
          rows={3}
          value={text}
          maxLength={4000}
          placeholder="Optional"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
      </Field>
    </Sheet>
  );
}

/** Angehängter Verweis über dem Eingabefeld im Chat (Nachricht dazu tippen, dann senden) */
export function RefAttachment({ target, onRemove }: { target: RefTarget; onRemove: () => void }) {
  const q = useRefPreview(target);
  const meta = REF_META[target.type];
  const r = q.data;
  return (
    <div className="compose-ctx compose-ref" style={r?.color ? ({ '--rc': r.color } as CSSProperties) : undefined} aria-label={`${meta.label} anhängen`}>
      <span className="ref-ic small">
        <Icon name={q.error ? 'alert' : meta.icon} size={17} />
      </span>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="ref-kind">{meta.label}</div>
        <div className="strong ellipsis">{r?.title ?? (q.error ? q.error.message : '…')}</div>
      </div>
      <IconButton icon="x" size="small" label="Anhang entfernen" onClick={onRemove} />
    </div>
  );
}
