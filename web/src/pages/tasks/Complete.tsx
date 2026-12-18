/**
 * Abhaken mit Nachweis: Foto und/oder kurze Notiz – von der Aufgabe verlangt oder freiwillig nachgereicht.
 * Ein Blatt für alle Stellen (Aufgabenliste, Übersicht, Chat), geöffnet über openComplete().
 */
import { useState, useSyncExternalStore } from 'react';
import type { Task } from '@shared/types';
import { act } from '../../lib/actions';
import { ApiError, api, errorText } from '../../lib/api';
import { patchInList, qc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { sounds, buzz, burst, fireworks } from '../../lib/fx';
import { toast, toastError } from '../../lib/toast';
import { Button, Field, Sheet } from '../../ui/kit';
import { PhotoField } from '../../ui/PhotoField';

const KEY = ['tasks'];

export interface Proof {
  note: string | null;
  photo: string | null;
}

// ---------------------------------------------------------------- Erledigen / Wieder öffnen

export async function completeTask(t: Task, who: string | null, proof?: Proof) {
  // Nachweis verlangt → erst das Blatt
  if ((t.needPhoto || t.needNote) && !proof) {
    openComplete(t);
    return;
  }
  sounds.done();
  buzz();
  burst('sparkle');
  patchInList<Task>(KEY, t.id, { status: 'done', doneAt: new Date().toISOString(), doneBy: who, doneNote: proof?.note ?? null, donePhoto: proof?.photo ?? null });
  const left = (qc.getQueryData<Task[]>(KEY) ?? []).filter((x) => x.status === 'open').length;
  if (left === 0 && qc.getQueryData<Task[]>(KEY)?.length) setTimeout(() => fireworks(), 250);
  const r = await act<{ task: Task; next: Task | null }>('POST', `/api/tasks/${t.id}/complete`, proof ?? {}, {
    topics: ['tasks', 'waste', 'activity'],
    label: `„${t.title}“ erledigen`,
    queue: true,
  });
  if (r.ok)
    toast(`„${t.title}“ erledigt`, {
      action: { label: 'Rückgängig', run: () => void reopenTask(t) },
      extra: proof ? undefined : { label: 'Foto oder Notiz dazu', icon: 'camera', run: () => openComplete(r.data.task, 'add') },
    });
  if (!r.ok && !r.queued) {
    patchInList<Task>(KEY, t.id, { status: 'open', doneAt: null, doneNote: null, donePhoto: null });
    // Inzwischen verlangt (an anderem Gerät geändert) → Blatt öffnen
    if (r.error instanceof ApiError && r.error.code === 'proof_required') openComplete({ ...t, needPhoto: true });
  }
}

export async function reopenTask(t: Task) {
  patchInList<Task>(KEY, t.id, { status: 'open', doneAt: null, doneBy: null, doneNote: null, donePhoto: null });
  await act('POST', `/api/tasks/${t.id}/reopen`, {}, { topics: ['tasks', 'waste', 'activity'], label: `„${t.title}“ wieder öffnen`, queue: true });
}

/** Nur die ID bekannt (z. B. Verweis im Chat): erledigen, bei verlangtem Nachweis die Aufgabe laden und das Blatt öffnen */
export async function completeById(id: string, title: string): Promise<boolean> {
  burst('sparkle');
  const r = await act('POST', `/api/tasks/${id}/complete`, {}, { topics: ['tasks', 'chat', 'activity'], label: `„${title}“ erledigen`, silent: true });
  if (r.ok) {
    toast('Erledigt');
    return true;
  }
  if (!r.queued && r.error instanceof ApiError && r.error.code === 'proof_required') {
    try {
      const d = await api<{ task: Task }>('GET', `/api/tasks/${id}`);
      openComplete(d.task);
    } catch (e) {
      toastError(errorText(e));
    }
  } else if (!r.queued) toastError(errorText(r.error));
  return false;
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
  const { acting } = useSession();
  const { task, mode } = req;
  const [note, setNote] = useState(mode === 'add' ? (task.doneNote ?? '') : '');
  const [photo, setPhoto] = useState<string | null>(mode === 'add' ? task.donePhoto : null);
  const [busy, setBusy] = useState(false);
  const ok = mode === 'add' ? !!(note.trim() || photo) : (!task.needPhoto || !!photo) && (!task.needNote || !!note.trim());
  const proof: Proof = { note: note.trim() || null, photo };

  const submit = async () => {
    if (!ok) return;
    if (mode === 'complete') {
      onClose();
      await completeTask(task, acting, proof);
      return;
    }
    setBusy(true);
    const r = await act<{ task: Task }>('POST', `/api/tasks/${task.id}/complete`, proof, { topics: ['tasks', 'activity'], label: 'Nachweis', queue: true, ok: 'Gespeichert' });
    setBusy(false);
    if (r.ok || r.queued) onClose();
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={mode === 'add' ? 'Foto oder Notiz dazu' : 'Erledigt?'}
      footer={
        <Button variant="primary" block icon="check" loading={busy} disabled={!ok} onClick={() => void submit()}>
          {mode === 'add' ? 'Speichern' : 'Erledigt'}
        </Button>
      }
    >
      <div className="col" style={{ gap: 14 }}>
        <div className="strong">{task.title}</div>
        <Field label={task.needPhoto && mode === 'complete' ? 'Foto' : 'Foto (freiwillig)'}>
          <PhotoField value={photo} onChange={setPhoto} capture privateFile={task.visibility === 'private'} />
        </Field>
        <Field label={task.needNote && mode === 'complete' ? 'Notiz' : 'Notiz (freiwillig)'}>
          <textarea className="textarea" rows={3} maxLength={500} value={note} placeholder="z. B. Alles erledigt, Filter gewechselt" onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Sheet>
  );
}
