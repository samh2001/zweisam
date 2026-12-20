/** Aufgaben: gruppiert nach Fälligkeit, Schnelleingabe, Bearbeiten mit Wiederholung, Teilaufgaben, Zuständigkeit. */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useNewParam } from '../../lib/deeplink';
import type { Task } from '@shared/types';
import type { Rule } from '@shared/recurrence';
import { addDays, diffDays, isoWeekday, startOfWeek } from '@shared/dates';
import { describeRule } from '@shared/recurrence';
import { act } from '../../lib/actions';
import { fileUrl, uuid } from '../../lib/api';
import { addToList, invalidateTopics, removeFromList, useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { keepInView } from '../../lib/keyboard';
import { dayLabel, today, when } from '../../lib/format';
import { useOutbox, PageHead } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Wizard } from '../../ui/Wizard';
import { Fab } from '../../ui/Fab';
import { Avatar, Button, Chips, confirmDialog, Empty, Field, IconButton, PersonPicker, Segmented, Sheet, Skeleton, ToggleRow } from '../../ui/kit';
import { ShareButton } from '../chat/share';
import { RuleEditor } from '../../ui/RuleEditor';
import { PhotoField } from '../../ui/PhotoField';
import { History } from '../../ui/History';
import { completeTask, openComplete, reopenTask } from './Complete';
import { LinkedItems, saveLinks, type PendingLink } from '../../ui/Links';

const RefPicker = lazy(() => import('../chat/parts').then((m) => ({ default: m.RefPicker })));

const KEY = ['tasks'];
type Filter = 'all' | 'mine' | 'partner' | 'both';

