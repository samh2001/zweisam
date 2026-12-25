/** Regeln: für wen sie gelten, was sonst passiert – Verstöße eintragen, offene Strafen abhaken. */
import { useState, type CSSProperties } from 'react';
import type { HouseRule, RuleBreak } from '@shared/types';
import { fmtDate } from '@shared/dates';
import { act } from '../../lib/actions';
import { uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useNewParam, useOpenParam } from '../../lib/deeplink';
import { dayLabel, plural, today } from '../../lib/format';
import { sounds } from '../../lib/fx';
import { PageHead } from '../../shell/Shell';
import { Fab } from '../../ui/Fab';
import { Icon, PICKABLE } from '../../ui/icons';
import { Wizard } from '../../ui/Wizard';
import { LinkedItems } from '../../ui/Links';
import { ShareButton } from '../chat/share';
import { COLORS, Button, Chips, Empty, ErrorBox, Field, IconButton, IconPick, Menu, PersonPicker, Section, Sheet, Skeleton, Swatches, confirmDialog } from '../../ui/kit';
import { WhoAvatar, useWhoLabel } from './who';

export interface RuleData {
  rules: HouseRule[];
  breaks: RuleBreak[];
}
export const useRules = () => useApi<RuleData>(['rules'], '/api/rules');

export function settleBreak(b: RuleBreak, done = true) {
  if (done) sounds.done();
  return act('POST', `/api/rules/breaks/${b.id}/settle`, { done }, {
    topics: ['rules'],
    label: 'Strafe erledigt',
    ok: done ? 'Strafe erledigt' : 'Wieder offen',
    undo: done ? () => void settleBreak(b, false) : undefined,
  });
}

/** Heute eingehalten: gilt für die Person der Regel, bei „beide“ für die, die gerade tippt (Wandtablet ohne Auswahl: alle) */
function useKeep(r: HouseRule) {
  const { acting, members } = useSession();
  const ids = r.who !== 'both' ? [r.who] : acting ? [acting] : members.map((m) => m.id);
  const kept = ids.every((u) => r.kept[u]?.last === today());
  const toggle = () => {
    if (!kept) sounds.done();
    void act('POST', `/api/rules/${r.id}/keep`, { userIds: ids, kept: !kept }, { topics: ['rules'], label: 'Regel', ok: kept ? 'Zurückgenommen' : 'Heute eingehalten' });
  };
  return { kept, toggle };
}

function KeepButton({ r, size }: { r: HouseRule; size?: 'small' }) {
  const { kept, toggle } = useKeep(r);
  return (
    <Button size={size} variant={kept ? 'soft' : 'primary'} icon={kept ? 'check-circle' : 'check'} aria-pressed={kept} onClick={toggle}>
      Eingehalten
    </Button>
  );
}

const RULE_ICONS = ['scale', 'gavel', 'bell-off', 'hand-coins', ...PICKABLE.filter((i) => !['fuel', 'bus', 'train', 'stamp'].includes(i))];
const PENALTIES = ['Abwasch machen', 'Müll rausbringen', '5 € in die Kasse', 'Massage geben', 'Frühstück ans Bett', 'Kochen'];

