/** Ein Vorgang: Formular als „Papier“, Status mit Stempel, Kommentare, Erinnerungen, Verlauf. */
import { LinkedItems } from '../../ui/Links';
import { useState, type CSSProperties } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { ActivityEntry, Case } from '@shared/types';
import { act } from '../../lib/actions';
import { fileUrl, uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { dayLabel, when } from '../../lib/format';
import { PageHead, useModules } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Avatar, Button, ErrorBox, Field, Menu, PersonPicker, Sheet, Skeleton, ToggleRow, confirmDialog, NumInput } from '../../ui/kit';
import { ShareSheet } from '../chat/share';
import { PhotoField } from '../../ui/PhotoField';
import { History } from '../../ui/History';
import { CaseFields } from './Office';

export default function CaseDetail() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const q = useApi<{ case: Case; history: ActivityEntry[] }>(['cases', id], `/api/cases/${id}`);
  const { person, isWall } = useSession();
  const hidden = useHidden();
  const chat = useModules().includes('chat') && !hidden('chat.refs');
  const [statusTo, setStatusTo] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [remind, setRemind] = useState(false);
  const [share, setShare] = useState(false);

  if (q.isLoading) return <Skeleton rows={6} />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? new Error('Nicht gefunden')} retry={() => void q.refetch()} />;
  const c = q.data.case;
  const st = c.def.statuses.find((s) => s.key === c.status);
  const from = person(c.fromUser);

  const remove = async () => {
    if (!(await confirmDialog({ title: 'Vorgang löschen?', ok: 'Löschen', danger: true }))) return;
    const r = await act('DELETE', `/api/cases/${c.id}`, undefined, {
      topics: ['cases'],
      label: 'Vorgang löschen',
      ok: 'Gelöscht',
      undo: () => void act('POST', `/api/cases/${c.id}/restore`, {}, { topics: ['cases'], label: 'Wiederherstellen' }),
    });
    if (r.ok) nav('/buero');
  };

  return (
    <>
      <PageHead
        back="/buero"
        title={`${c.def.name} #${c.number}`}
        actions={
          <Menu
            items={[
              { label: 'Im Chat teilen', icon: 'share-chat', onClick: () => setShare(true), hidden: isWall || !chat },
              { label: 'Bearbeiten', icon: 'pencil', onClick: () => setEdit(true) },
              { label: 'Erinnerungen', icon: 'bell', onClick: () => setRemind(true), hidden: c.statusKind === 'closed' },
              { label: 'Stern vergeben', icon: 'star', onClick: () => void act('POST', `/api/cases/${c.id}/star`, {}, { topics: ['cases', 'stars'], label: 'Stern', ok: 'Stern vergeben' }), hidden: !c.def.starField || !!c.starId },
              { label: 'Löschen', icon: 'trash-2', danger: true, onClick: () => void remove() },
            ]}
          />
        }
      />
      <div className="col" style={{ gap: 16, maxWidth: 760 }}>
        <div className="case-paper" style={{ '--fc': c.def.color } as CSSProperties}>
          <div className="row" style={{ marginBottom: 14 }}>
            <span className="form-ico">
              <Icon name={c.def.icon} size={22} />
            </span>
            <div className="grow">
              <h2>{c.title}</h2>
              <div className="small muted">
                {from?.name ?? '?'} → {c.to === 'both' ? 'beide' : person(c.to)?.name} · {when(c.createdAt)}
              </div>
            </div>
          </div>
          <div className="col" style={{ gap: 14 }}>
            <CaseFields def={c.def} data={c.data} readOnly />
          </div>
          {c.statusKind === 'closed' && st?.stamp && (
            <span className="stamp big slam" style={{ '--sc': st.color, position: 'absolute', right: 22, top: 70 } as CSSProperties}>
              {st.stamp}
            </span>
          )}
        </div>

        <div className="card">
          <div className="row wrap" style={{ marginBottom: 10 }}>
            <span className="small muted strong">Status</span>
            <span className="badge" style={{ background: `color-mix(in srgb, ${st?.color ?? '#888'} 15%, transparent)`, color: st?.color }}>
              {st?.label}
            </span>
            {c.deadline && <span className="badge">Frist {dayLabel(c.deadline)}</span>}
            <span className="spacer" />
            {c.assignee ? (
              <span className="row small">
                <Avatar person={person(c.assignee)} size="small" /> zuständig
              </span>
            ) : null}
          </div>
          <div className="row wrap">
            {c.def.statuses
              .filter((s) => s.key !== c.status)
              .map((s) => (
                <Button key={s.key} size="small" variant={s.kind === 'closed' ? 'soft' : 'default'} onClick={() => setStatusTo(s.key)} style={{ borderLeft: `4px solid ${s.color}` }}>
                  {s.label}
                </Button>
              ))}
          </div>
          {c.reminder.enabled && c.statusKind !== 'closed' && (
            <div className="small muted row" style={{ marginTop: 10 }}>
              <Icon name="bell" size={14} />
              {c.reminder.pausedUntil && Date.parse(c.reminder.pausedUntil) > Date.now()
                ? `pausiert bis ${when(c.reminder.pausedUntil)}`
                : c.reminder.nextAt
                  ? `nächste Erinnerung ${when(c.reminder.nextAt)} (${c.reminder.count}/${c.reminder.maxCount})`
                  : 'Erinnerungen aktiv'}
            </div>
          )}
        </div>

        <Comments c={c} />
        <div className="card">
          <h3 style={{ marginBottom: 10 }}>Verknüpft</h3>
          <LinkedItems type="case" id={c.id} />
        </div>
        <History type="case" id={c.id} entries={q.data.history} />
      </div>
      {statusTo && <StatusSheet c={c} statusKey={statusTo} onClose={() => setStatusTo(null)} />}
      {edit && <EditSheet c={c} onClose={() => setEdit(false)} />}
      {remind && <ReminderSheet c={c} onClose={() => setRemind(false)} />}
      {share && <ShareSheet target={{ type: 'case', id: c.id }} onClose={() => setShare(false)} />}
    </>
  );
}

