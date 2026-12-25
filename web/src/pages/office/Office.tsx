/** Büro & Finanzen – Teil „Anträge“: Anträge, Beschwerden, Lob, Reparaturen als Formulare mit Status und Stempel. */
import { useNewParam } from '../../lib/deeplink';
import { lazy, Suspense, useMemo, useState, type CSSProperties } from 'react';
import { Navigate, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Documents } from './Documents';
import type { Case, FormType } from '@shared/types';
import type { FieldDef, FormDef } from '@shared/forms';
import { addDays } from '@shared/dates';
import { act } from '../../lib/actions';
import { fileUrl, uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { ago, dayLabel, today } from '../../lib/format';
import { Fab } from '../../ui/Fab';
import { PageHead } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Wizard } from '../../ui/Wizard';
import { Avatar, Button, Chips, Empty, Field, Menu, PersonPicker, Segmented, Sheet, Skeleton, Toggle, NumInput } from '../../ui/kit';
import { PhotoField } from '../../ui/PhotoField';

const TxSheet = lazy(() => import('../finance/TxSheet').then((m) => ({ default: m.TxSheet })));

/** Ein Bereich, drei Teile: Anträge (Haushaltsbüro), Finanzen und Dokumente */
export function OfficeHub() {
  const hidden = useHidden();
  const { me } = useSession();
  const { pathname } = useLocation();
  const cases = !hidden('office.cases');
  const fin = !hidden('office.finance');
  const docs = me.household.documents.enabled && !hidden('board.docs');
  // Nur ein Teil übrig (die anderen ausgeblendet) → kein Umschalter
  if (Number(cases) + Number(fin) + Number(docs) < 2) return null;
  const onDocs = pathname.startsWith('/buero/dokumente');
  return (
    <nav className="segmented hub-switch" aria-label="Büro">
      {cases && (
        <NavLink to="/buero" className={({ isActive }) => (isActive && !onDocs ? 'seg-on' : '')}>
          <Icon name="stamp" size={17} /> Anträge
        </NavLink>
      )}
      {fin && (
        <NavLink to="/finanzen" className={({ isActive }) => (isActive ? 'seg-on' : '')}>
          <Icon name="wallet" size={17} /> Finanzen
        </NavLink>
      )}
      {docs && (
        <NavLink to="/buero/dokumente" className={({ isActive }) => (isActive ? 'seg-on' : '')}>
          <Icon name="file-text" size={17} /> Dokumente
        </NavLink>
      )}
    </nav>
  );
}

/** Büro → Dokumente */
export function OfficeDocuments() {
  const { me } = useSession();
  if (!me.household.documents.enabled) return <Navigate to="/buero" replace />;
  return (
    <>
      <PageHead title="Büro" tabs={<OfficeHub />} />
      <Documents />
    </>
  );
}

export function useCases() {
  return useApi<Case[]>(['cases'], '/api/cases');
}
export function useForms() {
  return useApi<FormType[]>(['forms'], '/api/forms');
}

type Tab = 'open' | 'progress' | 'closed';

