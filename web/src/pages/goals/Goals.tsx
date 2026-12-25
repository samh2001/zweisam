/** Ziele: für dich, den anderen oder beide – mit Zähler, Frist, Erinnerung und Aufpoppen beim Öffnen der App. */
import { useState, type CSSProperties } from 'react';
import type { GoalPopup, GoalRemind, LifeGoal } from '@shared/types';
import { WEEKDAYS_LONG, WEEKDAYS_SHORT, diffDays, fmtDate } from '@shared/dates';
import { goalPercent, progressText } from '@shared/goals';
import { act } from '../../lib/actions';
import { uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useNewParam, useOpenParam } from '../../lib/deeplink';
import { today } from '../../lib/format';
import { celebrate, confetti, sounds } from '../../lib/fx';
import { PageHead } from '../../shell/Shell';
import { Fab } from '../../ui/Fab';
import { Icon, PICKABLE } from '../../ui/icons';
import { Wizard } from '../../ui/Wizard';
import { LinkedItems } from '../../ui/Links';
import { ShareButton } from '../chat/share';
import { COLORS, Button, Chips, Empty, ErrorBox, Field, IconButton, IconPick, Menu, NumInput, PersonPicker, Progress, Section, Segmented, Sheet, Skeleton, Swatches, ToggleRow, confirmDialog } from '../../ui/kit';
import { WhoAvatar, useWhoLabel } from '../rules/who';

export interface GoalData {
  goals: LifeGoal[];
  popup: GoalPopup;
}
export const useLifeGoals = (enabled = true) => useApi<GoalData>(['goals'], enabled ? '/api/goals' : null);

export function goalWhen(g: LifeGoal): string | null {
  if (!g.until) return null;
  const d = diffDays(today(), g.until);
  if (d < 0) return `seit ${fmtDate(g.until, { short: true })} fällig`;
  if (d === 0) return 'heute';
  if (d <= 30) return d === 1 ? 'noch 1 Tag' : `noch ${d} Tage`;
  return `bis ${fmtDate(g.until, { short: true, year: true })}`;
}

function cheer(g: LifeGoal) {
  confetti();
  sounds.star();
  celebrate({ title: g.title, head: 'Ziel erreicht!', together: g.who === 'both' });
}
export function setGoalValue(g: LifeGoal, value: number) {
  if (!g.doneAt && g.target && value >= g.target) cheer(g);
  return act('POST', `/api/goals/${g.id}/progress`, { value: Math.max(0, value) }, { topics: ['goals'], label: `„${g.title}“` });
}
export function setGoalDone(g: LifeGoal, done: boolean) {
  if (done) cheer(g);
  return act('POST', `/api/goals/${g.id}/done`, { done }, { topics: ['goals'], label: `„${g.title}“`, ok: done ? undefined : 'Ziel ist wieder offen' });
}

const GOAL_ICONS = ['target', 'flag', 'trophy', 'medal', 'award', ...PICKABLE.filter((i) => !['target', 'trophy', 'stamp', 'fuel'].includes(i))];
const POPUPS: Array<{ value: GoalPopup; label: string; sub: string }> = [
  { value: 'off', label: 'Aus', sub: '' },
  { value: 'daily', label: 'Einmal am Tag', sub: '' },
  { value: 'often', label: 'Mehrmals am Tag', sub: 'höchstens alle 4 Stunden' },
  { value: 'always', label: 'Bei jedem Öffnen', sub: '' },
];

function remindText(g: LifeGoal): string {
  if (g.remind === 'daily') return `Täglich um ${g.remindTime}`;
  if (g.remind === 'weekly') return `${WEEKDAYS_LONG[g.remindDay - 1]}s um ${g.remindTime}`;
  if (g.remind === 'monthly') return `Am ${g.remindDay}. im Monat um ${g.remindTime}`;
  return 'Keine Erinnerung';
}

