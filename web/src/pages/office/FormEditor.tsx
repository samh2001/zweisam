/** Formular-Editor: eigene Formulartypen, Felder, Status/Stempel, Erinnerungsregel. Änderungen erzeugen neue Versionen. */
import { useEffect, useState, type CSSProperties } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { FormType } from '@shared/types';
import { FIELD_TYPES, STATUS_COLORS, BUILTIN_FORMS, validateFormDef, type FieldDef, type FieldType, type FormDef, type StatusDef, type StatusKind } from '@shared/forms';
import { act } from '../../lib/actions';
import { PageHead } from '../../shell/Shell';
import { Icon, PICKABLE } from '../../ui/icons';
import { Button, COLORS, Empty, Field, IconButton, IconPick, Segmented, Skeleton, Swatches, Toggle, ToggleRow, confirmDialog } from '../../ui/kit';
import { useForms } from './Office';

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 30) || 'feld';

export default function FormEditor() {
  const { id } = useParams();
  const forms = useForms();
  const nav = useNavigate();
  if (forms.isLoading) return <Skeleton rows={5} />;
  if (!id) {
    return (
      <>
        <PageHead
          back="/buero"
          title="Formulare"
          actions={
            <Button variant="primary" icon="plus" onClick={() => nav('/buero/formulare/neu')}>
              Neues Formular
            </Button>
          }
        />
        <div className="col" style={{ gap: 10 }}>
          {(forms.data ?? []).map((f) => (
            <div key={f.id} className="case-card" style={{ '--fc': f.def.color } as CSSProperties} onClick={() => nav(`/buero/formulare/${f.id}`)}>
              <span className="form-ico">
                <Icon name={f.def.icon} size={22} />
              </span>
              <div className="grow">
                <div className="strong">{f.def.name}</div>
                <div className="small muted">
                  Version {f.version} · {f.caseCount} Vorgänge{f.key ? ' · Vorlage' : ''}
                </div>
              </div>
              <div onClick={(e) => e.stopPropagation()}>
                <Toggle checked={f.active} label="Aktiv" onChange={(active) => void act('POST', `/api/forms/${f.id}/active`, { active }, { topics: ['forms'], label: 'Formular', ok: active ? 'Aktiviert' : 'Deaktiviert' })} />
              </div>
            </div>
          ))}
        </div>
      </>
    );
  }
  const existing = id === 'neu' ? null : (forms.data ?? []).find((f) => f.id === id);
  if (id !== 'neu' && !existing) return <Empty icon="file-pen-line" title="Formular nicht gefunden" />;
  return <Editor key={id} type={existing ?? null} />;
}

function blank(): FormDef {
  const b = BUILTIN_FORMS.custom;
  return { ...structuredClone(b), name: '', description: '' };
}

