/** Gute Nudel Board: Sterne für die andere Person, Gründe, Monatsziel, Korrektur mit Verlauf. */
import { useMemo, useState, type CSSProperties } from 'react';
import type { Person, Star } from '@shared/types';
import { MONTHS_LONG, addMonths, startOfMonth, endOfMonth, parseDate } from '@shared/dates';
import { act } from '../../lib/actions';
import { uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { today, when } from '../../lib/format';
import { PageHead } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Avatar, Button, Chips, Field, IconButton, Progress, Sheet, Skeleton } from '../../ui/kit';

export interface StarData {
  stars: Star[];
  totals: Record<string, number>;
}
export function useStars(from?: string, to?: string) {
  return useApi<StarData>(['stars', from ?? 'all', to ?? ''], from ? `/api/stars?from=${from}&to=${to}` : '/api/stars');
}

const STAR_FILL: Record<string, [string, string]> = {
  gold: ['#f6c343', '#d49a12'],
  rose: ['#f29bb5', '#c9577b'],
  silver: ['#d9dee6', '#9aa3b0'],
  rainbow: ['url(#rainbow)', '#b07ad9'],
};

export function StarIcon({ size = 34, color = 'gold', className, onClick, title }: { size?: number; color?: string; className?: string; onClick?: () => void; title?: string }) {
  const [fill, stroke] = STAR_FILL[color] ?? STAR_FILL.gold;
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={className} onClick={onClick} role={onClick ? 'button' : 'img'} aria-label={title ?? 'Stern'}>
      {color === 'rainbow' && (
        <defs>
          <linearGradient id="rainbow" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ff6b6b" />
            <stop offset="0.35" stopColor="#ffd93d" />
            <stop offset="0.65" stopColor="#6bcB77" />
            <stop offset="1" stopColor="#4d96ff" />
          </linearGradient>
        </defs>
      )}
      <path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" fill={fill} stroke={stroke} strokeWidth="1" strokeLinejoin="round" />
    </svg>
  );
}