export default function Rules() {
  const { members, person } = useSession();
  const q = useRules();
  const [edit, setEdit] = useState<HouseRule | 'new' | null>(null);
  const [open, setOpen] = useState<HouseRule | null>(null);
  const [broke, setBroke] = useState<HouseRule | null>(null);
  useNewParam(() => setEdit('new'));
  useOpenParam('r', q.data?.rules, setOpen);
  const rules = q.data?.rules ?? [];
  const due = (q.data?.breaks ?? []).filter((b) => !b.settledAt);
  const groups = [
    { key: 'both', title: members.length === 2 ? 'Für beide' : 'Regeln', list: rules.filter((r) => r.active && r.who === 'both') },
    ...members.map((m) => ({ key: m.id, title: `Für ${m.name}`, list: rules.filter((r) => r.active && r.who === m.id) })),
    { key: 'off', title: 'Pausiert', list: rules.filter((r) => !r.active) },
  ].filter((g) => g.list.length);

  return (
    <>
      <PageHead title="Regeln" />
      <Fab label="Neue Regel" onClick={() => setEdit('new')} />
      {q.isLoading && <Skeleton rows={4} />}
      {q.error && !q.data && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
      {q.data && rules.length === 0 && <Empty icon="scale" title="Noch keine Regeln" />}
      {due.length > 0 && (
        <Section title="Offene Strafen">
          <div className="card rule-dues">
            {due.map((b) => (
              <div key={b.id} className="rule-due">
                <WhoAvatar who={b.userId} />
                <div className="grow">
                  <div className="strong">{b.penalty}</div>
                  <div className="small muted">
                    {person(b.userId)?.name} · {b.ruleTitle} · {dayLabel(b.date)}
                  </div>
                </div>
                <Button size="small" icon="check" onClick={() => void settleBreak(b)}>
                  Erledigt
                </Button>
              </div>
            ))}
          </div>
        </Section>
      )}
      {groups.map((g) => (
        <Section key={g.key} title={g.title}>
          <div className="goal-grid">
            {g.list.map((r) => (
              <RuleCard key={r.id} r={r} n={(q.data?.breaks ?? []).filter((b) => b.ruleId === r.id).length} onOpen={() => setOpen(r)} onBroke={() => setBroke(r)} />
            ))}
          </div>
        </Section>
      ))}
      {edit && <RuleWizard rule={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {open && <RuleDetail rule={rules.find((r) => r.id === open.id) ?? open} breaks={(q.data?.breaks ?? []).filter((b) => b.ruleId === open.id)} onClose={() => setOpen(null)} onEdit={() => (setEdit(open), setOpen(null))} onBroke={() => (setBroke(open), setOpen(null))} />}
      {broke && <BreakSheet rule={broke} onClose={() => setBroke(null)} />}
    </>
  );
}

function RuleCard({ r, n, onOpen, onBroke }: { r: HouseRule; n: number; onOpen: () => void; onBroke: () => void }) {
  const keeps = Object.values(r.kept).reduce((s, k) => s + k.n, 0);
  const counts = [keeps > 0 && `${keeps}× eingehalten`, n > 0 && plural(n, 'Verstoß', 'Verstöße')].filter(Boolean).join(' · ');
  return (
    <div className={`card rule-card${r.active ? '' : ' cancelled'}`} style={{ '--pc': r.color } as CSSProperties}>
      <button type="button" className="rule-main" onClick={onOpen}>
        <span className="tx-ico">
          <Icon name={r.icon} size={20} />
        </span>
        <span className="grow">
          <span className="strong rule-title">{r.title}</span>
          {r.penalty && (
            <span className="small muted rule-pen">
              <Icon name="gavel" size={14} /> {r.penalty}
            </span>
          )}
          {counts && <span className="small muted">{counts}</span>}
        </span>
        <WhoAvatar who={r.who} />
      </button>
      {r.active && (
        <div className="rule-foot">
          <button type="button" className="rule-broke" onClick={onBroke}>
            Nicht eingehalten
          </button>
          <span className="spacer" />
          <KeepButton r={r} size="small" />
        </div>
      )}
    </div>
  );
}

function BreakSheet({ rule, onClose }: { rule: HouseRule; onClose: () => void }) {
  const { members } = useSession();
  const [who, setWho] = useState<string | null>(rule.who === 'both' ? (members.length === 1 ? members[0].id : null) : rule.who);
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!who) return;
    setBusy(true);
    const id = uuid();
    const r = await act('POST', `/api/rules/${rule.id}/breaks`, { id, userId: who, date, note: note.trim() || null }, {
      closes: true, topics: ['rules'],
      label: 'Verstoß eintragen',
      ok: 'Eingetragen',
      undo: () => void act('DELETE', `/api/rules/breaks/${id}`, undefined, { topics: ['rules'], label: 'Eintrag entfernen' }),
    });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Nicht eingehalten"
      footer={
        <Button variant="primary" block loading={busy} disabled={!who || !date} onClick={() => void save()}>
          Eintragen
        </Button>
      }
    >
      <div className="strong">{rule.title}</div>
      {rule.who === 'both' && members.length > 1 && (
        <Field label="Wer?">
          <PersonPicker members={members} value={who} allowBoth={false} allowNone={false} onChange={(v) => setWho(v)} />
        </Field>
      )}
      {rule.penalty && (
        <div className="rule-penalty">
          <Icon name="gavel" size={18} /> {rule.penalty}
        </div>
      )}
      <Field label="Wann?">
        <input className="input" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="Notiz">
        <input className="input" value={note} maxLength={300} placeholder="optional" onChange={(e) => setNote(e.target.value)} />
      </Field>
    </Sheet>
  );
}

function RuleDetail({ rule, breaks, onClose, onEdit, onBroke }: { rule: HouseRule; breaks: RuleBreak[]; onClose: () => void; onEdit: () => void; onBroke: () => void }) {
  const { person } = useSession();
  const whoLabel = useWhoLabel();
  const toggle = () =>
    void act('PATCH', `/api/rules/${rule.id}`, { active: !rule.active }, { topics: ['rules'], label: 'Regel', ok: rule.active ? 'Regel pausiert' : 'Regel gilt wieder' });
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Regel löschen?', text: rule.title, ok: 'Löschen', danger: true }))) return;
    const r = await act('DELETE', `/api/rules/${rule.id}`, undefined, {
      closes: true, topics: ['rules', 'trash'],
      label: 'Regel löschen',
      ok: 'Regel gelöscht',
      undo: () => void act('POST', `/api/rules/${rule.id}/restore`, {}, { topics: ['rules', 'trash'], label: 'Wiederherstellen' }),
    });
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={
        <span className="row" style={{ gap: 8 }}>
          <span className="pdot" style={{ '--pc': rule.color } as CSSProperties} />
          {rule.title}
        </span>
      }
      actions={
        <>
          <ShareButton type="rule" id={rule.id} />
          <Menu
            items={[
              { label: 'Bearbeiten', icon: 'pencil', onClick: onEdit },
              { label: rule.active ? 'Pausieren' : 'Gilt wieder', icon: rule.active ? 'pause' : 'play', onClick: toggle },
              { label: 'Löschen', icon: 'trash-2', danger: true, onClick: () => void remove() },
            ]}
          />
        </>
      }
      footer={
        <div className="row" style={{ width: '100%' }}>
          {rule.active ? (
            <>
              <button type="button" className="rule-broke" onClick={onBroke}>
                Nicht eingehalten
              </button>
              <span className="spacer" />
              <KeepButton r={rule} />
            </>
          ) : (
            <Button block icon="play" onClick={toggle}>
              Gilt wieder
            </Button>
          )}
        </div>
      }
    >
      <div className="row">
        <WhoAvatar who={rule.who} />
        <span className="strong">{whoLabel(rule.who)}</span>
      </div>
      {rule.penalty && (
        <div className="rule-penalty">
          <Icon name="gavel" size={18} /> {rule.penalty}
        </div>
      )}
      {rule.note && (
        <div className="small" style={{ whiteSpace: 'pre-wrap' }}>
          {rule.note}
        </div>
      )}
      {rule.createdBy && (
        <div className="row small muted">
          <WhoAvatar who={rule.createdBy} size="small" /> Angelegt von {person(rule.createdBy)?.name}, {fmtDate(rule.createdAt.slice(0, 10), { short: true, year: true })}
        </div>
      )}
      {Object.keys(rule.kept).length > 0 && (
        <Field label="Eingehalten">
          <div className="row wrap" style={{ gap: 14 }}>
            {Object.entries(rule.kept).map(([uid, k]) => (
              <span key={uid} className="row small" style={{ gap: 6 }}>
                <WhoAvatar who={uid} size="small" /> {k.n}× · zuletzt {dayLabel(k.last)}
              </span>
            ))}
          </div>
        </Field>
      )}
      {breaks.length > 0 && (
        <Field label="Verstöße">
          <div className="list">
            {breaks.map((b) => (
              <div key={b.id} className="list-item">
                <WhoAvatar who={b.userId} size="small" />
                <div className="grow">
                  <div className="strong small">
                    {dayLabel(b.date)}
                    {b.note ? ` – ${b.note}` : ''}
                  </div>
                  {b.penalty && <div className="small muted">{b.settledAt ? `${b.penalty} · erledigt` : b.penalty}</div>}
                </div>
                {!b.settledAt && <IconButton icon="check" label="Strafe erledigt" onClick={() => void settleBreak(b)} />}
                <IconButton icon="x" label="Eintrag entfernen" onClick={() => void act('DELETE', `/api/rules/breaks/${b.id}`, undefined, { topics: ['rules'], label: 'Eintrag entfernen' })} />
              </div>
            ))}
          </div>
        </Field>
      )}
      <LinkedItems type="rule" id={rule.id} createTitle={rule.title} />
    </Sheet>
  );
}

