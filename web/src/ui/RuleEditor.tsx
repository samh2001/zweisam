/** Wiederholung bearbeiten (täglich/wöchentlich/monatlich/jährlich, Intervall, Wochentage, Ende). */
import type { Rule, Freq } from '@shared/recurrence';
import { describeRule } from '@shared/recurrence';
import { WEEKDAYS_SHORT, isoWeekday, parseDate } from '@shared/dates';
import { Field, Segmented } from './kit';

export function RuleEditor({ value, onChange, start }: { value: Rule | null; onChange: (r: Rule | null) => void; start: string }) {
  const r = value;
  const set = (p: Partial<Rule>) => onChange({ ...(r ?? { freq: 'week', interval: 1, start }), ...p, start: p.start ?? r?.start ?? start });
  const freqLabel: Record<Freq, [string, string]> = { day: ['Tag', 'Tage'], week: ['Woche', 'Wochen'], month: ['Monat', 'Monate'], year: ['Jahr', 'Jahre'] };
  const wd = isoWeekday(start);
  const dom = parseDate(start).d;
  const nth = Math.ceil(dom / 7);
  const endMode = r?.until ? 'until' : r?.count ? 'count' : 'never';
  return (
    <div className="col">
      <Segmented<'none' | Freq>
        full
        value={r ? r.freq : 'none'}
        onChange={(f) => (f === 'none' ? onChange(null) : set({ freq: f, weekdays: f === 'week' ? (r?.weekdays?.length ? r.weekdays : [wd]) : undefined, monthMode: f === 'month' ? 'day' : undefined }))}
        options={[
          { value: 'none', label: 'Einmalig' },
          { value: 'day', label: 'Täglich' },
          { value: 'week', label: 'Wöchentl.' },
          { value: 'month', label: 'Monatl.' },
          { value: 'year', label: 'Jährlich' },
        ]}
      />
      {r && (
        <>
          <div className="row wrap">
            <span className="small strong">alle</span>
            <input className="input" type="number" min={1} max={99} value={r.interval} style={{ width: 80 }} onChange={(e) => set({ interval: Math.max(1, Math.min(99, Number(e.target.value) || 1)) })} />
            <span className="small strong">{r.interval === 1 ? freqLabel[r.freq][0] : freqLabel[r.freq][1]}</span>
          </div>
          {r.freq === 'week' && (
            <div className="chips">
              {WEEKDAYS_SHORT.map((d, i) => {
                const on = (r.weekdays ?? [wd]).includes(i + 1);
                return (
                  <button
                    key={d}
                    type="button"
                    className="chip"
                    aria-pressed={on}
                    onClick={() => {
                      const cur = new Set(r.weekdays ?? [wd]);
                      if (on) cur.delete(i + 1);
                      else cur.add(i + 1);
                      if (cur.size) set({ weekdays: [...cur].sort() });
                    }}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          )}
          {r.freq === 'month' && (
            <Segmented
              value={r.monthMode ?? 'day'}
              onChange={(m) => set({ monthMode: m, nth: m === 'nth' ? (nth > 4 ? -1 : nth) : undefined, nthWeekday: m === 'nth' ? wd : undefined })}
              options={[
                { value: 'day', label: `am ${dom}.` },
                { value: 'nth', label: `am ${nth > 4 ? 'letzten' : `${nth}.`} ${WEEKDAYS_SHORT[wd - 1]}` },
              ]}
            />
          )}
          <Field label="Ende">
            <div className="row wrap">
              <Segmented
                value={endMode}
                onChange={(m) => set({ until: m === 'until' ? (r.until ?? start) : null, count: m === 'count' ? (r.count ?? 10) : null })}
                options={[
                  { value: 'never', label: 'Nie' },
                  { value: 'until', label: 'Am' },
                  { value: 'count', label: 'Nach' },
                ]}
              />
              {endMode === 'until' && <input className="input" type="date" value={r.until ?? ''} min={start} style={{ width: 180 }} onChange={(e) => set({ until: e.target.value || null })} />}
              {endMode === 'count' && (
                <div className="row">
                  <input className="input" type="number" min={1} max={999} value={r.count ?? 10} style={{ width: 90 }} onChange={(e) => set({ count: Math.max(1, Number(e.target.value) || 1) })} />
                  <span className="small">Mal</span>
                </div>
              )}
            </div>
          </Field>
          <div className="small muted">{describeRule({ ...r, start })}</div>
        </>
      )}
    </div>
  );
}