export default function Office() {
  const { acting, isWall, me } = useSession();
  const cases = useCases();
  const forms = useForms();
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>('open');
  const [who, setWho] = useState<'all' | 'to' | 'from'>('all');
  const [newOpen, setNewOpen] = useState(false);
  useNewParam(() => setNewOpen(true));
  const [form, setForm] = useState<FormType | null>(null);
  const [money, setMoney] = useState<'expense' | 'income' | null>(null);

  const list = useMemo(() => {
    let l = (cases.data ?? []).filter((c) => (tab === 'open' ? c.statusKind === 'open' : tab === 'progress' ? c.statusKind === 'progress' : c.statusKind === 'closed'));
    if (who === 'to' && acting) l = l.filter((c) => c.to === acting || c.to === 'both' || c.assignee === acting);
    if (who === 'from' && acting) l = l.filter((c) => c.fromUser === acting);
    return l;
  }, [cases.data, tab, who, acting]);
  const count = (k: Tab) => (cases.data ?? []).filter((c) => c.statusKind === k).length;

  return (
    <>
      <PageHead
        title="Büro"
        actions={
          !isWall ? <Menu items={[{ label: 'Formulare verwalten', icon: 'file-pen-line', onClick: () => nav('/buero/formulare') }]} /> : undefined
        }
        tabs={<OfficeHub />}
      />
      <div className="col" style={{ gap: 12 }}>
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          label="Status"
          options={[
            { value: 'open', label: `Offen${count('open') ? ` · ${count('open')}` : ''}` },
            { value: 'progress', label: `In Arbeit${count('progress') ? ` · ${count('progress')}` : ''}` },
            { value: 'closed', label: 'Erledigt' },
          ]}
        />
        {acting && (
          <Chips
            value={who}
            onChange={setWho}
            scroll
            options={[
              { value: 'all', label: 'Alle' },
              { value: 'to', label: 'An mich' },
              { value: 'from', label: 'Von mir' },
            ]}
          />
        )}
        {cases.isLoading && <Skeleton rows={4} />}
        {cases.data && !list.length && (
          <Empty icon="stamp" title={tab === 'closed' ? 'Noch nichts abgeschlossen' : 'Keine offenen Vorgänge'}>
            Antrag, Lob oder Reparatur über das Plus einreichen.
          </Empty>
        )}
        <div className="col" style={{ gap: 10 }}>
          {list.map((c) => (
            <CaseCard key={c.id} c={c} onOpen={() => nav(`/buero/${c.id}`)} />
          ))}
        </div>
      </div>
      <Sheet open={newOpen} onClose={() => setNewOpen(false)} title="Was möchtest du eintragen?">
        <div className="form-grid money-tiles pick-compact">
          {(
            [
              ['expense', 'Ausgabe', 'banknote', '#d9468a'],
              ['income', 'Einnahme', 'coins', '#2f9e6b'],
            ] as const
          ).map(([k, label, icon, color]) => (
            <button
              key={k}
              type="button"
              className="form-tile"
              style={{ '--fc': color } as CSSProperties}
              onClick={() => {
                setNewOpen(false);
                setMoney(k);
              }}
            >
              <span className="form-ico">
                <Icon name={icon} size={24} />
              </span>
              <span className="strong">{label}</span>
            </button>
          ))}
          <button
            type="button"
            className="form-tile"
            style={{ '--fc': '#3d74c5' } as CSSProperties}
            onClick={() => {
              setNewOpen(false);
              nav('/finanzen/belege');
            }}
          >
            <span className="form-ico">
              <Icon name="receipt" size={24} />
            </span>
            <span className="strong">Beleg</span>
          </button>
          {me.household.documents.enabled && (
            <button
              type="button"
              className="form-tile"
              style={{ '--fc': '#8b6fe0' } as CSSProperties}
              onClick={() => {
                setNewOpen(false);
                nav('/buero/dokumente?neu=1');
              }}
            >
              <span className="form-ico">
                <Icon name="file-text" size={24} />
              </span>
              <span className="strong">Dokument</span>
            </button>
          )}
        </div>
        <div className="form-grid pick-list">
          {(forms.data ?? [])
            .filter((f) => f.active)
            .map((f) => (
              <button
                key={f.id}
                type="button"
                className="form-tile"
                style={{ '--fc': f.def.color } as CSSProperties}
                onClick={() => {
                  setNewOpen(false);
                  setForm(f);
                }}
              >
                <span className="form-ico">
                  <Icon name={f.def.icon} size={24} />
                </span>
                <span className="strong">{f.def.name}</span>
                {f.def.description && <span className="tiny muted">{f.def.description}</span>}
              </button>
            ))}
        </div>
      </Sheet>
      <Fab label="Neuer Vorgang" onClick={() => setNewOpen(true)} />
      {form && <CaseFormSheet type={form} onClose={() => setForm(null)} />}
      {money && (
        <Suspense fallback={null}>
          <TxSheet preset={{ kind: money }} onClose={() => setMoney(null)} />
        </Suspense>
      )}
    </>
  );
}