export default function Tasks() {
  const { acting, members, isWall } = useSession();
  const q = useApi<Task[]>(KEY, '/api/tasks');
  const hidden = useHidden();
  const noFilter = hidden('tasks.filter');
  const [filterRaw, setFilter] = useState<Filter>('all');
  const [catRaw, setCat] = useState<string | null>(null);
  const filter: Filter = noFilter ? 'all' : filterRaw;
  const cat = noFilter ? null : catRaw;
  const [edit, setEdit] = useState<Task | 'new' | null>(null);
  const [quick, setQuick] = useState('');
  const queue = useOutbox();
  const t0 = today();
  const partner = members.find((m) => m.id !== acting);

  useNewParam(() => setEdit('new'));
  // Verknüpfung aus Push/Chat: /aufgaben?t=<id> öffnet die Aufgabe
  const [params, setParams] = useSearchParams();
  const openId = params.get('t');
  useEffect(() => {
    // erst mit frischen Daten öffnen – sonst zeigt der Bogen einen veralteten Stand
    if (!openId || !q.data || q.isFetching) return;
    const t = q.data.find((x) => x.id === openId);
    if (t) setEdit(t);
    setParams((p) => {
      p.delete('t');
      return p;
    }, { replace: true });
  }, [openId, q.data, q.isFetching, setParams]);

  const list = useMemo(() => {
    let l = q.data ?? [];
    if (filter === 'mine' && acting) l = l.filter((t) => t.assignee === acting || t.assignee === 'both');
    if (filter === 'partner' && partner) l = l.filter((t) => t.assignee === partner.id || t.assignee === 'both');
    if (filter === 'both') l = l.filter((t) => t.assignee === 'both' || t.assignee === null);
    if (cat) l = l.filter((t) => t.category === cat);
    return l;
  }, [q.data, filter, cat, acting, partner]);

  const groups = useMemo(() => {
    const open = list.filter((t) => t.status === 'open');
    const weekEnd = addDays(startOfWeek(t0), 6);
    const g: Array<{ key: string; title: string; items: Task[]; tone?: string }> = [
      { key: 'overdue', title: 'Überfällig', items: open.filter((t) => t.dueDate && t.dueDate < t0), tone: 'var(--danger)' },
      { key: 'today', title: 'Heute', items: open.filter((t) => t.dueDate === t0) },
      { key: 'tomorrow', title: 'Morgen', items: open.filter((t) => t.dueDate === addDays(t0, 1)) },
      { key: 'week', title: 'Diese Woche', items: open.filter((t) => t.dueDate && t.dueDate > addDays(t0, 1) && t.dueDate <= weekEnd) },
      { key: 'later', title: 'Später', items: open.filter((t) => t.dueDate && t.dueDate > weekEnd && t.dueDate > addDays(t0, 1)) },
      { key: 'none', title: 'Ohne Datum', items: open.filter((t) => !t.dueDate) },
    ];
    return g.filter((x) => x.items.length);
  }, [list, t0]);
  const done = list.filter((t) => t.status === 'done').sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  const openCount = (q.data ?? []).filter((t) => t.status === 'open').length;
  const cats = [...new Set((q.data ?? []).map((t) => t.category).filter(Boolean) as string[])];

  const addQuick = async () => {
    const title = quick.trim();
    if (!title) return;
    setQuick('');
    const id = uuid();
    const now = new Date().toISOString();
    addToList<Task>(KEY, {
      id,
      title,
      description: '',
      category: cat,
      priority: 0,
      dueDate: null,
      dueTime: null,
      assignee: null,
      visibility: 'shared',
      ownerId: acting,
      photo: null,
      series: null,
      status: 'open',
      doneAt: null,
      doneBy: null,
      subtasks: [],
      remind: true,
      source: null,
      createdBy: acting,
      createdAt: now,
      updatedAt: now,
      version: 0,
      declined: null,
      needPhoto: false,
      needNote: false,
      doneNote: null,
      donePhoto: null,
    });
    await act('POST', '/api/tasks', { id, title, category: cat }, { topics: ['tasks'], label: `Aufgabe „${title}“`, queue: true });
  };

  return (
    <>
      <PageHead title="Aufgaben" sub={openCount ? `${openCount} offen` : undefined} />
      <div className="col" style={{ gap: 12 }}>
        <form
          className="quick-add"
          onSubmit={(e) => {
            e.preventDefault();
            void addQuick();
          }}
        >
          <Icon name="plus" className="muted" />
          <input value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="Neue Aufgabe …" aria-label="Neue Aufgabe" enterKeyHint="done" />
          {quick.trim() && <IconButton type="submit" icon="arrow-up" label="Hinzufügen" variant="accent" size="small" className="qa-go" />}
        </form>
        {!noFilter && (
        <div className="filter-bar">
          <Segmented<Filter>
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: 'Alle' },
              ...(acting ? [{ value: 'mine' as Filter, label: isWall ? (members.find((m) => m.id === acting)?.name ?? 'Ich') : 'Meine' }] : []),
              ...(partner ? [{ value: 'partner' as Filter, label: partner.name }] : []),
              { value: 'both', label: 'Gemeinsam' },
            ]}
          />
          {cats.length > 1 && (
            <label className={`chip chip-select${cat ? ' on' : ''}`}>
              <Icon name="filter" size={14} />
              <span>{cat ?? 'Kategorie'}</span>
              <select value={cat ?? ''} onChange={(e) => setCat(e.target.value || null)} aria-label="Kategorie">
                <option value="">Alle Kategorien</option>
                {cats.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          )}
        </div>
        )}
        {q.isLoading && <Skeleton rows={5} />}
        {q.data && !groups.length && !done.length && (
          <Empty icon="check-circle" title="Nichts zu tun">
            Neue Aufgaben oben eintippen.
          </Empty>
        )}
        {q.data && !groups.length && done.length > 0 && (
          <div className="card tinted row">
            <Icon name="party-popper" />
            <span className="strong">Alles erledigt!</span>
          </div>
        )}
        {groups.map((g) => (
          <section key={g.key}>
            <h2 className="section-title" style={g.tone ? { color: g.tone } : undefined}>
              {g.title} · {g.items.length}
            </h2>
            <div className="card" style={{ padding: '4px 12px' }}>
              <div className="list">
                {g.items.map((t) => (
                  <TaskRow key={t.id} t={t} pending={queue.some((e) => e.url.includes(t.id) || JSON.stringify(e.body ?? '').includes(t.id))} onOpen={() => setEdit(t)} />
                ))}
              </div>
            </div>
          </section>
        ))}
        {done.length > 0 && (
          <details className="more">
            <summary>
              <Icon name="chevron-right" size={16} /> Erledigt ({done.length})
            </summary>
            <div className="card" style={{ padding: '4px 12px' }}>
              <div className="list">
                {done.slice(0, 60).map((t) => (
                  <TaskRow key={t.id} t={t} pending={false} onOpen={() => setEdit(t)} />
                ))}
              </div>
            </div>
          </details>
        )}
      </div>
      {edit && <TaskSheet task={edit === 'new' ? null : edit} defaultCategory={cat} onClose={() => setEdit(null)} />}
      <Fab label="Neue Aufgabe" onClick={() => setEdit('new')} />
    </>
  );
}