function StatusSheet({ c, statusKey, onClose }: { c: Case; statusKey: string; onClose: () => void }) {
  const st = c.def.statuses.find((s) => s.key === statusKey)!;
  const [comment, setComment] = useState('');
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Status: ${st.label}`}
      footer={
        <Button
          variant="primary"
          onClick={async () => {
            const r = await act('POST', `/api/cases/${c.id}/status`, { status: statusKey, comment: comment.trim() || undefined }, { closes: true, topics: ['cases'], label: `Status ${st.label}`, queue: true });
            if (r.ok || r.queued) onClose();
          }}
        >
          {st.kind === 'closed' && st.stamp ? `Stempeln: ${st.stamp}` : 'Übernehmen'}
        </Button>
      }
    >
      <Field label="Kommentar (optional)">
        <textarea className="textarea" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="z. B. Begründung oder nächster Schritt" />
      </Field>
    </Sheet>
  );
}

function Comments({ c }: { c: Case }) {
  const { person } = useSession();
  const [text, setText] = useState('');
  const [file, setFile] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!text.trim() && !file) return;
    setBusy(true);
    const r = await act('POST', `/api/cases/${c.id}/comments`, { id: uuid(), text: text.trim(), files: file ? [file] : [] }, { topics: ['cases'], label: 'Kommentar', queue: true });
    setBusy(false);
    if (r.ok || r.queued) {
      setText('');
      setFile(null);
    }
  };
  return (
    <div className="card">
      <h3 style={{ marginBottom: 10 }}>Kommentare</h3>
      <div className="col" style={{ gap: 12 }}>
        {c.comments.map((m) => (
          <div key={m.id} className="row top">
            <Avatar person={person(m.userId)} size="small" />
            <div className="grow">
              <div className="small muted">
                <span className="strong" style={{ color: 'var(--text)' }}>
                  {person(m.userId)?.name ?? 'System'}
                </span>{' '}
                · {when(m.at)}
              </div>
              {m.text && <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>}
              {m.files.map((f) => (
                <a key={f} href={fileUrl(f)} target="_blank" rel="noreferrer">
                  <img src={fileUrl(f)} alt="Anhang" style={{ maxHeight: 160, borderRadius: 10, marginTop: 6 }} />
                </a>
              ))}
            </div>
          </div>
        ))}
        <textarea className="textarea" style={{ minHeight: 70 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="Kommentar schreiben …" />
        <div className="row">
          <PhotoField value={file} onChange={setFile} label="Anhang" />
          <span className="spacer" />
          <Button variant="primary" icon="send" onClick={() => void send()} loading={busy} disabled={!text.trim() && !file}>
            Senden
          </Button>
        </div>
      </div>
    </div>
  );
}

function EditSheet({ c, onClose }: { c: Case; onClose: () => void }) {
  const { members } = useSession();
  const [data, setData] = useState(c.data);
  const [assignee, setAssignee] = useState<string | null>(c.assignee);
  const [deadline, setDeadline] = useState<string | null>(c.deadline);
  return (
    <Sheet
      open
      onClose={onClose}
      title="Bearbeiten"
      footer={
        <Button
          variant="primary"
          onClick={async () => {
            const r = await act('PATCH', `/api/cases/${c.id}`, { data, assignee, deadline, baseVersion: c.version }, { closes: true, topics: ['cases'], label: 'Vorgang ändern', ok: 'Gespeichert' });
            if (r.ok) onClose();
          }}
        >
          Speichern
        </Button>
      }
    >
      <CaseFields def={c.def} data={data} onChange={setData} />
      <Field label="Zuständig">
        <PersonPicker members={members} value={assignee} allowBoth={false} onChange={(v) => setAssignee(v as string | null)} />
      </Field>
      <Field label="Frist">
        <input className="input" type="date" value={deadline ?? ''} onChange={(e) => setDeadline(e.target.value || null)} />
      </Field>
    </Sheet>
  );
}

function ReminderSheet({ c, onClose }: { c: Case; onClose: () => void }) {
  const [interval, setIntervalH] = useState(c.reminder.intervalHours);
  const [max, setMax] = useState(c.reminder.maxCount);
  const send = (b: Record<string, unknown>, ok: string) => act('POST', `/api/cases/${c.id}/reminder`, b, { topics: ['cases'], label: 'Erinnerungen', ok }).then((r) => r.ok && onClose());
  const paused = c.reminder.pausedUntil && Date.parse(c.reminder.pausedUntil) > Date.now();
  return (
    <Sheet open onClose={onClose} title="Erinnerungen">
      <ToggleRow label="Erinnerungen" checked={c.reminder.enabled} onChange={(enabled) => void send({ enabled }, enabled ? 'Erinnerungen an' : 'Erinnerungen aus')} />
      {c.reminder.enabled && (
        <>
          <div className="grid-2">
            <Field label="Alle … Stunden">
              <NumInput min={1} max={1440} value={interval} onChange={(v) => v !== null && setIntervalH(v)} />
            </Field>
            <Field label="Höchstens … mal">
              <NumInput min={1} max={50} value={max} onChange={(v) => v !== null && setMax(v)} />
            </Field>
          </div>
          <Button onClick={() => void send({ intervalHours: interval, maxCount: max }, 'Gespeichert')}>Übernehmen</Button>
          <div className="row wrap">
            <Button size="small" icon="clock" onClick={() => void send({ snoozeHours: 24 }, 'Um 1 Tag verschoben')}>
              1 Tag später
            </Button>
            <Button size="small" icon="clock" onClick={() => void send({ snoozeHours: 72 }, 'Um 3 Tage verschoben')}>
              3 Tage später
            </Button>
            {paused ? (
              <Button size="small" icon="play" onClick={() => void send({ pausedUntil: null }, 'Fortgesetzt')}>
                Fortsetzen
              </Button>
            ) : (
              <Button size="small" icon="pause" onClick={() => void send({ pausedUntil: new Date(Date.now() + 7 * 86400000).toISOString() }, 'Für 1 Woche pausiert')}>
                1 Woche pausieren
              </Button>
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}