export default function Goals() {
  const { isWall, members } = useSession();
  const q = useLifeGoals();
  const [edit, setEdit] = useState<LifeGoal | 'new' | null>(null);
  const [open, setOpen] = useState<LifeGoal | null>(null);
  const [settings, setSettings] = useState(false);
  useNewParam(() => setEdit('new'));
  useOpenParam('z', q.data?.goals, setOpen);
  const goals = q.data?.goals ?? [];
  const live = goals.filter((g) => !g.doneAt);
  const groups = [
    { key: 'both', title: 'Gemeinsam', list: live.filter((g) => g.who === 'both') },
    ...members.map((m) => ({ key: m.id, title: m.name, list: live.filter((g) => g.who === m.id) })),
    { key: 'done', title: 'Erreicht', list: goals.filter((g) => g.doneAt) },
  ].filter((g) => g.list.length);
  return (
    <>
      <PageHead title="Ziele" actions={!isWall && q.data ? <IconButton icon={q.data.popup === 'off' ? 'bell-off' : 'bell-ring'} label="Aufpoppen einstellen" onClick={() => setSettings(true)} /> : undefined} />
      <Fab label="Neues Ziel" onClick={() => setEdit('new')} />
      {q.isLoading && <Skeleton rows={4} />}
      {q.error && !q.data && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
      {q.data && goals.length === 0 && <Empty icon="target" title="Noch keine Ziele" />}
      {groups.map((g) => (
        <Section key={g.key} title={g.title}>
          <div className="goal-grid">
            {g.list.map((x) => (
              <GoalCard key={x.id} g={x} onOpen={() => setOpen(x)} />
            ))}
          </div>
        </Section>
      ))}
      {edit && <GoalWizard goal={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {open && <GoalDetail goal={goals.find((g) => g.id === open.id) ?? open} onClose={() => setOpen(null)} onEdit={() => (setEdit(goals.find((g) => g.id === open.id) ?? open), setOpen(null))} />}
      {settings && q.data && (
        <Sheet open onClose={() => setSettings(false)} title="Beim Öffnen aufpoppen">
          <div className="list" role="radiogroup" aria-label="Aufpoppen">
            {POPUPS.map((p) => (
              <button
                key={p.value}
                type="button"
                role="radio"
                aria-checked={q.data!.popup === p.value}
                className="list-item click pop-choice"
                onClick={() => void act('PUT', '/api/goals/popup', { mode: p.value }, { topics: ['goals'], label: 'Aufpoppen' })}
              >
                <span className="grow">
                  <span className="strong">{p.label}</span>
                  {p.sub && <span className="small muted"> · {p.sub}</span>}
                </span>
                {q.data!.popup === p.value && <Icon name="check" size={20} style={{ color: 'var(--accent-text)' }} />}
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  );
}

function GoalCard({ g, onOpen }: { g: LifeGoal; onOpen: () => void }) {
  const when = g.doneAt ? `erreicht am ${fmtDate(g.doneAt.slice(0, 10), { short: true })}` : goalWhen(g);
  const text = progressText(g);
  return (
    <div className="card rule-card" style={{ '--pc': g.color } as CSSProperties}>
      <button type="button" className="rule-main" onClick={onOpen}>
        <span className="tx-ico">
          <Icon name={g.icon} size={20} />
        </span>
        <span className="grow">
          <span className="strong rule-title">{g.title}</span>
          {when && <span className="small muted rule-pen">{when}</span>}
        </span>
        <WhoAvatar who={g.who} />
      </button>
      {g.target ? <Progress value={g.value} max={g.target} color={g.color} /> : null}
      <div className="rule-foot">
        <span className="small muted grow">{text ?? remindText(g)}</span>
        {g.doneAt ? (
          <Icon name="trophy" size={20} style={{ color: 'var(--warn)' }} />
        ) : g.target ? (
          <>
            <IconButton icon="minus" label={`${g.title} weniger`} size="small" disabled={g.value <= 0} onClick={() => void setGoalValue(g, g.value - 1)} />
            <IconButton icon="plus" label={`${g.title} mehr`} size="small" onClick={() => void setGoalValue(g, g.value + 1)} />
          </>
        ) : (
          <Button size="small" icon="check" onClick={() => void setGoalDone(g, true)}>
            Erreicht
          </Button>
        )}
      </div>
    </div>
  );
}

function GoalDetail({ goal: g, onClose, onEdit }: { goal: LifeGoal; onClose: () => void; onEdit: () => void }) {
  const { person } = useSession();
  const whoLabel = useWhoLabel();
  const [value, setValue] = useState<number | null>(g.value);
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Ziel löschen?', text: g.title, ok: 'Löschen', danger: true }))) return;
    const r = await act('DELETE', `/api/goals/${g.id}`, undefined, {
      closes: true, topics: ['goals', 'trash'],
      label: 'Ziel löschen',
      ok: 'Ziel gelöscht',
      undo: () => void act('POST', `/api/goals/${g.id}/restore`, {}, { topics: ['goals', 'trash'], label: 'Wiederherstellen' }),
    });
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={
        <span className="row" style={{ gap: 8 }}>
          <span className="pdot" style={{ '--pc': g.color } as CSSProperties} />
          {g.title}
        </span>
      }
      actions={
        <>
          <ShareButton type="aim" id={g.id} />
          <Menu items={[{ label: 'Löschen', icon: 'trash-2', danger: true, onClick: () => void remove() }]} />
        </>
      }
      footer={
        <div className="row" style={{ width: '100%' }}>
          <Button icon={g.doneAt ? 'undo' : 'trophy'} onClick={() => void setGoalDone(g, !g.doneAt)}>
            {g.doneAt ? 'Wieder offen' : 'Erreicht'}
          </Button>
          <span className="spacer" />
          <Button variant="primary" icon="pencil" onClick={onEdit}>
            Bearbeiten
          </Button>
        </div>
      }
    >
      <div className="row">
        <WhoAvatar who={g.who} />
        <span className="strong grow">{whoLabel(g.who)}</span>
        {g.target ? <span className="strong">{goalPercent(g)} %</span> : null}
      </div>
      {g.target ? (
        <>
          <Progress value={g.value} max={g.target} color={g.color} />
          <Field label="Stand">
            <div className="row">
              <NumInput value={value} min={0} decimals nullable onChange={setValue} onBlur={() => value !== null && value !== g.value && void setGoalValue(g, value)} aria-label="Stand" style={{ maxWidth: 120 }} />
              <span className="muted">
                von {String(g.target).replace('.', ',')} {g.unit}
              </span>
            </div>
          </Field>
        </>
      ) : null}
      {g.until && (
        <div className="row small">
          <Icon name="calendar" size={18} className="muted" /> bis {fmtDate(g.until, { weekday: true, year: true })}
        </div>
      )}
      <div className="row small">
        <Icon name={g.remind === 'off' ? 'bell-off' : 'bell'} size={18} className="muted" /> {remindText(g)}
      </div>
      {g.note && (
        <div className="small" style={{ whiteSpace: 'pre-wrap' }}>
          {g.note}
        </div>
      )}
      {g.createdBy && (
        <div className="row small muted">
          <WhoAvatar who={g.createdBy} size="small" /> Angelegt von {person(g.createdBy)?.name}
        </div>
      )}
      <LinkedItems type="aim" id={g.id} createTitle={g.title} />
    </Sheet>
  );
}

function GoalWizard({ goal, onClose }: { goal: LifeGoal | null; onClose: () => void }) {
  const { members } = useSession();
  const [title, setTitle] = useState(goal?.title ?? '');
  const [note, setNote] = useState(goal?.note ?? '');
  const [who, setWho] = useState<string | 'both' | null>(goal?.who ?? (members.length === 1 ? members[0].id : null));
  const [until, setUntil] = useState(goal?.until ?? '');
  const [counted, setCounted] = useState(!!goal?.target);
  const [target, setTarget] = useState<number | null>(goal?.target ?? null);
  const [unit, setUnit] = useState(goal?.unit ?? '');
  const [remind, setRemind] = useState<GoalRemind>(goal?.remind ?? 'weekly');
  const [time, setTime] = useState(goal?.remindTime ?? '18:00');
  const [day, setDay] = useState(goal?.remindDay ?? 7);
  const [popup, setPopup] = useState(goal?.popup ?? true);
  const [icon, setIcon] = useState(goal?.icon ?? 'target');
  const [color, setColor] = useState(goal?.color ?? COLORS[5]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!title.trim() || !who) return;
    setBusy(true);
    const body = {
      title: title.trim(),
      note: note.trim() || null,
      who,
      until: until || null,
      target: counted ? target : null,
      unit: counted ? unit.trim() || null : null,
      remind,
      remindTime: time || '18:00',
      remindDay: remind === 'weekly' ? Math.min(7, day) : Math.min(28, day),
      popup,
      icon,
      color,
    };
    const r = goal
      ? await act('PATCH', `/api/goals/${goal.id}`, body, { closes: true, topics: ['goals'], label: 'Ziel', ok: 'Gespeichert' })
      : await act('POST', '/api/goals', { ...body, id: uuid() }, { closes: true, topics: ['goals'], label: 'Ziel', ok: 'Ziel angelegt' });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Wizard
      title={goal ? 'Ziel bearbeiten' : 'Neues Ziel'}
      editing={!!goal}
      busy={busy}
      onClose={onClose}
      onFinish={() => void save()}
      finishLabel={goal ? 'Speichern' : 'Ziel anlegen'}
      steps={[
        {
          key: 'what',
          label: 'Ziel',
          title: 'Was ist das Ziel?',
          valid: !!title.trim(),
          content: (
            <>
              <input className="input wiz-big" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="z. B. 12 Bücher lesen" aria-label="Ziel" maxLength={120} />
              <Field label="Warum?">
                <textarea className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="optional" maxLength={1000} />
              </Field>
            </>
          ),
        },
        {
          key: 'who',
          label: 'Für wen',
          title: 'Für wen ist es?',
          valid: !!who,
          hidden: members.length < 2,
          content: <PersonPicker members={members} value={who} allowNone={false} onChange={setWho} />,
        },
        {
          key: 'measure',
          label: 'Bis wann',
          title: 'Bis wann und wie viel?',
          valid: !counted || !!target,
          content: (
            <>
              <Field label="Bis wann (optional)">
                <input className="input" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
              </Field>
              <ToggleRow icon="gauge" label="Fortschritt zählen" checked={counted} onChange={setCounted} />
              {counted && (
                <div className="two-cols">
                  <Field label="Wie viel?">
                    <NumInput value={target} min={0} decimals nullable onChange={setTarget} placeholder="12" />
                  </Field>
                  <Field label="Was?">
                    <input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="Bücher" maxLength={30} />
                  </Field>
                </div>
              )}
            </>
          ),
        },
        {
          key: 'remind',
          label: 'Erinnern',
          title: 'Wie oft erinnern?',
          content: (
            <>
              <Segmented<GoalRemind>
                full
                label="Erinnern"
                value={remind}
                onChange={(v) => (setRemind(v), setDay(v === 'monthly' ? 1 : 7))}
                options={[
                  { value: 'off', label: 'Nie' },
                  { value: 'daily', label: 'Täglich' },
                  { value: 'weekly', label: 'Woche' },
                  { value: 'monthly', label: 'Monat' },
                ]}
              />
              {remind === 'weekly' && <Chips value={String(day)} onChange={(v) => setDay(Number(v))} options={WEEKDAYS_SHORT.map((w, i) => ({ value: String(i + 1), label: w }))} />}
              {remind === 'monthly' && (
                <Field label="Tag im Monat">
                  <NumInput value={day} min={1} max={28} onChange={(v) => setDay(v ?? 1)} />
                </Field>
              )}
              {remind !== 'off' && (
                <Field label="Uhrzeit">
                  <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                </Field>
              )}
              <ToggleRow icon="sparkles" label="Beim Öffnen der App aufpoppen" checked={popup} onChange={setPopup} />
            </>
          ),
        },
        {
          key: 'look',
          label: 'Aussehen',
          title: 'Wie soll es aussehen?',
          content: (
            <>
              <Field label="Farbe">
                <Swatches value={color} onChange={setColor} colors={COLORS} />
              </Field>
              <Field label="Symbol">
                <IconPick value={icon} onChange={setIcon} icons={GOAL_ICONS} />
              </Field>
            </>
          ),
        },
      ]}
    />
  );
}