export { completeTask, reopenTask } from './Complete';

export function TaskRow({ t, pending, onOpen, compact }: { t: Task; pending: boolean; onOpen: () => void; compact?: boolean }) {
  const { person, acting, members } = useSession();
  const t0 = today();
  const a = t.assignee === 'both' && members.length === 2 ? 'both' : t.assignee ? person(t.assignee) : null;
  const doneSub = t.subtasks.filter((s) => s.done).length;
  const overdue = t.status === 'open' && t.dueDate && t.dueDate < t0;
  return (
    <div className="list-item click" onClick={onOpen} style={compact ? { minHeight: 44, padding: '6px 2px' } : undefined}>
      <button
        type="button"
        className={`check round${t.status === 'open' && t.doneParts?.length ? ' half' : ''}`}
        role="checkbox"
        aria-checked={t.status === 'done'}
        aria-label={t.status === 'done' ? 'Wieder öffnen' : 'Erledigen'}
        onClick={(e) => {
          e.stopPropagation();
          void (t.status === 'done' ? reopenTask(t) : completeTask(t, acting));
        }}
      >
        <Icon name="check" size={16} strokeWidth={3} />
      </button>
      <div className="grow">
        <div className={`strong ellipsis${t.status === 'done' ? ' done-text' : ''}`}>
          {t.priority >= 2 && <Icon name="flag" size={14} style={{ color: t.priority === 3 ? 'var(--danger)' : 'var(--warn)', marginRight: 4, verticalAlign: -2 }} />}
          {t.title}
        </div>
        {!compact && (
          <div className="row small muted" style={{ gap: 8, flexWrap: 'wrap' }}>
            {t.dueDate && (
              <span style={overdue ? { color: 'var(--danger)', fontWeight: 650 } : undefined}>
                {dayLabel(t.dueDate)}
                {t.dueTime ? ` ${t.dueTime}` : ''}
                {overdue ? ` (${-diffDays(t0, t.dueDate) === 1 ? 'gestern' : `seit ${diffDays(t.dueDate, t0)} Tagen`})` : ''}
              </span>
            )}
            {t.series && (
              <span title={describeRule(t.series.rule)}>
                <Icon name="repeat" size={13} style={{ verticalAlign: -2 }} />
              </span>
            )}
            {t.subtasks.length > 0 && (
              <span>
                <Icon name="list-checks" size={13} style={{ verticalAlign: -2 }} /> {doneSub}/{t.subtasks.length}
              </span>
            )}
            {t.declined && t.status === 'open' && (
              <span className="badge danger" title={t.declined.reason ?? undefined}>
                <Icon name="thumbs-down" size={11} /> abgelehnt von {person(t.declined.by)?.name}
              </span>
            )}
            {t.status === 'open' && t.after && !t.after.done && (
              <span className="wait-mark">
                <Icon name="hourglass" size={12} /> nach „{t.after.title}“
              </span>
            )}
            {t.status === 'open' && !!t.postponed && (
              <span title={`${t.postponed}× aufgeschoben`}>
                <Icon name="alarm" size={13} style={{ verticalAlign: -2 }} /> {t.postponed}×
              </span>
            )}
            {t.category && <span>{t.category}</span>}
            {t.visibility === 'private' && <Icon name="lock" size={13} />}
            {t.photo && <Icon name="image" size={13} />}
            {t.status === 'open' && (t.needPhoto || t.needNote) && (
              <span title={`Beim Abhaken: ${[t.needPhoto && 'Foto', t.needNote && 'Notiz'].filter(Boolean).join(' + ')}`}>
                <Icon name={t.needPhoto ? 'camera' : 'pen'} size={13} style={{ verticalAlign: -2 }} />
              </span>
            )}
            {t.status === 'open' &&
              t.doneParts?.map((p) => (
                <span key={p.by} className="part-mark">
                  <Icon name="check" size={12} strokeWidth={3} /> {person(p.by)?.name}
                </span>
              ))}
            {t.status === 'done' && t.doneBy && <span>erledigt von {person(t.doneBy)?.name}</span>}
            {t.status === 'done' && (t.donePhoto || t.doneNote || t.doneFile) && <Icon name={t.donePhoto ? 'camera' : t.doneFile ? 'paperclip' : 'pen'} size={13} />}
          </div>
        )}
        {pending && (
          <span className="pending-mark">
            <Icon name="cloud-off" size={12} /> wartet auf Verbindung
          </span>
        )}
      </div>
      {a === 'both' ? <Avatar both={[members[0], members[1]]} size="small" /> : a ? <Avatar person={a} size="small" /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Bearbeiten

interface Draft {
  title: string;
  description: string;
  category: string | null;
  priority: number;
  dueDate: string | null;
  dueTime: string | null;
  assignee: string | 'both' | null;
  visibility: 'shared' | 'private';
  photo: string | null;
  remind: boolean;
  subtasks: Array<{ id?: string; title: string; done: boolean }>;
  rule: Rule | null;
  basis: 'schedule' | 'completion';
  rotate: boolean;
  needPhoto: boolean;
  needNote: boolean;
  /** erst nach dieser Aufgabe */
  after: { id: string; title: string } | null;
}

export function TaskSheet({
  task,
  onClose,
  defaultCategory,
  preset,
  onCreated,
}: {
  task: Task | null;
  onClose: () => void;
  defaultCategory?: string | null;
  preset?: Partial<Draft>;
  /** nach dem Anlegen (z. B. im Chat teilen) */
  onCreated?: (id: string) => void;
}) {
  const { me, members, acting, isWall, person } = useSession();
  const [declining, setDeclining] = useState(false);
  const [d, setD] = useState<Draft>(() =>
    task
      ? {
          title: task.title,
          description: task.description,
          category: task.category,
          priority: task.priority,
          dueDate: task.dueDate,
          dueTime: task.dueTime,
          assignee: task.assignee,
          visibility: task.visibility,
          photo: task.photo,
          remind: task.remind,
          subtasks: task.subtasks.map((s) => ({ ...s })),
          rule: task.series?.rule ?? null,
          basis: task.series?.basis ?? 'schedule',
          rotate: !!task.series?.rotation?.length,
          needPhoto: task.needPhoto,
          needNote: task.needNote,
          after: task.after ? { id: task.after.id, title: task.after.title } : null,
        }
      : {
          title: '',
          description: '',
          category: defaultCategory ?? null,
          priority: 0,
          dueDate: null,
          dueTime: null,
          assignee: null,
          visibility: 'shared',
          photo: null,
          remind: true,
          subtasks: [],
          rule: null,
          basis: 'schedule',
          rotate: false,
          needPhoto: false,
          needNote: false,
          after: null,
          ...preset,
        },
  );
  const [busy, setBusy] = useState(false);
  const [newSub, setNewSub] = useState('');
  const [links, setLinks] = useState<PendingLink[]>([]);
  const [pickAfter, setPickAfter] = useState(false);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const cats = me.household.tasks.categories;

  const save = async () => {
    if (!d.title.trim()) return;
    setBusy(true);
    const start = d.dueDate ?? today();
    const newId = uuid();
    const body = {
      title: d.title.trim(),
      description: d.description,
      category: d.category,
      priority: d.priority,
      dueDate: d.rule ? start : d.dueDate,
      dueTime: d.dueTime,
      assignee: d.assignee,
      visibility: d.visibility,
      photo: d.photo,
      remind: d.remind,
      subtasks: d.subtasks.filter((s) => s.title.trim()),
      repeat: d.rule ? { rule: { ...d.rule, start }, basis: d.basis, rotation: d.rotate ? members.map((m) => m.id) : null } : null,
      needPhoto: d.needPhoto,
      needNote: d.needNote,
      afterTask: d.after?.id ?? null,
    };
    const r = task
      ? await act('PATCH', `/api/tasks/${task.id}`, { ...body, baseVersion: task.version }, { topics: ['tasks'], label: `„${body.title}“ ändern`, ok: 'Gespeichert' })
      : await act('POST', '/api/tasks', { ...body, id: newId }, { topics: ['tasks'], label: `Aufgabe „${body.title}“`, queue: !onCreated, ok: onCreated ? undefined : 'Aufgabe angelegt' });
    setBusy(false);
    if (r.ok && !task && links.length) {
      await saveLinks('task', newId, links);
      invalidateTopics(['links', 'pins']);
    }
    if (r.ok && !task) onCreated?.(newId);
    if (r.ok || r.queued) onClose();
  };

  const remove = async () => {
    if (!task) return;
    let series = false;
    if (task.series) {
      series = await confirmDialog({ title: 'Wiederkehrende Aufgabe', text: 'Auch alle künftigen Wiederholungen beenden?', ok: 'Ja, Serie beenden', cancel: 'Nur diese' });
    }
    removeFromList<Task>(KEY, task.id);
    onClose();
    await act('DELETE', `/api/tasks/${task.id}${series ? '?series=1' : ''}`, undefined, {
      topics: ['tasks'],
      label: `„${task.title}“ löschen`,
      ok: 'Gelöscht',
      undo: () => void act('POST', `/api/tasks/${task.id}/restore`, {}, { topics: ['tasks'], label: 'Wiederherstellen' }),
    });
  };

  const subtasks = (
    <div className="col" style={{ gap: 6 }}>
      {d.subtasks.map((s, i) => (
        <div className="row" key={s.id ?? i}>
          <button
            type="button"
            className="check"
            role="checkbox"
            aria-checked={s.done}
            aria-label="Erledigt"
            onClick={() => set({ subtasks: d.subtasks.map((x, j) => (j === i ? { ...x, done: !x.done } : x)) })}
          >
            <Icon name="check" size={15} strokeWidth={3} />
          </button>
          <input className="input" value={s.title} onChange={(e) => set({ subtasks: d.subtasks.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} />
          <IconButton icon="x" label="Entfernen" size="small" onClick={() => set({ subtasks: d.subtasks.filter((_, j) => j !== i) })} />
        </div>
      ))}
      <div className="row">
        <input
          className="input"
          value={newSub}
          placeholder="Teilaufgabe hinzufügen"
          onChange={(e) => setNewSub(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && newSub.trim()) {
              e.preventDefault();
              set({ subtasks: [...d.subtasks, { title: newSub.trim(), done: false }] });
              setNewSub('');
              keepInView(e.currentTarget.parentElement);
            }
          }}
        />
        <IconButton
          icon="plus"
          label="Hinzufügen"
          disabled={!newSub.trim()}
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            set({ subtasks: [...d.subtasks, { title: newSub.trim(), done: false }] });
            setNewSub('');
            keepInView(e.currentTarget.parentElement);
          }}
        />
      </div>
    </div>
  );

  const hidden = useHidden();
  const canDecline = !hidden('tasks.decline') && !!task && task.status === 'open' && !!acting && (task.assignee === acting || (task.assignee === 'both' && members.length > 1));
  const declined = task?.declined ?? null;
  const reassign = async (to: string | 'both' | null) => {
    if (!task) return;
    const r = await act('PATCH', `/api/tasks/${task.id}`, { assignee: to, baseVersion: task.version }, { topics: ['tasks'], label: 'Neu vergeben', ok: 'Gespeichert' });
    if (r.ok) onClose();
  };

  return (
    <>
    <Wizard
      title={task ? 'Aufgabe bearbeiten' : 'Neue Aufgabe'}
      editing={!!task}
      busy={busy}
      onClose={onClose}
      onFinish={() => void save()}
      onDelete={task ? () => void remove() : undefined}
      finishLabel={task ? 'Speichern' : 'Aufgabe anlegen'}
      menu={task && task.visibility !== 'private' ? <ShareButton type="task" id={task.id} /> : undefined}
      footExtra={
        canDecline ? (
          <button type="button" className="decline-link" onClick={() => setDeclining(true)}>
            <Icon name="thumbs-down" size={16} />
            Aufgabe ablehnen
          </button>
        ) : undefined
      }
      steps={[
        {
          key: 'what',
          label: 'Was',
          title: 'Was ist zu tun?',
          valid: !!d.title.trim(),
          content: (
            <>
              {task && <ProofCard task={task} />}
              {task?.status === 'open' && <Postpone task={task} onDone={onClose} />}
              {task?.status === 'open' && task.after && !task.after.done && (
                <div className="wait-banner" role="status">
                  <Icon name="hourglass" size={17} />
                  <span className="grow">
                    Erst nach „{task.after.title}“
                  </span>
                </div>
              )}
              {declined && (
                <div className="decline-banner" role="status">
                  <Icon name="thumbs-down" size={18} />
                  <div className="grow">
                    <div className="strong">{person(declined.by)?.name ?? 'Jemand'} hat abgelehnt</div>
                    {declined.reason && <div className="small">„{declined.reason}“</div>}
                  </div>
                  {acting && declined.by !== acting && (
                    <div className="decline-actions">
                      <Button size="small" onClick={() => void reassign(acting)}>
                        Übernehme ich
                      </Button>
                      <Button size="small" variant="ghost" onClick={() => void reassign(declined.by)}>
                        Nochmal fragen
                      </Button>
                    </div>
                  )}
                </div>
              )}
              <input className="input wiz-big" value={d.title} placeholder="z. B. Bad putzen" aria-label="Titel" onChange={(e) => set({ title: e.target.value })} />
              {cats.length > 0 && (
                <Field label="Kategorie">
                  <Chips value={d.category ?? ''} onChange={(c) => set({ category: d.category === c ? null : c })} options={cats.map((c) => ({ value: c, label: c }))} />
                </Field>
              )}
              <Field label="Wichtigkeit">
                <Segmented
                  full
                  value={String(d.priority) as '0' | '1' | '2' | '3'}
                  onChange={(v) => set({ priority: Number(v) })}
                  options={[
                    { value: '0', label: 'Normal' },
                    { value: '2', label: 'Wichtig' },
                    { value: '3', label: 'Dringend' },
                  ]}
                />
              </Field>
            </>
          ),
        },
        {
          key: 'who',
          label: 'Wer',
          title: 'Wer kümmert sich?',
          content: (
            <>
              <PersonPicker members={members} value={d.assignee} onChange={(v) => set({ assignee: v })} noneLabel="Offen" />
              <ToggleRow
                label="Privat"
                sub={isWall ? undefined : 'Nur für dich sichtbar'}
                checked={d.visibility === 'private'}
                disabled={!acting}
                onChange={(v) => set({ visibility: v ? 'private' : 'shared' })}
              />
            </>
          ),
        },
        {
          key: 'when',
          label: 'Wann',
          title: 'Bis wann?',
          content: (
            <>
              <div className="wiz-quick">
                {[
                  ['Ohne Datum', null],
                  ['Heute', 0],
                  ['Morgen', 1],
                  ['In 1 Woche', 7],
                ].map(([l, n]) => {
                  const v = n === null ? null : addDays(today(), n as number);
                  return (
                    <button key={l as string} type="button" className="chip" aria-pressed={d.dueDate === v} onClick={() => set({ dueDate: v, dueTime: v ? d.dueTime : null })}>
                      {l}
                    </button>
                  );
                })}
              </div>
              <div className="grid-2">
                <Field label={d.rule ? 'Ab' : 'Datum'}>
                  <input className="input" type="date" value={d.dueDate ?? ''} onChange={(e) => set({ dueDate: e.target.value || null })} />
                </Field>
                <Field label="Uhrzeit">
                  <input className="input" type="time" value={d.dueTime ?? ''} disabled={!d.dueDate && !d.rule} onChange={(e) => set({ dueTime: e.target.value || null })} />
                </Field>
              </div>
              <Field label="Wiederholen" help="„Nach Plan“: feste Termine (z. B. jeden Montag). „Ab Erledigung“: nächster Termin zählt ab dem Tag, an dem erledigt wurde – gut für Dinge wie „Bettwäsche alle 2 Wochen“.">
                <RuleEditor value={d.rule} onChange={(rule) => set({ rule })} start={d.dueDate ?? today()} />
              </Field>
              {d.rule && (
                <>
                  <Segmented
                    full
                    value={d.basis}
                    onChange={(basis) => set({ basis })}
                    options={[
                      { value: 'schedule', label: 'Nach Plan' },
                      { value: 'completion', label: 'Ab Erledigung' },
                    ]}
                  />
                  {members.length === 2 && <ToggleRow label="Abwechselnd zuständig" checked={d.rotate} onChange={(rotate) => set({ rotate })} />}
                </>
              )}
              <ToggleRow label="Erinnern" checked={d.remind} onChange={(remind) => set({ remind })} help="Benachrichtigung bei Fälligkeit (Einstellungen → Benachrichtigungen)." />
            </>
          ),
        },
        {
          key: 'more',
          label: 'Details',
          title: 'Noch etwas dazu?',
          content: (
            <>
              <Field label="Teilaufgaben">{subtasks}</Field>
              <Field label="Notiz">
                <textarea className="textarea" value={d.description} onChange={(e) => set({ description: e.target.value })} />
              </Field>
              <Field label="Foto">
                <PhotoField value={d.photo} onChange={(photo) => set({ photo })} privateFile={d.visibility === 'private'} />
              </Field>
              <Field label="Beim Abhaken" help="Verlangt: Abhaken geht erst mit Foto bzw. Notiz. Sonst kann man beides freiwillig dazugeben. Alles landet im Verlauf.">
                <div className="chips">
                  <button type="button" className="chip" aria-pressed={d.needPhoto} onClick={() => set({ needPhoto: !d.needPhoto })}>
                    <Icon name="camera" size={14} /> Foto verlangen
                  </button>
                  <button type="button" className="chip" aria-pressed={d.needNote} onClick={() => set({ needNote: !d.needNote })}>
                    <Icon name="pen" size={14} /> Notiz verlangen
                  </button>
                </div>
              </Field>
              <Field label="Erst nach" help="Die Aufgabe ist erst dran, wenn die gewählte erledigt ist – dann bekommt, wer zuständig ist, einen Hinweis.">
                {d.after ? (
                  <div className="row">
                    <span className="chip" aria-pressed="true">
                      <Icon name="hourglass" size={14} /> {d.after.title}
                    </span>
                    <IconButton icon="x" size="small" label="Nicht mehr abwarten" onClick={() => set({ after: null })} />
                  </div>
                ) : (
                  <Button size="small" icon="hourglass" onClick={() => setPickAfter(true)}>
                    Aufgabe wählen
                  </Button>
                )}
              </Field>
              <Field label="Verknüpft" help="Termin, Rezept, Notiz … zur Aufgabe – lässt sich von hier aus öffnen.">
                <LinkedItems type="task" id={task?.id ?? null} pending={links} onPending={setLinks} quick="event" createTitle={d.title.trim()} />
              </Field>
              {task && <History type="task" id={task.id} />}
            </>
          ),
        },
      ]}
    />
    {declining && task && <DeclineSheet task={task} onClose={() => setDeclining(false)} onDone={onClose} />}
    {pickAfter && (
      <Suspense fallback={null}>
        <RefPicker
          type="task"
          title="Erst nach …"
          pickIcon="hourglass"
          exclude={task ? [task.id] : []}
          onClose={() => setPickAfter(false)}
          onPick={(r) => {
            setPickAfter(false);
            set({ after: { id: r.id, title: r.title ?? 'Aufgabe' } });
          }}
        />
      </Suspense>
    )}
    </>
  );
}

/** Aufschieben: ein Tipp auf Morgen / Wochenende / Nächste Woche oder ein Datum */
function Postpone({ task, onDone }: { task: Task; onDone: () => void }) {
  const t0 = today();
  const wd = isoWeekday(t0);
  const sat = addDays(t0, wd >= 6 ? 13 - wd : 6 - wd);
  const mon = addDays(t0, 8 - wd);
  const opts = [
    { to: addDays(t0, 1), label: 'Morgen' },
    ...(sat !== addDays(t0, 1) ? [{ to: sat, label: 'Wochenende' }] : []),
    ...(mon !== addDays(t0, 1) ? [{ to: mon, label: 'Nächste Woche' }] : []),
  ].filter((o) => o.to !== task.dueDate);
  const [busy, setBusy] = useState(false);
  const go = async (to: string) => {
    if (!to || to < t0 || busy) return;
    setBusy(true);
    const old = task.dueDate;
    const r = await act('POST', `/api/tasks/${task.id}/postpone`, { to, baseVersion: task.version }, {
      topics: ['tasks', 'activity'],
      label: 'Aufschieben',
      ok: `Aufgeschoben auf ${dayLabel(to, { weekday: true })}`,
      undo: () => void act('PATCH', `/api/tasks/${task.id}`, { dueDate: old }, { topics: ['tasks', 'activity'], label: 'Zurück' }),
    });
    setBusy(false);
    if (r.ok) onDone();
  };
  return (
    <div className="postpone" role="group" aria-label="Aufschieben">
      <span className="postpone-label">
        <Icon name="alarm" size={15} /> Aufschieben
      </span>
      {opts.map((o) => (
        <button key={o.label} type="button" className="chip" disabled={busy} onClick={() => void go(o.to)}>
          {o.label}
        </button>
      ))}
      <label className="chip postpone-date">
        <Icon name="calendar" size={14} />
        <span>Datum</span>
        <input type="date" min={addDays(t0, 1)} aria-label="Aufschieben auf Datum" onChange={(e) => void go(e.target.value)} />
      </label>
    </div>
  );
}

/** Nachweis der Erledigung (Foto/Notiz) – nachreichen oder ändern */
function ProofCard({ task: snap }: { task: Task }) {
  const { person } = useSession();
  // aktueller Stand aus der Liste – Nachweis nachgereicht oder von der anderen Person erledigt
  const live = useApi<Task[]>(KEY, '/api/tasks').data?.find((x) => x.id === snap.id);
  const task = live ?? snap;
  if (task.status !== 'done') return null;
  const has = !!(task.doneNote || task.donePhoto || task.doneFile);
  return (
    <div className="proof-card">
      {task.donePhoto && (
        <a href={fileUrl(task.donePhoto)} target="_blank" rel="noreferrer" className="proof-img">
          <img src={fileUrl(task.donePhoto)} alt="Foto zur Erledigung" loading="lazy" />
        </a>
      )}
      <div className="grow">
        <div className="small strong">
          <Icon name="check-circle" size={14} style={{ verticalAlign: -2 }} /> Erledigt{task.doneBy ? ` von ${person(task.doneBy)?.name ?? ''}` : ''}
          {task.doneAt ? ` · ${when(task.doneAt)}` : ''}
        </div>
        {task.doneNote && <div className="small">„{task.doneNote}“</div>}
        {task.doneFile && (
          <a className="small proof-doc" href={fileUrl(task.doneFile.id)} target="_blank" rel="noreferrer">
            <Icon name="file-text" size={14} /> {task.doneFile.name}
          </a>
        )}
        <button type="button" className="link-btn small" onClick={() => openComplete(task, 'add')}>
          <Icon name="camera" size={14} /> {has ? 'Nachweis ändern' : 'Foto, Dokument oder Notiz dazu'}
        </button>
      </div>
    </div>
  );
}

const DECLINE_REASONS = ['Keine Zeit', 'Mach du bitte', 'Bin nicht da', 'Nicht nötig'];

/** Aufgabe zurückgeben – mit Grund, die andere Person bekommt einen Hinweis */
function DeclineSheet({ task, onClose, onDone }: { task: Task; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    const r = await act('POST', `/api/tasks/${task.id}/decline`, { reason: reason.trim() || null }, { topics: ['tasks'], label: 'Ablehnen', ok: 'Abgelehnt – die andere Person weiß Bescheid' });
    setBusy(false);
    if (r.ok) {
      onClose();
      onDone();
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Aufgabe ablehnen"
      footer={
        <Button variant="primary" block icon="thumbs-down" loading={busy} onClick={() => void send()}>
          Ablehnen
        </Button>
      }
    >
      <div className="col" style={{ gap: 12 }}>
        <div className="strong">{task.title}</div>
        <div className="chips wrap" role="group" aria-label="Grund">
          {DECLINE_REASONS.map((r) => (
            <button key={r} type="button" className={`chip${reason === r ? ' on' : ''}`} onClick={() => setReason(reason === r ? '' : r)}>
              {r}
            </button>
          ))}
        </div>
        <Field label="Grund (optional)">
          <input className="input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="z. B. Schaffe ich heute nicht" />
        </Field>
      </div>
    </Sheet>
  );
}
