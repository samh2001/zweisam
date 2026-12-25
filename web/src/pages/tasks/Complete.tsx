/**
 * Abhaken: immer erst ein kurzes Blatt zum Bestätigen – mit Foto, Dokument und/oder Notiz (freiwillig oder verlangt),
 * bei gemeinsamen Aufgaben „Nur ich“ oder „Wir beide“. Danach eine kleine Feier.
 * Ein Blatt für alle Stellen (Aufgabenliste, Übersicht, Chat), geöffnet über openComplete().
 */
import { useState, useSyncExternalStore } from 'react';
import type { Task } from '@shared/types';
import { act } from '../../lib/actions';
import { ApiError, api, errorText, fileUrl, uploadFile } from '../../lib/api';
import { patchInList, qc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { sounds, buzz, celebrate, fireworks } from '../../lib/fx';
import { toast, toastError } from '../../lib/toast';
import { Avatar, Button, Field, IconButton, Segmented, Sheet } from '../../ui/kit';
import { Icon } from '../../ui/icons';
import { PhotoField } from '../../ui/PhotoField';
import { DOC_ACCEPT } from '../../lib/accept';

const KEY = ['tasks'];

export interface Proof {
  note: string | null;
  photo: string | null;
  file?: string | null;
  /** gemeinsame Aufgabe: nur der eigene Teil oder für beide */
  scope?: 'me' | 'both';
}

/** Teil-Erledigung einer gemeinsamen Aufgabe? (die andere Person hat ihren Teil noch nicht abgehakt) */
function isPartial(t: Task, who: string | null, proof: Proof) {
  return t.assignee === 'both' && proof.scope === 'me' && !!who && !(t.doneParts ?? []).some((p) => p.by !== who);
}

// ---------------------------------------------------------------- Erledigen / Wieder öffnen

/** Abhaken: ohne Nachweis-Angaben öffnet sich das Bestätigungsblatt; mit (aus dem Blatt) wird erledigt und gefeiert */
export async function completeTask(t: Task, who: string | null, proof?: Proof, partner?: string | null) {
  if (!proof) {
    openComplete(t);
    return;
  }
  const partial = isPartial(t, who, proof);
  const together = t.assignee === 'both' && !partial;
  sounds.done();
  buzz(partial ? 15 : 30);
  if (partial) {
    patchInList<Task>(KEY, t.id, { doneParts: [...(t.doneParts ?? []).filter((p) => p.by !== who), { by: who!, at: new Date().toISOString() }] });
    celebrate({ title: t.title, partial: true, sub: partner ? `Wartet noch auf ${partner}` : undefined });
  } else {
    patchInList<Task>(KEY, t.id, {
      status: 'done',
      doneAt: new Date().toISOString(),
      doneBy: who,
      doneNote: proof.note,
      donePhoto: proof.photo,
      doneParts: [],
    });
    const left = (qc.getQueryData<Task[]>(KEY) ?? []).filter((x) => x.status === 'open').length;
    const all = left === 0 && !!qc.getQueryData<Task[]>(KEY)?.length;
    celebrate({ title: t.title, together, sub: all ? 'Alles erledigt 🎉' : undefined });
    if (all) setTimeout(() => fireworks(), 1200);
  }
  const r = await act<{ task: Task; next: Task | null; partial?: boolean }>('POST', `/api/tasks/${t.id}/complete`, proof, {
    topics: ['tasks', 'waste', 'activity', 'chat'],
    label: `„${t.title}“ erledigen`,
    queue: true,
  });
  if (r.ok)
    toast(partial ? `Dein Teil von „${t.title}“ erledigt` : `„${t.title}“ erledigt`, {
      action: { label: 'Rückgängig', run: () => void reopenTask(r.data.task) },
    });
  if (!r.ok && !r.queued) {
    if (partial) patchInList<Task>(KEY, t.id, { doneParts: t.doneParts ?? [] });
    else patchInList<Task>(KEY, t.id, { status: 'open', doneAt: null, doneNote: null, donePhoto: null, doneParts: t.doneParts ?? [] });
    document.querySelector('.celebrate')?.remove();
    // Inzwischen verlangt (an anderem Gerät geändert) → Blatt öffnen
    if (r.error instanceof ApiError && r.error.code === 'proof_required') openComplete({ ...t, needPhoto: true });
  }
}

export async function reopenTask(t: Task) {
  if (t.status === 'open') {
    // eigenen Teil einer gemeinsamen Aufgabe zurücknehmen – der Server weiß, wer
    await act('POST', `/api/tasks/${t.id}/reopen`, {}, { topics: ['tasks', 'activity'], label: `„${t.title}“ zurücknehmen`, queue: true });
    return;
  }
  patchInList<Task>(KEY, t.id, { status: 'open', doneAt: null, doneBy: null, doneNote: null, donePhoto: null, doneFile: null, doneParts: [] });
  await act('POST', `/api/tasks/${t.id}/reopen`, {}, { topics: ['tasks', 'waste', 'activity'], label: `„${t.title}“ wieder öffnen`, queue: true });
}

/** Nur die ID bekannt (z. B. Verweis im Chat): Aufgabe laden und das Bestätigungsblatt öffnen */
export async function completeById(id: string): Promise<void> {
  try {
    const d = await api<{ task: Task }>('GET', `/api/tasks/${id}`);
    if (d.task.status === 'open') openComplete(d.task);
    else toast('Schon erledigt');
  } catch (e) {
    toastError(errorText(e));
  }
}

// ---------------------------------------------------------------- Blatt

interface Req {
  task: Task;
  mode: 'complete' | 'add';
}
let current: Req | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** complete = abhaken (mit Nachweis), add = Nachweis zu einer erledigten Aufgabe nachreichen */
export function openComplete(task: Task, mode: Req['mode'] = 'complete') {
  current = { task, mode };
  emit();
}

export function CompleteHost() {
  const req = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => current,
  );
  if (!req) return null;
  return (
    <CompleteSheet
      key={`${req.task.id}:${req.mode}`}
      req={req}
      onClose={() => {
        current = null;
        emit();
      }}
    />
  );
}