export default function Stars() {
  const { me, members, acting, isWall } = useSession();
  const [month, setMonth] = useState(startOfMonth(today()));
  const q = useStars(month, endOfMonth(month));
  const all = useStars();
  const [give, setGive] = useState<Person | null>(null);
  const [detail, setDetail] = useState<Star | null>(null);
  const s = me.household.stars;
  const p = parseDate(month);
  const newest = useMemo(() => (q.data?.stars ?? []).filter((x) => Date.now() - Date.parse(x.givenAt) < 8000).map((x) => x.id), [q.data]);

  return (
    <>
      <PageHead
        title="Gute Nudel Board"
        actions={
          !isWall && members.length === 2 ? (
            <Button variant="primary" icon="star" onClick={() => setGive(members.find((m) => m.id !== acting) ?? null)}>
              Stern geben
            </Button>
          ) : undefined
        }
      />
      <div className="row" style={{ marginBottom: 10 }}>
        <IconButton icon="chevron-left" label="Voriger Monat" onClick={() => setMonth(addMonths(month, -1))} />
        <div className="grow strong" style={{ textAlign: 'center' }}>
          {MONTHS_LONG[p.m - 1]} {p.y}
        </div>
        <IconButton icon="chevron-right" label="Nächster Monat" disabled={month >= startOfMonth(today())} onClick={() => setMonth(addMonths(month, 1))} />
      </div>
      {q.isLoading && <Skeleton rows={4} />}
      {q.data && (
        <div className={`board ${s.boardStyle}`}>
          <div className="grid-2" style={{ gap: 20 }}>
            {members.map((m) => {
              const mine = q.data.stars.filter((x) => x.toUser === m.id);
              const valid = mine.filter((x) => !x.revokedAt);
              return (
                <div key={m.id} className="star-col">
                  <div className="row">
                    <Avatar person={m} size="big" />
                    <div className="grow">
                      <div className="strong" style={{ fontSize: '1.1rem' }}>
                        {m.name}
                      </div>
                      <div className="small" style={{ opacity: 0.8 }}>
                        insgesamt {all.data?.totals[m.id] ?? 0}
                      </div>
                    </div>
                    <div className="star-total">{valid.length}</div>
                  </div>
                  {s.monthlyGoal ? (
                    <div className="col" style={{ gap: 4 }}>
                      <Progress value={valid.length} max={s.monthlyGoal} color={m.color} />
                      <div className="tiny" style={{ opacity: 0.85 }}>
                        {valid.length >= s.monthlyGoal ? 'Monatsziel erreicht! 🎉' : `noch ${s.monthlyGoal - valid.length} bis zum Monatsziel`}
                      </div>
                    </div>
                  ) : null}
                  <div className="star-grid">
                    {mine.map((x) => (
                      <StarIcon key={x.id} color={s.starColor} className={`star${x.revokedAt ? ' revoked' : ''}${newest.includes(x.id) ? ' new' : ''}`} onClick={() => setDetail(x)} title={x.reason ?? 'Stern'} />
                    ))}
                  </div>
                  {(isWall || acting !== m.id) && members.length === 2 && (
                    <Button className="star-give" icon="star" onClick={() => setGive(m)}>
                      Stern für {m.name.split(' ')[0]}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          {q.data.stars.some((x) => x.reason || x.message) && (
            <div className="star-notes">
              {q.data.stars
                .filter((x) => !x.revokedAt && (x.reason || x.message))
                .slice(0, 8)
                .map((x, i) => (
                  <div key={x.id} className="note-paper" style={{ '--rot': `${(i % 3) - 1.2}deg` } as CSSProperties} onClick={() => setDetail(x)}>
                    <div className="strong">{x.reason}</div>
                    {x.message && <div>{x.message}</div>}
                    <div className="tiny" style={{ opacity: 0.7, marginTop: 4 }}>
                      für {members.find((m) => m.id === x.toUser)?.name} · {when(x.givenAt)}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
      {give && <GiveSheet to={give} onClose={() => setGive(null)} />}
      {detail && <StarDetail star={detail} onClose={() => setDetail(null)} />}
    </>
  );
}

export function GiveSheet({ to, onClose }: { to: Person; onClose: () => void }) {
  const { me } = useSession();
  const [reason, setReason] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const give = async () => {
    setBusy(true);
    const r = await act('POST', '/api/stars', { id: uuid(), to: to.id, reason: (custom.trim() || reason) ?? null, message: message.trim() || null }, { topics: ['stars'], label: `Stern für ${to.name}`, queue: true });
    setBusy(false);
    if (r.ok || r.queued) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Stern für ${to.name}`}
      footer={
        <Button variant="primary" size="big" block icon="star" onClick={() => void give()} loading={busy}>
          Stern geben
        </Button>
      }
    >
      <div className="center">
        <StarIcon size={72} color={me.household.stars.starColor} className="star new" />
      </div>
      <Field label="Wofür?">
        <Chips value={reason} onChange={(r) => setReason(reason === r ? null : r)} options={me.household.stars.quickReasons.map((r) => ({ value: r, label: r }))} />
        <input className="input" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Oder eigener Grund" maxLength={120} />
      </Field>
      <Field label="Nachricht (optional)">
        <textarea className="textarea" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={500} placeholder="Danke, dass du …" />
      </Field>
    </Sheet>
  );
}

function StarDetail({ star, onClose }: { star: Star; onClose: () => void }) {
  const { person } = useSession();
  const [note, setNote] = useState('');
  const from = person(star.fromUser);
  const to = person(star.toUser);
  return (
    <Sheet open onClose={onClose} title={star.reason ?? 'Stern'}>
      <div className="row">
        <Avatar person={from} />
        <Icon name="chevron-right" className="muted" />
        <Avatar person={to} />
        <div className="small muted">
          {from?.name ?? 'Automatisch'} → {to?.name} · {when(star.givenAt)}
          {star.source?.startsWith('case:') && ' · aus Lob-Formular'}
        </div>
      </div>
      {star.message && <p className="note-paper">{star.message}</p>}
      {star.revokedAt ? (
        <>
          <div className="badge warn">Korrigiert {when(star.revokedAt)}{star.revokeNote ? `: ${star.revokeNote}` : ''}</div>
          <Button onClick={() => void act('POST', `/api/stars/${star.id}/restore`, {}, { topics: ['stars'], label: 'Stern wiederherstellen', ok: 'Wiederhergestellt' }).then(onClose)}>Wiederherstellen</Button>
        </>
      ) : (
        <details className="more">
          <summary>
            <Icon name="chevron-right" size={16} /> Versehentlich vergeben?
          </summary>
          <div className="col">
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Grund der Korrektur (optional)" />
            <Button variant="danger" onClick={() => void act('POST', `/api/stars/${star.id}/revoke`, { note: note || null }, { topics: ['stars'], label: 'Stern korrigieren', ok: 'Korrigiert' }).then((r) => r.ok && onClose())}>
              Stern zurücknehmen
            </Button>
          </div>
        </details>
      )}
    </Sheet>
  );
}