export function CaseCard({ c, onOpen, compact }: { c: Case; onOpen: () => void; compact?: boolean }) {
  const { person, members } = useSession();
  const st = c.def.statuses.find((s) => s.key === c.status);
  const from = person(c.fromUser);
  const to = c.to === 'both' ? null : person(c.to);
  const overdue = c.deadline && c.statusKind !== 'closed' && c.deadline < today();
  return (
    <div className="case-card" style={{ '--fc': c.def.color } as CSSProperties} onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen()}>
      <span className="form-ico">
        <Icon name={c.def.icon} size={22} />
      </span>
      <div className="grow">
        <div className="row" style={{ gap: 6 }}>
          <span className="strong ellipsis grow">{c.title}</span>
          <span className="tiny muted num">#{c.number}</span>
        </div>
        <div className="small muted ellipsis">
          {c.def.name} · {from?.name ?? '?'} → {c.to === 'both' ? 'beide' : to?.name} · {ago(c.createdAt)}
        </div>
        {!compact && (
          <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
            <span className="badge" style={{ background: `color-mix(in srgb, ${st?.color ?? '#888'} 15%, transparent)`, color: st?.color }}>
              {st?.label ?? c.status}
            </span>
            {c.deadline && (
              <span className={`badge${overdue ? ' danger' : ''}`}>
                <Icon name="clock" size={12} /> {dayLabel(c.deadline)}
              </span>
            )}
            {c.comments.length > 0 && (
              <span className="badge">
                <Icon name="message" size={12} /> {c.comments.length}
              </span>
            )}
            {c.reminder.enabled && c.statusKind !== 'closed' && c.reminder.nextAt && (
              <span className="badge">
                <Icon name="bell" size={12} />
              </span>
            )}
          </div>
        )}
      </div>
      {c.assignee ? <Avatar person={person(c.assignee)} size="small" /> : c.to === 'both' && members.length === 2 ? <Avatar both={[members[0], members[1]]} size="small" /> : null}
      {c.statusKind === 'closed' && st?.stamp && (
        <span className="stamp" style={{ '--sc': st.color, position: 'absolute', right: 14, bottom: 10, fontSize: '0.72rem' } as CSSProperties}>
          {st.stamp}
        </span>
      )}
    </div>
  );
}

