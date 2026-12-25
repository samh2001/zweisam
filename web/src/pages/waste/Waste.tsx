/** Müllkalender: nächste Abholungen, Rausstellen abhaken, Ausnahmen, Müllarten mit Regeln, Import, Feiertage. */
import { useMemo, useRef, useState, type CSSProperties } from 'react';
import type { WasteData, WasteTypeFull } from '@shared/types';
import type { Rule } from '@shared/recurrence';
import { describeRule } from '@shared/recurrence';
import { addDays, fmtDate } from '@shared/dates';
import { STATES } from '@shared/holidays';
import { WASTE_PRESETS } from '@shared/waste';
import { act } from '../../lib/actions';
import { burst, sounds } from '../../lib/fx';
import { api, errorText } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { dayLabel, today } from '../../lib/format';
import { toastError, toast } from '../../lib/toast';
import { PageHead } from '../../shell/Shell';
import { ShareButton } from '../chat/share';
import { Icon } from '../../ui/icons';
import { Avatar, Button, COLORS, Empty, Field, IconButton, IconPick, Menu, PersonPicker, Section, Segmented, Sheet, Skeleton, Swatches, ToggleRow, confirmDialog } from '../../ui/kit';
import { RuleEditor } from '../../ui/RuleEditor';
import { Fab } from '../../ui/Fab';

type Pick = WasteData['pickups'][number];
const KEY = ['waste'];

export function useWaste(days = 70) {
  const from = today();
  return useApi<WasteData>([...KEY, from, days], `/api/waste?from=${from}&to=${addDays(from, days)}`);
}

export async function markWaste(p: Pick, done: boolean) {
  if (done) {
    burst('sparkle');
    sounds.done();
  }
  await act('POST', '/api/waste/done', { typeId: p.typeId, date: p.date, done }, { topics: ['waste', 'tasks'], label: 'Müll rausgestellt', queue: true, ok: done ? 'Rausgestellt' : undefined });
}

export function Bin({ t, small, done }: { t?: { color: string; icon: string; name: string }; small?: boolean; done?: boolean }) {
  return (
    <span className={`bin${small ? ' small' : ''}${done ? ' done' : ''}`} style={{ '--bc': t?.color ?? '#777' } as CSSProperties} title={t?.name}>
      <Icon name={t?.icon ?? 'trash-2'} size={small ? 16 : 22} />
    </span>
  );
}

export default function Waste() {
  const q = useWaste(84);
  const [tab, setTab] = useState<'next' | 'types'>('next');
  const hidden = useHidden();
  return (
    <>
      <PageHead
        title="Müllkalender"
        tabs={
          (!hidden('waste.types') || tab === 'types') && (
            <Segmented
              value={tab}
              onChange={setTab}
              options={[
                { value: 'next', label: 'Termine' },
                { value: 'types', label: 'Müllarten' },
              ]}
            />
          )
        }
      />
      {q.isLoading && <Skeleton rows={5} />}
      {q.data && (tab === 'next' ? <Upcoming data={q.data} onSetup={() => setTab('types')} /> : <Types data={q.data} />)}
    </>
  );
}