function RuleWizard({ rule, onClose }: { rule: HouseRule | null; onClose: () => void }) {
  const { members } = useSession();
  const [title, setTitle] = useState(rule?.title ?? '');
  const [note, setNote] = useState(rule?.note ?? '');
  const [who, setWho] = useState<string | 'both' | null>(rule?.who ?? (members.length === 1 ? members[0].id : null));
  const [penalty, setPenalty] = useState(rule?.penalty ?? '');
  const [icon, setIcon] = useState(rule?.icon ?? 'scale');
  const [color, setColor] = useState(rule?.color ?? COLORS[3]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!title.trim() || !who) return;
    setBusy(true);
    const body = { title: title.trim(), note: note.trim() || null, who, penalty: penalty.trim() || null, icon, color };
    const r = rule
      ? await act('PATCH', `/api/rules/${rule.id}`, body, { closes: true, topics: ['rules'], label: 'Regel', ok: 'Gespeichert' })
      : await act('POST', '/api/rules', { ...body, id: uuid() }, { closes: true, topics: ['rules'], label: 'Regel', ok: 'Regel angelegt' });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Wizard
      title={rule ? 'Regel bearbeiten' : 'Neue Regel'}
      editing={!!rule}
      busy={busy}
      onClose={onClose}
      onFinish={() => void save()}
      finishLabel={rule ? 'Speichern' : 'Regel anlegen'}
      steps={[
        {
          key: 'what',
          label: 'Regel',
          title: 'Wie lautet die Regel?',
          valid: !!title.trim(),
          content: (
            <>
              <input className="input wiz-big" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="z. B. Kein Handy am Esstisch" aria-label="Regel" maxLength={120} />
              <Field label="Details">
                <textarea className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="optional" maxLength={1000} />
              </Field>
            </>
          ),
        },
        {
          key: 'who',
          label: 'Für wen',
          title: 'Für wen gilt sie?',
          valid: !!who,
          hidden: members.length < 2,
          content: <PersonPicker members={members} value={who} allowNone={false} onChange={setWho} />,
        },
        {
          key: 'penalty',
          label: 'Strafe',
          title: 'Was passiert sonst?',
          content: (
            <>
              <input className="input wiz-big" value={penalty} onChange={(e) => setPenalty(e.target.value)} placeholder="keine Strafe" aria-label="Strafe" maxLength={200} />
              <Chips value={penalty || null} onChange={(v) => setPenalty(v === penalty ? '' : v)} options={PENALTIES.map((p) => ({ value: p, label: p }))} />
            </>
          ),
        },
        {
          key: 'look',
          label: 'Aussehen',
          title: 'Wie soll sie aussehen?',
          content: (
            <>
              <Field label="Farbe">
                <Swatches value={color} onChange={setColor} colors={COLORS} />
              </Field>
              <Field label="Symbol">
                <IconPick value={icon} onChange={setIcon} icons={RULE_ICONS} />
              </Field>
            </>
          ),
        },
      ]}
    />
  );
}