function CompleteSheet({ req, onClose }: { req: Req; onClose: () => void }) {
  const { acting, members, person } = useSession();
  const { task, mode } = req;
  const [note, setNote] = useState(mode === 'add' ? (task.doneNote ?? '') : '');
  const [photo, setPhoto] = useState<string | null>(mode === 'add' ? task.donePhoto : null);
  const [file, setFile] = useState<{ id: string; name: string } | null>(mode === 'add' && task.doneFile ? task.doneFile : null);
  const [busy, setBusy] = useState(false);
  const partner = members.find((m) => m.id !== acting) ?? null;
  const partnerDone = (task.doneParts ?? []).find((p) => p.by !== acting);
  const mine = (task.doneParts ?? []).some((p) => p.by === acting);
  // gemeinsame Aufgabe: wählen, ob nur der eigene Teil oder für beide (nicht nötig, wenn die andere Person schon fertig ist)
  const shared = mode === 'complete' && task.assignee === 'both' && !!acting && members.length === 2 && !partnerDone;
  const [scope, setScope] = useState<'me' | 'both'>(mine ? 'both' : 'me');
  const ok = mode === 'add' ? !!(note.trim() || photo || file) : (!task.needPhoto || !!photo) && (!task.needNote || !!note.trim());
  const proof: Proof = { note: note.trim() || null, photo, file: file?.id ?? null, ...(shared ? { scope } : {}) };

  const submit = async () => {
    if (!ok) return;
    if (mode === 'complete') {
      onClose();
      await completeTask(task, acting, proof, partner?.name ?? null);
      return;
    }
    setBusy(true);
    const r = await act<{ task: Task }>('POST', `/api/tasks/${task.id}/complete`, proof, { closes: true, topics: ['tasks', 'activity'], label: 'Nachweis', queue: true, ok: 'Gespeichert' });
    setBusy(false);
    if (r.ok || r.queued) onClose();
  };

  const label = mode === 'add' ? 'Speichern' : shared ? (scope === 'me' ? 'Meinen Teil abhaken' : 'Für beide abhaken') : 'Abhaken';
  const doneBy = partnerDone ? person(partnerDone.by) : null;

  return (
    <Sheet
      open
      onClose={onClose}
      title={mode === 'add' ? 'Nachweis dazu' : 'Erledigt?'}
      footer={
        <Button variant="primary" block icon="check" loading={busy} disabled={!ok} onClick={() => void submit()}>
          {label}
        </Button>
      }
    >
      <div className="col" style={{ gap: 14 }}>
        <div className="complete-head">
          <span className="complete-check">
            <Icon name="check" size={20} strokeWidth={3} />
          </span>
          <div className="strong grow">{task.title}</div>
        </div>
        {shared && partner && (
          <Field label="Erledigt von">
            <Segmented<'me' | 'both'>
              full
              label="Erledigt von"
              value={scope}
              onChange={setScope}
              options={[
                { value: 'me', label: 'Nur ich', icon: 'user' },
                { value: 'both', label: 'Wir beide', icon: 'users' },
              ]}
            />
          </Field>
        )}
        {mode === 'complete' && doneBy && (
          <div className="part-done small">
            <Avatar person={doneBy} size="small" /> {doneBy.name} ist schon fertig
            <Icon name="check" size={14} strokeWidth={3} />
          </div>
        )}
        <Field label={task.needPhoto && mode === 'complete' ? 'Foto' : 'Foto oder Dokument (freiwillig)'}>
          <div className="attach-row">
            <PhotoField value={photo} onChange={setPhoto} capture privateFile={task.visibility === 'private'} />
            <DocPick value={file} onChange={setFile} privateFile={task.visibility === 'private'} />
          </div>
        </Field>
        <Field label={task.needNote && mode === 'complete' ? 'Notiz' : 'Notiz (freiwillig)'}>
          <textarea className="textarea" rows={2} maxLength={500} value={note} placeholder="z. B. Alles erledigt, Filter gewechselt" onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Sheet>
  );
}

/** Dokument (PDF, Word, Text …) als Nachweis */
function DocPick({ value, onChange, privateFile }: { value: { id: string; name: string } | null; onChange: (v: { id: string; name: string } | null) => void; privateFile: boolean }) {
  const [busy, setBusy] = useState(false);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const r = await uploadFile(f, f.name, { private: privateFile });
      onChange({ id: r.id, name: r.name ?? f.name });
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (value)
    return (
      <div className="row doc-chip">
        <Icon name="file-text" size={18} />
        <a className="grow ellipsis" href={fileUrl(value.id)} target="_blank" rel="noreferrer">
          {value.name}
        </a>
        <IconButton icon="x" label="Entfernen" size="small" onClick={() => onChange(null)} />
      </div>
    );
  return (
    <label className="btn small has-icon doc-pick" aria-disabled={busy}>
      <input type="file" hidden accept={DOC_ACCEPT} onChange={(e) => (void pick(e.target.files?.[0]), (e.target.value = ''))} />
      <Icon name="paperclip" size={16} /> {busy ? 'Lädt …' : 'Dokument'}
    </label>
  );
}