/** Formularfelder anzeigen/ausfüllen */
export function CaseFields({ def, data, onChange, readOnly }: { def: FormDef; data: Record<string, unknown>; onChange?: (d: Record<string, unknown>) => void; readOnly?: boolean }) {
  const { members, person } = useSession();
  const set = (id: string, v: unknown) => onChange?.({ ...data, [id]: v });
  const render = (f: FieldDef) => {
    const v = data[f.id];
    if (readOnly) {
      if (v === undefined || v === null || v === '') return null;
      let shown: React.ReactNode = String(v);
      if (f.type === 'checkbox') shown = v ? 'Ja' : 'Nein';
      if (f.type === 'person') shown = person(String(v))?.name ?? '–';
      if (f.type === 'date') shown = dayLabel(String(v), { weekday: true });
      if (f.type === 'photo' || f.type === 'file')
        shown = (
          <a href={fileUrl(String(v))} target="_blank" rel="noreferrer">
            {f.type === 'photo' ? <img src={fileUrl(String(v))} alt="" style={{ maxHeight: 240, borderRadius: 12 }} /> : 'Datei öffnen'}
          </a>
        );
      return (
        <div key={f.id} className="col" style={{ gap: 2 }}>
          <div className="tiny muted strong" style={{ textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {f.label}
          </div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{shown}</div>
        </div>
      );
    }
    const label = `${f.label}${f.required ? ' *' : ''}`;
    switch (f.type) {
      case 'textarea':
        return (
          <Field key={f.id} label={label}>
            <textarea className="textarea" value={String(v ?? '')} placeholder={f.placeholder} onChange={(e) => set(f.id, e.target.value)} />
          </Field>
        );
      case 'number':
        return (
          <Field key={f.id} label={label}>
            <NumInput decimals nullable value={typeof v === 'number' ? v : null} placeholder={f.placeholder ?? undefined} onChange={(n) => set(f.id, n)} />
          </Field>
        );
      case 'date':
        return (
          <Field key={f.id} label={label}>
            <input className="input" type="date" value={String(v ?? '')} onChange={(e) => set(f.id, e.target.value || null)} />
          </Field>
        );
      case 'select':
        return (
          <Field key={f.id} label={label}>
            <div className="chips">
              {(f.options ?? []).map((o) => (
                <button key={o} type="button" className="chip" aria-pressed={v === o} onClick={() => set(f.id, v === o ? null : o)}>
                  {o}
                </button>
              ))}
            </div>
          </Field>
        );
      case 'checkbox':
        return (
          <div key={f.id} className="toggle-row">
            <span className="grow strong">{label}</span>
            <Toggle checked={v === true} onChange={(x) => set(f.id, x)} label={f.label} />
          </div>
        );
      case 'person':
        return (
          <Field key={f.id} label={label}>
            <PersonPicker members={members} value={(v as string) ?? null} allowBoth={false} onChange={(x) => set(f.id, x)} noneLabel="–" />
          </Field>
        );
      case 'photo':
        return (
          <Field key={f.id} label={label}>
            <PhotoField value={(v as string) ?? null} onChange={(x) => set(f.id, x)} />
          </Field>
        );
      case 'file':
        return (
          <Field key={f.id} label={label}>
            <PhotoField value={(v as string) ?? null} onChange={(x) => set(f.id, x)} label="Datei" accept="image/*,application/pdf" />
          </Field>
        );
      default:
        return (
          <Field key={f.id} label={label}>
            <input className="input" value={String(v ?? '')} placeholder={f.placeholder} onChange={(e) => set(f.id, e.target.value)} />
          </Field>
        );
    }
  };
  return <>{def.fields.map(render)}</>;
}

function CaseFormSheet({ type, onClose }: { type: FormType; onClose: () => void }) {
  const { members, acting } = useSession();
  const nav = useNavigate();
  const other = members.find((m) => m.id !== acting);
  const [data, setData] = useState<Record<string, unknown>>({});
  const [to, setTo] = useState<string | 'both'>(other?.id ?? 'both');
  const [deadline, setDeadline] = useState<string | null>(type.def.deadlineDays ? addDays(today(), type.def.deadlineDays) : null);
  const [busy, setBusy] = useState(false);
  const missing = type.def.fields.find((f) => f.required && (data[f.id] === undefined || data[f.id] === null || data[f.id] === '' || (f.type === 'checkbox' && data[f.id] !== true)));
  const submit = async () => {
    setBusy(true);
    const id = uuid();
    const r = await act<Case>('POST', '/api/cases', { id, typeId: type.id, data, to, deadline }, { closes: true, topics: ['cases'], label: `${type.def.name} einreichen`, queue: true, ok: 'Eingereicht' });
    setBusy(false);
    if (r.ok) {
      onClose();
      nav(`/buero/${r.data.id}`);
    } else if (r.queued) onClose();
  };
  return (
    <Wizard
      title={type.def.name}
      busy={busy}
      onClose={onClose}
      onFinish={() => void submit()}
      finishLabel="Einreichen"
      steps={[
        {
          key: 'data',
          label: 'Angaben',
          title: type.def.description || `${type.def.name}: worum geht es?`,
          valid: !missing,
          content: (
            <>
              <CaseFields def={type.def} data={data} onChange={setData} />
              {missing && <div className="tiny muted">* Pflichtfeld</div>}
            </>
          ),
        },
        {
          key: 'to',
          label: 'An wen',
          title: 'An wen geht es – und bis wann?',
          content: (
            <>
              <Field label="An">
                <PersonPicker members={members.filter((m) => m.id !== acting)} value={to} allowNone={false} allowBoth={false} onChange={(v) => setTo(v ?? 'both')} />
                {members.length === 2 && (
                  <button type="button" className="chip" aria-pressed={to === 'both'} onClick={() => setTo('both')} style={{ justifySelf: 'start' }}>
                    An beide
                  </button>
                )}
              </Field>
              <Field label="Frist">
                <div className="wiz-quick">
                  {(
                    [
                      ['Keine', null],
                      ['3 Tage', 3],
                      ['1 Woche', 7],
                      ['2 Wochen', 14],
                    ] as const
                  ).map(([l, n]) => {
                    const v = n === null ? null : addDays(today(), n);
                    return (
                      <button key={l} type="button" className="chip" aria-pressed={deadline === v} onClick={() => setDeadline(v)}>
                        {l}
                      </button>
                    );
                  })}
                </div>
                <input className="input" type="date" value={deadline ?? ''} onChange={(e) => setDeadline(e.target.value || null)} />
              </Field>
            </>
          ),
        },
      ]}
    />
  );
}