function Upcoming({ data, onSetup }: { data: WasteData; onSetup: () => void }) {
  const [exc, setExc] = useState<Pick | null>(null);
  const [extra, setExtra] = useState(false);
  const t0 = today();
  const typeOf = (id: string) => data.types.find((t) => t.id === id);
  const byDate = useMemo(() => {
    const m = new Map<string, Pick[]>();
    for (const p of data.pickups) m.set(p.date, [...(m.get(p.date) ?? []), p]);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [data.pickups]);

  if (!data.types.length)
    return (
      <Empty icon="trash-2" title="Noch keine Müllarten" action={<Button variant="primary" onClick={onSetup}>Einrichten</Button>}>
        Müllarten anlegen oder Abfuhrkalender importieren.
      </Empty>
    );

  const next = byDate.find(([d]) => d >= t0);
  return (
    <div className="col" style={{ gap: 14 }}>
      {next && (
        <div className="card tinted">
          <div className="small muted strong">Nächste Abholung</div>
          <h2 style={{ fontSize: '1.6rem', margin: '4px 0 12px' }}>{dayLabel(next[0], { weekday: true })}</h2>
          <div className="col">
            {next[1].map((p) => (
              <PickRow key={p.typeId + p.date} p={p} type={typeOf(p.typeId)} big onMenu={() => setExc(p)} />
            ))}
          </div>
        </div>
      )}
      <h2 className="section-title" style={{ margin: '8px 4px 0' }}>
        Demnächst
      </h2>
      <div className="card" style={{ padding: '4px 12px' }}>
        <div className="list">
          {byDate
            .filter(([d]) => !next || d !== next[0])
            .map(([d, ps]) => (
              <div key={d} className="list-item" style={{ alignItems: 'flex-start' }}>
                <div style={{ width: 92 }} className="small">
                  <div className="strong">{dayLabel(d)}</div>
                  <div className="muted tiny">{new Date(`${d}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long' })}</div>
                </div>
                <div className="grow col" style={{ gap: 6 }}>
                  {ps.map((p) => (
                    <PickRow key={p.typeId} p={p} type={typeOf(p.typeId)} onMenu={() => setExc(p)} />
                  ))}
                </div>
              </div>
            ))}
        </div>
      </div>
      {exc && <ExceptionSheet p={exc} type={typeOf(exc.typeId)} onClose={() => setExc(null)} />}
      <Fab label="Sondertermin" onClick={() => setExtra(true)} />
      {extra && <ExtraSheet types={data.types} onClose={() => setExtra(false)} />}
    </div>
  );
}

function PickRow({ p, type, big, onMenu }: { p: Pick; type?: WasteTypeFull; big?: boolean; onMenu: () => void }) {
  const { person, members } = useSession();
  const resp = p.responsible === 'both' && members.length === 2 ? 'both' : p.responsible ? person(p.responsible) : null;
  const isToday = p.date <= addDays(today(), 1);
  return (
    <div className="row">
      <Bin t={type} small={!big} done={p.done} />
      <div className="grow">
        <div className={`strong${p.done ? ' done-text' : ''}`}>{type?.name}</div>
        {(p.reason || p.note) && (
          <div className="tiny muted">
            {p.reason === 'holiday' && `verschoben wegen ${p.holiday ?? 'Feiertag'}`}
            {p.reason === 'moved' && p.original && `verlegt vom ${fmtDate(p.original, { short: true })}`}
            {p.reason === 'extra' && 'Sondertermin'}
            {p.note ? ` · ${p.note}` : ''}
          </div>
        )}
      </div>
      {resp === 'both' ? <Avatar both={[members[0], members[1]]} size="small" /> : resp ? <Avatar person={resp} size="small" /> : null}
      {isToday && (
        <Button size="small" variant={p.done ? 'ghost' : 'soft'} icon={p.done ? 'check' : undefined} onClick={() => void markWaste(p, !p.done)}>
          {p.done ? 'Draußen' : 'Rausgestellt'}
        </Button>
      )}
      <IconButton icon="more" label="Termin ändern" size="small" onClick={onMenu} />
    </div>
  );
}

function ExceptionSheet({ p, type, onClose }: { p: Pick; type?: WasteTypeFull; onClose: () => void }) {
  const [to, setTo] = useState(addDays(p.date, 1));
  const [note, setNote] = useState('');
  const exc = async (kind: 'skip' | 'move') => {
    const r = await act('POST', '/api/waste/exceptions', { typeId: p.typeId, date: p.original ?? p.date, kind, to: kind === 'move' ? to : null, note: note || null }, { closes: true, topics: ['waste'], label: 'Ausnahme', ok: kind === 'skip' ? 'Termin entfällt' : 'Termin verlegt' });
    if (r.ok) onClose();
  };
  return (
    <Sheet open onClose={onClose} title={`${type?.name ?? 'Abholung'} · ${fmtDate(p.date, { weekday: true, short: true })}`} actions={<ShareButton type="waste" id={`${p.typeId}:${p.date}`} />}>
      <Field label="Notiz (optional)">
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="z. B. laut Amtsblatt" />
      </Field>
      <div className="row wrap">
        <Field label="Verlegen auf" className="grow">
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Button onClick={() => void exc('move')} style={{ alignSelf: 'flex-end' }}>
          Verlegen
        </Button>
      </div>
      <Button variant="danger" onClick={() => void exc('skip')}>
        Fällt aus
      </Button>
    </Sheet>
  );
}

function ExtraSheet({ types, onClose }: { types: WasteTypeFull[]; onClose: () => void }) {
  const [typeId, setTypeId] = useState(types[0]?.id ?? '');
  const [date, setDate] = useState(addDays(today(), 1));
  const [note, setNote] = useState('');
  return (
    <Sheet
      open
      onClose={onClose}
      title="Sondertermin"
      footer={
        <Button
          variant="primary"
          onClick={async () => {
            const r = await act('POST', '/api/waste/exceptions', { typeId, date, kind: 'extra', note: note || null }, { closes: true, topics: ['waste'], label: 'Sondertermin', ok: 'Eingetragen' });
            if (r.ok) onClose();
          }}
        >
          Eintragen
        </Button>
      }
    >
      <Field label="Müllart">
        <select className="select" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Datum">
        <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="Notiz">
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="z. B. Sperrmüll angemeldet" />
      </Field>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Müllarten

function Types({ data }: { data: WasteData }) {
  const { me } = useSession();
  const [edit, setEdit] = useState<WasteTypeFull | 'new' | null>(null);
  const [imp, setImp] = useState(false);
  const shift = me.household.waste.shift;
  const saveShift = (s: Partial<typeof shift>) =>
    void act('PATCH', '/api/settings/household', { waste: { ...me.household.waste, shift: { ...shift, ...s } } }, { topics: ['me', 'waste'], label: 'Feiertage', ok: 'Gespeichert' });
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="card" style={{ padding: '4px 12px' }}>
        <div className="list">
          {data.types.map((t) => {
            const sch = data.schedules.filter((s) => s.typeId === t.id);
            return (
              <div key={t.id} className="list-item click" onClick={() => setEdit(t)}>
                <Bin t={t} small done={!t.active} />
                <div className="grow">
                  <div className="strong">{t.name}</div>
                  <div className="small muted ellipsis">
                    {sch.map((s) => (s.rule ? describeRule(s.rule) : `${s.dates.length} Einzeltermine`)).join(' · ') || 'Keine Termine'}
                  </div>
                </div>
                <Icon name="chevron-right" className="muted" />
              </div>
            );
          })}
        </div>
        {!data.types.length && <Empty icon="trash-2" title="Noch keine Müllarten" />}
      </div>
      <Fab
        label="Hinzufügen"
        actions={[
          { label: 'Abfuhrkalender importieren', icon: 'download', onClick: () => setImp(true) },
          { label: 'Neue Müllart', icon: 'trash-2', onClick: () => setEdit('new') },
        ]}
      />
      <Section title="Feiertage" help="Viele Entsorger verschieben Abholungen nach einem Feiertag um einen Tag – entweder nur am Feiertag selbst oder für den Rest der Woche.">
        <div className="card">
          <ToggleRow label="Abholung nach Feiertagen verschieben" checked={shift.enabled} onChange={(enabled) => saveShift({ enabled })} />
          {shift.enabled && (
            <div className="col" style={{ paddingTop: 8 }}>
              <Field label="Bundesland">
                <select className="select" value={shift.state ?? ''} onChange={(e) => saveShift({ state: e.target.value || null })}>
                  <option value="">Nur bundesweite Feiertage</option>
                  {Object.entries(STATES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </Field>
              <Segmented
                full
                value={shift.mode}
                onChange={(mode) => saveShift({ mode })}
                options={[
                  { value: 'week', label: 'Rest der Woche +1 Tag' },
                  { value: 'day', label: 'Nur der Feiertag' },
                ]}
              />
            </div>
          )}
        </div>
      </Section>
      {edit && <TypeSheet type={edit === 'new' ? null : edit} data={data} onClose={() => setEdit(null)} />}
      {imp && <ImportSheet types={data.types} onClose={() => setImp(false)} />}
    </div>
  );
}

function TypeSheet({ type, data, onClose }: { type: WasteTypeFull | null; data: WasteData; onClose: () => void }) {
  const { members } = useSession();
  const [d, setD] = useState({
    name: type?.name ?? '',
    color: type?.color ?? COLORS[3],
    icon: type?.icon ?? 'trash-2',
    active: type?.active ?? true,
    responsible: type?.responsible ?? { mode: 'none' as const, userId: null, order: [] },
    autoTask: type?.autoTask ?? false,
    reminders: type?.reminders ?? { eve: true, day: false, custom: [] },
  });
  const schedules = type ? data.schedules.filter((s) => s.typeId === type.id) : [];
  const [rule, setRule] = useState<Rule | null>(schedules.find((s) => s.rule)?.rule ?? null);
  const [ruleStart, setRuleStart] = useState(schedules.find((s) => s.rule)?.rule?.start ?? today());
  const dateSched = schedules.find((s) => !s.rule);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      let id = type?.id;
      const body = { ...d, name: d.name.trim() };
      if (type) {
        const r = await act('PATCH', `/api/waste/types/${type.id}`, body, { closes: true, topics: ['waste'], label: 'Müllart' });
        if (!r.ok) return;
      } else {
        const r = await act<{ id: string }>('POST', '/api/waste/types', body, { closes: true, topics: ['waste'], label: 'Müllart' });
        if (!r.ok) return;
        id = r.data.id;
      }
      const ruleSched = schedules.find((s) => s.rule);
      if (rule) {
        const full = { ...rule, start: ruleStart };
        if (ruleSched) await act('PUT', `/api/waste/schedules/${ruleSched.id}`, { typeId: id, rule: full, dates: ruleSched.dates }, { topics: ['waste'], label: 'Rhythmus' });
        else await act('POST', '/api/waste/schedules', { typeId: id, rule: full, dates: [] }, { topics: ['waste'], label: 'Rhythmus' });
      } else if (ruleSched) {
        await act('DELETE', `/api/waste/schedules/${ruleSched.id}`, undefined, { topics: ['waste'], label: 'Rhythmus' });
      }
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={type ? type.name : 'Neue Müllart'}
      footer={
        <>
          {type && (
            <IconButton
              icon="trash-2"
              label="Löschen"
              onClick={async () => {
                if (await confirmDialog({ title: `„${type.name}“ löschen?`, text: 'Alle Termine dieser Müllart werden entfernt.', ok: 'Löschen', danger: true })) {
                  const r = await act('DELETE', `/api/waste/types/${type.id}`, undefined, { closes: true, topics: ['waste'], label: 'Müllart löschen', ok: 'Gelöscht' });
                  if (r.ok) onClose();
                }
              }}
            />
          )}
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" onClick={() => void save()} loading={busy} disabled={!d.name.trim()}>
            Speichern
          </Button>
        </>
      }
    >
      {!type && (
        <div className="chips">
          {WASTE_PRESETS.filter((p) => !data.types.some((t) => t.name === p.name)).map((p) => (
            <button key={p.name} type="button" className="chip" onClick={() => setD({ ...d, name: p.name, color: p.color, icon: p.icon })}>
              <span className="pdot" style={{ '--pc': p.color } as CSSProperties} />
              {p.name}
            </button>
          ))}
        </div>
      )}
      <div className="row">
        <Bin t={d} />
        <input className="input grow" value={d.name} placeholder="Name" onChange={(e) => setD({ ...d, name: e.target.value })} />
      </div>
      <Field label="Farbe">
        <Swatches value={d.color} colors={['#5b6472', '#6b8e3a', '#3d74c5', '#e0b000', '#2f9e8f', '#9a6b4f', '#3f8f5a', '#c8443a', '#8b6fe0']} onChange={(color) => setD({ ...d, color })} />
      </Field>
      <Field label="Symbol">
        <IconPick value={d.icon} onChange={(icon) => setD({ ...d, icon })} icons={['trash-2', 'leaf', 'newspaper', 'recycle', 'wine', 'sofa', 'trees', 'package', 'shirt', 'zap']} />
      </Field>
      <Field label="Rhythmus" help="Regelmäßige Abholung. Einzeltermine kommen per Import oder als Sondertermin dazu.">
        <input className="input" type="date" value={ruleStart} onChange={(e) => setRuleStart(e.target.value)} aria-label="Erste Abholung" />
        <RuleEditor value={rule} onChange={setRule} start={ruleStart} />
      </Field>
      {dateSched && (
        <div className="row small muted">
          <Icon name="calendar" size={16} /> {dateSched.dates.filter((x) => x >= today()).length} kommende Einzeltermine (Import)
          <span className="spacer" />
          <Button size="small" variant="ghost" onClick={() => void act('DELETE', `/api/waste/schedules/${dateSched.id}`, undefined, { topics: ['waste'], label: 'Einzeltermine löschen', ok: 'Einzeltermine entfernt' })}>
            Entfernen
          </Button>
        </div>
      )}
      <Field label="Wer stellt raus?">
        <Segmented
          full
          value={d.responsible.mode}
          onChange={(mode) => setD({ ...d, responsible: { ...d.responsible, mode, userId: mode === 'fixed' ? (d.responsible.userId ?? members[0]?.id ?? null) : null, order: mode === 'rotate' ? members.map((m) => m.id) : [] } })}
          options={[
            { value: 'none', label: 'Offen' },
            { value: 'fixed', label: 'Fest' },
            { value: 'rotate', label: 'Abwechselnd' },
            { value: 'both', label: 'Beide' },
          ]}
        />
        {d.responsible.mode === 'fixed' && (
          <PersonPicker members={members} value={d.responsible.userId} allowBoth={false} allowNone={false} onChange={(v) => setD({ ...d, responsible: { ...d.responsible, userId: v as string } })} />
        )}
        {d.responsible.mode === 'rotate' && members.length === 2 && (
          <div className="row small">
            Beginnt mit
            <PersonPicker
              members={members}
              value={d.responsible.order[0] ?? members[0].id}
              allowBoth={false}
              allowNone={false}
              onChange={(v) => setD({ ...d, responsible: { ...d.responsible, order: [v as string, ...members.map((m) => m.id).filter((x) => x !== v)] } })}
            />
          </div>
        )}
      </Field>
      <ToggleRow label="Als Aufgabe anlegen" sub="Am Vorabend erscheint „Rausstellen“ bei den Aufgaben" checked={d.autoTask} onChange={(autoTask) => setD({ ...d, autoTask })} />
      <ToggleRow label="Erinnerung am Vorabend" checked={d.reminders.eve} onChange={(eve) => setD({ ...d, reminders: { ...d.reminders, eve } })} />
      <ToggleRow label="Erinnerung am Abholtag" checked={d.reminders.day} onChange={(day) => setD({ ...d, reminders: { ...d.reminders, day } })} />
      {type && <ToggleRow label="Aktiv" checked={d.active} onChange={(active) => setD({ ...d, active })} />}
    </Sheet>
  );
}

interface Preview {
  count: number;
  groups: Array<{ summary: string; count: number; first?: string; typeId: string | null }>;
  entries: Array<{ date: string; summary: string }>;
}

function ImportSheet({ types, onClose }: { types: WasteTypeFull[]; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [prev, setPrev] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string | null>>({});
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const load = async (body: FormData | { url: string }) => {
    setBusy(true);
    try {
      const p = await api<Preview>('POST', '/api/waste/import/preview', body);
      setPrev(p);
      setMapping(Object.fromEntries(p.groups.map((g) => [g.summary, g.typeId ?? (types.length ? null : '__new__')])));
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!prev) return;
    setBusy(true);
    // „Neue Müllart“ gewählt → zuerst anlegen (Farbe/Symbol aus passender Vorlage)
    const final: Record<string, string | null> = {};
    for (const [summary, v] of Object.entries(mapping)) {
      if (v !== '__new__') {
        final[summary] = v;
        continue;
      }
      const low = summary.toLowerCase();
      const preset = WASTE_PRESETS.find((p) => p.keywords.some((k) => low.includes(k)));
      const r = await act<{ id: string }>('POST', '/api/waste/types', { name: (preset?.name ?? summary).slice(0, 40), color: preset?.color ?? '#5b6472', icon: preset?.icon ?? 'trash-2', reminders: { eve: true, day: false, custom: [] } }, { topics: ['waste'], label: 'Müllart' });
      final[summary] = r.ok ? r.data.id : null;
    }
    const r = await act<{ added: number }>('POST', '/api/waste/import/apply', { entries: prev.entries, mapping: final, replaceFuture: replace }, { topics: ['waste'], label: 'Import' });
    setBusy(false);
    if (r.ok) {
      toast(`${r.data.added} Termine übernommen`);
      onClose();
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Abfuhrkalender importieren"
      footer={
        prev ? (
          <Button variant="primary" onClick={() => void apply()} loading={busy} disabled={!Object.values(mapping).some(Boolean)}>
            Übernehmen
          </Button>
        ) : undefined
      }
    >
      {!prev ? (
        <>
          <Field label="Link zum Kalender (.ics)" help="Die meisten Entsorger bieten einen Kalender-Download oder ein Abo (ICS/iCal) an. Link hier einfügen oder Datei auswählen.">
            <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" inputMode="url" />
          </Field>
          <div className="row wrap">
            <Button variant="primary" disabled={!/^https?:\/\//.test(url)} loading={busy} onClick={() => void load({ url })}>
              Laden
            </Button>
            <input
              ref={file}
              type="file"
              accept=".ics,text/calendar"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const fd = new FormData();
                fd.append('file', f);
                void load(fd);
              }}
            />
            <Button icon="upload" onClick={() => file.current?.click()}>
              Datei wählen
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="small muted">{prev.count} Termine gefunden. Bitte zuordnen:</div>
          <div className="list">
            {prev.groups.map((g) => (
              <div key={g.summary} className="list-item" style={{ flexWrap: 'wrap' }}>
                <div className="grow">
                  <div className="strong">{g.summary}</div>
                  <div className="tiny muted">
                    {g.count} Termine{g.first ? ` · ab ${fmtDate(g.first, { short: true })}` : ''}
                  </div>
                </div>
                <select className="select" style={{ width: 'auto', minWidth: 160 }} value={mapping[g.summary] ?? ''} onChange={(e) => setMapping({ ...mapping, [g.summary]: e.target.value || null })}>
                  <option value="">Nicht übernehmen</option>
                  <option value="__new__">Als neue Müllart</option>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          <ToggleRow label="Bisherigen Rhythmus ersetzen" sub="Regelmäßige Termine der zugeordneten Müllarten entfernen" checked={replace} onChange={setReplace} />
        </>
      )}
    </Sheet>
  );
}