function Editor({ type }: { type: FormType | null }) {
  const nav = useNavigate();
  const [d, setD] = useState<FormDef>(() => (type ? structuredClone(type.def) : blank()));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setErr(validateFormDef(d)), [d]);
  const set = (p: Partial<FormDef>) => setD((x) => ({ ...x, ...p }));
  const setField = (i: number, p: Partial<FieldDef>) => set({ fields: d.fields.map((f, j) => (j === i ? { ...f, ...p } : f)) });
  const setStatus = (i: number, p: Partial<StatusDef>) => set({ statuses: d.statuses.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  const move = <T,>(arr: T[], i: number, dir: -1 | 1) => {
    const n = [...arr];
    const j = i + dir;
    if (j < 0 || j >= n.length) return n;
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  };
  const uniqueId = (base: string, taken: string[]) => {
    let id = slug(base);
    let k = 2;
    while (taken.includes(id)) id = `${slug(base)}_${k++}`;
    return id;
  };

  const save = async () => {
    if (err) return;
    setBusy(true);
    const def: FormDef = { ...d, fields: d.fields.map((f) => (f.options ? { ...f, options: [...new Set(f.options.map((o) => o.trim()).filter(Boolean))] } : f)) };
    const r = type
      ? await act('PUT', `/api/forms/${type.id}`, { def, baseVersion: type.version }, { topics: ['forms'], label: 'Formular', ok: `Gespeichert (Version ${type.version + 1})` })
      : await act<FormType>('POST', '/api/forms', { def }, { topics: ['forms'], label: 'Formular', ok: 'Formular angelegt' });
    setBusy(false);
    if (r.ok) nav('/buero/formulare');
  };

  return (
    <>
      <PageHead
        back="/buero/formulare"
        title={type ? d.name || 'Formular' : 'Neues Formular'}
        sub={type ? `Version ${type.version} – Speichern erzeugt eine neue Version, bestehende Vorgänge behalten ihre Version` : undefined}
        actions={
          <Button variant="primary" onClick={() => void save()} loading={busy} disabled={!!err}>
            Speichern
          </Button>
        }
      />
      <div className="col" style={{ gap: 16, maxWidth: 760 }}>
        {err && <div className="badge warn" style={{ justifySelf: 'start' }}>{err}</div>}
        <div className="card col">
          <div className="row">
            <span className="form-ico" style={{ '--fc': d.color } as CSSProperties}>
              <Icon name={d.icon} size={22} />
            </span>
            <input className="input grow" value={d.name} placeholder="Name, z. B. Urlaubsantrag" onChange={(e) => set({ name: e.target.value })} />
          </div>
          <Field label="Kurzbeschreibung">
            <input className="input" value={d.description ?? ''} onChange={(e) => set({ description: e.target.value })} />
          </Field>
          <Field label="Farbe">
            <Swatches value={d.color} colors={COLORS} onChange={(color) => set({ color })} />
          </Field>
          <details className="more">
            <summary>
              <Icon name="chevron-right" size={16} /> Symbol
            </summary>
            <IconPick value={d.icon} onChange={(icon) => set({ icon })} icons={PICKABLE} />
          </details>
        </div>

        <h2 className="section-title">Felder</h2>
        <div className="col" style={{ gap: 10 }}>
          {d.fields.map((f, i) => (
            <div key={i} className="card col" style={{ gap: 10 }}>
              <div className="row">
                <input className="input grow" value={f.label} placeholder="Beschriftung" onChange={(e) => setField(i, { label: e.target.value })} />
                <IconButton icon="chevron-up" label="Nach oben" size="small" disabled={i === 0} onClick={() => set({ fields: move(d.fields, i, -1) })} />
                <IconButton icon="chevron-down" label="Nach unten" size="small" disabled={i === d.fields.length - 1} onClick={() => set({ fields: move(d.fields, i, 1) })} />
                <IconButton icon="trash-2" label="Feld entfernen" size="small" disabled={d.fields.length < 2} onClick={() => set({ fields: d.fields.filter((_, j) => j !== i) })} />
              </div>
              <div className="row wrap">
                <select className="select" style={{ width: 'auto' }} value={f.type} onChange={(e) => setField(i, { type: e.target.value as FieldType, options: e.target.value === 'select' ? (f.options?.length ? f.options : ['Option 1']) : undefined })}>
                  {Object.entries(FIELD_TYPES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <label className="row small">
                  <Toggle checked={!!f.required} onChange={(required) => setField(i, { required })} label="Pflichtfeld" /> Pflichtfeld
                </label>
                {(f.type === 'text' || f.type === 'textarea') && (
                  <label className="row small">
                    <input type="radio" name="titleField" checked={(d.titleField ?? d.fields.find((x) => x.type === 'text')?.id) === f.id} onChange={() => set({ titleField: f.id })} /> Titel
                  </label>
                )}
                {f.type === 'checkbox' && (
                  <label className="row small">
                    <input type="radio" name="starField" checked={d.starField === f.id} onChange={() => set({ starField: f.id })} onClick={() => d.starField === f.id && set({ starField: null })} /> vergibt Stern
                  </label>
                )}
              </div>
              {f.type === 'select' && (
                <Field label="Optionen (eine pro Zeile)">
                  <textarea className="textarea" style={{ minHeight: 70 }} value={(f.options ?? []).join('\n')} onChange={(e) => setField(i, { options: e.target.value.split('\n').map((o) => o.trimStart()).slice(0, 30) })} />
                </Field>
              )}
              {(f.type === 'text' || f.type === 'textarea' || f.type === 'number') && (
                <input className="input" value={f.placeholder ?? ''} placeholder="Platzhalter (optional)" onChange={(e) => setField(i, { placeholder: e.target.value || undefined })} />
              )}
            </div>
          ))}
          <Button icon="plus" onClick={() => set({ fields: [...d.fields, { id: uniqueId('feld', d.fields.map((f) => f.id)), label: '', type: 'text' }] })} disabled={d.fields.length >= 30}>
            Feld hinzufügen
          </Button>
        </div>

        <h2 className="section-title">Status &amp; Stempel</h2>
        <div className="card col" style={{ gap: 10 }}>
          {d.statuses.map((s, i) => (
            <div key={i} className="row wrap" style={{ borderLeft: `4px solid ${s.color}`, paddingLeft: 10 }}>
              <input className="input" style={{ flex: '1 1 140px' }} value={s.label} placeholder="Status" onChange={(e) => setStatus(i, { label: e.target.value })} />
              <select className="select" style={{ width: 'auto' }} value={s.kind} onChange={(e) => setStatus(i, { kind: e.target.value as StatusKind })}>
                <option value="open">offen</option>
                <option value="progress">in Arbeit</option>
                <option value="closed">abgeschlossen</option>
              </select>
              {s.kind === 'closed' && <input className="input" style={{ width: 140 }} value={s.stamp ?? ''} placeholder="Stempeltext" onChange={(e) => setStatus(i, { stamp: e.target.value.toUpperCase().slice(0, 20) || null })} />}
              <select className="select" style={{ width: 'auto' }} value={s.color} onChange={(e) => setStatus(i, { color: e.target.value })} aria-label="Farbe">
                {Object.entries({ Blau: STATUS_COLORS.open, Orange: STATUS_COLORS.progress, Grün: STATUS_COLORS.ok, Rot: STATUS_COLORS.no, Lila: STATUS_COLORS.info }).map(([k, v]) => (
                  <option key={k} value={v}>
                    {k}
                  </option>
                ))}
              </select>
              <IconButton icon="trash-2" label="Status entfernen" size="small" disabled={d.statuses.length <= 2} onClick={() => set({ statuses: d.statuses.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <Button icon="plus" size="small" onClick={() => set({ statuses: [...d.statuses, { key: uniqueId('status', d.statuses.map((s) => s.key)), label: '', kind: 'progress', color: STATUS_COLORS.info, stamp: null }] })} disabled={d.statuses.length >= 12}>
            Status hinzufügen
          </Button>
        </div>

        <h2 className="section-title">Ablauf</h2>
        <div className="card col">
          <Field label="Zuständig nach Einreichung">
            <Segmented
              full
              value={d.defaultAssignee}
              onChange={(defaultAssignee) => set({ defaultAssignee })}
              options={[
                { value: 'recipient', label: 'Empfänger' },
                { value: 'creator', label: 'Absender' },
                { value: 'none', label: 'Niemand' },
              ]}
            />
          </Field>
          <Field label="Frist (Tage nach Einreichung)">
            <input className="input" type="number" min={0} max={365} value={d.deadlineDays ?? ''} placeholder="keine" onChange={(e) => set({ deadlineDays: e.target.value ? Math.max(0, Number(e.target.value)) : null })} />
          </Field>
          <ToggleRow label="Erinnern, solange offen" checked={d.reminder.enabled} onChange={(enabled) => set({ reminder: { ...d.reminder, enabled } })} help="Erinnert die zuständige Person, bis der Vorgang abgeschlossen ist – höchstens so oft wie angegeben." />
          {d.reminder.enabled && (
            <div className="grid-3">
              <Field label="Erste nach (h)">
                <input className="input" type="number" min={1} value={d.reminder.firstAfterHours} onChange={(e) => set({ reminder: { ...d.reminder, firstAfterHours: Math.max(1, Number(e.target.value) || 1) } })} />
              </Field>
              <Field label="Dann alle (h)">
                <input className="input" type="number" min={1} value={d.reminder.intervalHours} onChange={(e) => set({ reminder: { ...d.reminder, intervalHours: Math.max(1, Number(e.target.value) || 1) } })} />
              </Field>
              <Field label="Höchstens">
                <input className="input" type="number" min={1} max={50} value={d.reminder.maxCount} onChange={(e) => set({ reminder: { ...d.reminder, maxCount: Math.max(1, Number(e.target.value) || 1) } })} />
              </Field>
            </div>
          )}
        </div>
        {type && !type.key && type.caseCount === 0 && (
          <Button
            variant="danger"
            icon="trash-2"
            onClick={async () => {
              if (!(await confirmDialog({ title: 'Formular löschen?', ok: 'Löschen', danger: true }))) return;
              const r = await act('DELETE', `/api/forms/${type.id}`, undefined, { topics: ['forms'], label: 'Formular löschen', ok: 'Gelöscht' });
              if (r.ok) nav('/buero/formulare');
            }}
          >
            Formular löschen
          </Button>
        )}
      </div>
    </>
  );
}
