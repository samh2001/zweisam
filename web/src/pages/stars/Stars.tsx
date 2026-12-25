/** Gute Nudel Board: Sterne als Sticker je Person, antippen zeigt den Grund, „Stern abkratzen“ nimmt einen zurück. */
import { useNewParam } from '../../lib/deeplink';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Person, Star } from '@shared/types';
import { MONTHS_LONG, addMonths, startOfMonth, endOfMonth, parseDate } from '@shared/dates';
import { act } from '../../lib/actions';
import { uuid } from '../../lib/api';
import { qc, useApi } from '../../lib/query';
import { burst, buzz, sfx } from '../../lib/fx';
import { useSession } from '../../lib/session';
import { today, when } from '../../lib/format';
import { PageHead } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Avatar, Button, Chips, Field, IconButton, Popover, Sheet, Skeleton, useLongPress } from '../../ui/kit';
import { sortMilestones, type StarMilestone } from '@shared/settings';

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

/** Fester „Zufall“ je Stern: leicht versetzt und gedreht wie von Hand aufgeklebt */
function jitter(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  const r = (n: number) => ((h >>> n) & 255) / 255;
  return { x: (r(0) - 0.5) * 10, y: (r(8) - 0.5) * 12, rot: (r(16) - 0.5) * 44, s: 0.9 + r(24) * 0.22 };
}

export default function Stars() {
  const { me, members, acting, isWall } = useSession();
  const [month, setMonth] = useState(startOfMonth(today()));
  const key = ['stars', month, endOfMonth(month)];
  const q = useStars(month, endOfMonth(month));
  const [give, setGive] = useState<Person | null | 'pick'>(null);
  const [tip, setTip] = useState<{ star: Star; el: HTMLElement } | null>(null);
  const [detail, setDetail] = useState<Star | null>(null);
  const [scrapeMode, setScrapeMode] = useState(false);
  const [scraping, setScraping] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ star: Star; el: HTMLElement } | null>(null);
  const [edit, setEdit] = useState<Star | null>(null);
  const [mark, setMark] = useState<{ m: StarMilestone; el: HTMLElement } | null>(null);
  const s = me.household.stars;
  const milestones = sortMilestones(s.milestones ?? []);
  const total = s.milestoneScope === 'total' && milestones.length > 0;
  const all = useApi<StarData>(['stars', 'all', ''], total ? '/api/stars' : null);
  /** Sterne je Person vor diesem Monat (nur wenn insgesamt gezählt wird) */
  const before = (uid: string) => (total ? (all.data?.stars ?? []).filter((x) => !x.revokedAt && x.toUser === uid && x.date < month).length : 0);
  const p = parseDate(month);
  const isNow = month >= startOfMonth(today());
  const seen = useRef<Set<string> | null>(null);
  const valid = (q.data?.stars ?? []).filter((x) => !x.revokedAt);
  const revoked = (q.data?.stars ?? []).filter((x) => x.revokedAt);

  // Neu aufgetauchte Sterne (eben vergeben oder live vom anderen Handy) kleben sichtbar auf
  const fresh = useMemo(() => {
    const ids = new Set(valid.map((x) => x.id));
    if (!q.data) return new Set<string>();
    const prev = seen.current;
    seen.current = ids;
    if (!prev) return new Set((q.data.stars ?? []).filter((x) => Date.now() - Date.parse(x.givenAt) < 8000).map((x) => x.id));
    return new Set([...ids].filter((id) => !prev.has(id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data]);
  useEffect(() => {
    if (fresh.size) setTimeout(() => sfx.sticker(), 380);
  }, [fresh]);

  const scrape = (star: Star, el: HTMLElement) => {
    if (scraping) return;
    setScraping(star.id);
    sfx.scrape();
    buzz(30);
    setTimeout(() => burst('crumbs', el, 14), 520);
    setTimeout(() => {
      qc.setQueryData<StarData>(key, (old) => (old ? { ...old, stars: old.stars.map((x) => (x.id === star.id ? { ...x, revokedAt: new Date().toISOString() } : x)) } : old));
      setScraping(null);
      setScrapeMode(false);
      void act('POST', `/api/stars/${star.id}/revoke`, { note: null }, {
        topics: ['stars'],
        label: 'Stern abkratzen',
        ok: 'Stern abgekratzt',
        undo: () => void act('POST', `/api/stars/${star.id}/restore`, {}, { topics: ['stars'], label: 'Stern zurückkleben', ok: 'Wieder aufgeklebt' }),
      });
    }, 1050);
  };

  const canGive = members.length === 2;
  const startGive = () => {
    if (!isWall && acting) setGive(members.find((m) => m.id !== acting) ?? null);
    else setGive('pick');
  };
  useNewParam(() => canGive && startGive());

  return (
    <>
      <PageHead title="Gute Nudel Board" />
      <div className="month-nav">
        <IconButton icon="chevron-left" label="Voriger Monat" onClick={() => setMonth(addMonths(month, -1))} />
        <div className="grow strong">
          {MONTHS_LONG[p.m - 1]} {p.y}
        </div>
        <IconButton icon="chevron-right" label="Nächster Monat" disabled={isNow} onClick={() => setMonth(addMonths(month, 1))} />
      </div>
      {q.isLoading && <Skeleton rows={4} />}
      {q.data && (
        <div className={`nb-board ${s.boardStyle}${scrapeMode ? ' scraping' : ''}`}>
          {members.map((m) => {
            const mine = valid.filter((x) => x.toUser === m.id).sort((a, b) => a.givenAt.localeCompare(b.givenAt));
            const goal = s.monthlyGoal && mine.length >= s.monthlyGoal;
            const off = before(m.id);
            const count = off + mine.length;
            const next = milestones.find((x) => x.at > count);
            return (
              <div key={m.id} className="nb-row" style={{ '--pc': m.color } as CSSProperties}>
                <button type="button" className="nb-name" disabled={!canGive || (!isWall && acting === m.id)} onClick={() => setGive(m)} aria-label={`Stern für ${m.name}`}>
                  <Avatar person={m} />
                  <span className="nb-n">{m.name.split(' ')[0]}</span>
                  {goal ? <span className="nb-goal">Ziel erreicht</span> : null}
                </button>
                <div className="nb-stars" aria-label={`Sterne für ${m.name}`}>
                  {!mine.length && <span className="nb-empty">noch keine Sterne</span>}
                  {mine.map((x, i) => {
                    const hit = milestones.find((ms) => ms.at === off + i + 1);
                    return (
                      <StarSticker
                        key={x.id}
                        star={x}
                        i={i}
                        color={s.starColor}
                        fresh={fresh.has(x.id)}
                        scraping={scraping === x.id}
                        onTap={(el) => {
                          if (scrapeMode) scrape(x, el);
                          else setTip(tip?.star.id === x.id ? null : { star: x, el });
                        }}
                        onLong={(el) => {
                          if (!scrapeMode) setMenu({ star: x, el });
                        }}
                        after={
                          hit ? (
                            <button type="button" className="nb-mark on" aria-label={`${hit.at} Sterne: ${hit.label}`} onClick={(e) => setMark({ m: hit, el: e.currentTarget })}>
                              <Icon name="gift" size={15} />
                              <span className="num">{hit.at}</span>
                            </button>
                          ) : null
                        }
                      />
                    );
                  })}
                </div>
                {next && (
                  <button type="button" className="nb-next" onClick={(e) => setMark({ m: next, el: e.currentTarget })}>
                    <Icon name="gift" size={14} />
                    <span className="grow ellipsis">
                      noch <b className="num">{next.at - count}</b> bis {next.label}
                    </span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {q.data && canGive && (
        <div className={`nb-actions${scrapeMode ? ' scraping' : ''}`}>
          {scrapeMode ? (
            <>
              <div className="nb-hint">
                <Icon name="shovel" size={18} /> Welcher Stern soll ab? Antippen.
              </div>
              <Button onClick={() => setScrapeMode(false)}>Abbrechen</Button>
            </>
          ) : (
            <>
              {isNow && (
                <Button variant="primary" icon="star" onClick={startGive}>
                  Stern geben
                </Button>
              )}
              <Button variant="soft" icon="shovel" disabled={!valid.length} onClick={() => setScrapeMode(true)}>
                Stern abkratzen
              </Button>
            </>
          )}
        </div>
      )}
      {revoked.length > 0 && (
        <details className="more" style={{ marginTop: 14 }}>
          <summary>
            <Icon name="chevron-right" size={16} /> Abgekratzt ({revoked.length})
          </summary>
          <div className="card" style={{ padding: '2px 12px' }}>
            <div className="list">
              {revoked.map((x) => (
                <div key={x.id} className="list-item click" onClick={() => setDetail(x)}>
                  <StarIcon size={22} color="silver" />
                  <div className="grow">
                    <div className="strong ellipsis">{x.reason ?? 'Stern'}</div>
                    <div className="small muted">für {members.find((m) => m.id === x.toUser)?.name} · {when(x.givenAt)}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </details>
      )}
      <Popover anchor={tip?.el ?? null} open={!!tip} onClose={() => setTip(null)} width={250}>
        {tip && <StarTip star={tip.star} />}
      </Popover>
      <Popover anchor={mark?.el ?? null} open={!!mark} onClose={() => setMark(null)} width={240}>
        {mark && (
          <div className="nb-tip">
            <div className="strong">
              <Icon name="gift" size={16} /> {mark.m.at} Sterne
            </div>
            <div>{mark.m.label}</div>
          </div>
        )}
      </Popover>
      <Popover anchor={menu?.el ?? null} open={!!menu} onClose={() => setMenu(null)} width={210}>
        {menu && (
          <>
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setEdit(menu.star);
                setMenu(null);
              }}
            >
              <Icon name="pencil" size={18} /> Bearbeiten
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu-item danger"
              onClick={() => {
                const { star, el } = menu;
                setMenu(null);
                scrape(star, el);
              }}
            >
              <Icon name="shovel" size={18} /> Abkratzen
            </button>
          </>
        )}
      </Popover>
      {edit && <EditStarSheet star={edit} onClose={() => setEdit(null)} />}
      {give && <GiveSheet to={give === 'pick' ? null : give} onClose={() => setGive(null)} />}
      {detail && <StarDetail star={detail} onClose={() => setDetail(null)} />}
    </>
  );
}

function StarSticker({
  star,
  i,
  color,
  fresh,
  scraping,
  onTap,
  onLong,
  after,
}: {
  star: Star;
  i: number;
  color: string;
  fresh: boolean;
  scraping: boolean;
  onTap: (el: HTMLElement) => void;
  onLong: (el: HTMLElement) => void;
  after: ReactNode;
}) {
  const j = jitter(star.id);
  const lp = useLongPress(onLong);
  return (
    <>
      <button
        type="button"
        className={`nb-star${fresh ? ' new' : ''}${scraping ? ' off' : ''}`}
        style={{ '--jx': `${j.x}px`, '--jy': `${j.y}px`, '--jr': `${j.rot}deg`, '--js': j.s, '--wd': `${(i % 5) * 0.09}s` } as CSSProperties}
        aria-label={star.reason ? `Stern: ${star.reason}` : 'Stern'}
        {...lp}
        onClick={(e) => onTap(e.currentTarget)}
      >
        <StarIcon size={30} color={color} className="sticker" />
        {scraping && (
          <span className="nb-shovel" aria-hidden="true">
            <Icon name="shovel" size={30} strokeWidth={2.2} />
          </span>
        )}
      </button>
      {after}
    </>
  );
}

function EditStarSheet({ star, onClose }: { star: Star; onClose: () => void }) {
  const { me, person } = useSession();
  const quick = me.household.stars.quickReasons;
  const [reason, setReason] = useState<string | null>(star.reason && quick.includes(star.reason) ? star.reason : null);
  const [custom, setCustom] = useState(star.reason && !quick.includes(star.reason) ? star.reason : '');
  const [message, setMessage] = useState(star.message ?? '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = await act('PATCH', `/api/stars/${star.id}`, { reason: (custom.trim() || reason) ?? null, message: message.trim() || null }, { closes: true, topics: ['stars'], label: 'Stern ändern', ok: 'Gespeichert' });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Stern für ${person(star.toUser)?.name ?? ''}`}
      footer={
        <Button variant="primary" size="big" block icon="check" onClick={() => void save()} loading={busy}>
          Speichern
        </Button>
      }
    >
      <Field label="Wofür?">
        <Chips
          value={reason}
          onChange={(r) => {
            setReason(reason === r ? null : r);
            setCustom('');
          }}
          options={quick.map((r) => ({ value: r, label: r }))}
        />
        <input className="input" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Oder eigener Grund" maxLength={120} />
      </Field>
      <Field label="Nachricht (optional)">
        <textarea className="textarea" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={500} placeholder="Danke, dass du …" />
      </Field>
    </Sheet>
  );
}

function StarTip({ star }: { star: Star }) {
  const { person } = useSession();
  const from = person(star.fromUser);
  return (
    <div className="nb-tip">
      <div className="strong">{star.reason ?? 'Einfach so – gute Nudel!'}</div>
      {star.message && <div className="small">„{star.message}“</div>}
      <div className="tiny muted">
        {from ? `von ${from.name}` : 'automatisch'} · {when(star.givenAt)}
        {star.source?.startsWith('case:') && ' · aus Lob-Formular'}
      </div>
    </div>
  );
}

export function GiveSheet({ to: initial, onClose }: { to: Person | null; onClose: () => void }) {
  const { me, members, acting } = useSession();
  const [to, setTo] = useState<Person | null>(initial);
  const [reason, setReason] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const give = async () => {
    if (!to) return;
    setBusy(true);
    const r = await act('POST', '/api/stars', { id: uuid(), to: to.id, reason: (custom.trim() || reason) ?? null, message: message.trim() || null }, { closes: true, topics: ['stars'], label: `Stern für ${to.name}`, queue: true });
    setBusy(false);
    if (r.ok || r.queued) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={to ? `Stern für ${to.name}` : 'Stern geben'}
      footer={
        <Button variant="primary" size="big" block icon="star" onClick={() => void give()} loading={busy} disabled={!to}>
          Stern geben
        </Button>
      }
    >
      <div className="center">
        <StarIcon size={72} color={me.household.stars.starColor} className="star new" />
      </div>
      {!initial && (
        <Field label="Für wen?">
          <div className="chips">
            {members
              .filter((m) => m.id !== acting)
              .map((m) => (
                <button key={m.id} type="button" className="chip" aria-pressed={to?.id === m.id} onClick={() => setTo(m)}>
                  <Avatar person={m} size="small" />
                  {m.name}
                </button>
              ))}
          </div>
        </Field>
      )}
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
  const from = person(star.fromUser);
  const to = person(star.toUser);
  return (
    <Sheet
      open
      onClose={onClose}
      title={star.reason ?? 'Stern'}
      footer={
        star.revokedAt ? (
          <Button variant="primary" block icon="star" onClick={() => void act('POST', `/api/stars/${star.id}/restore`, {}, { topics: ['stars'], label: 'Stern zurückkleben', ok: 'Wieder aufgeklebt' }).then(onClose)}>
            Wieder aufkleben
          </Button>
        ) : undefined
      }
    >
      <div className="row">
        <Avatar person={from} />
        <Icon name="chevron-right" className="muted" />
        <Avatar person={to} />
        <div className="small muted">
          {from?.name ?? 'Automatisch'} → {to?.name} · {when(star.givenAt)}
        </div>
      </div>
      {star.message && <p className="note-paper">{star.message}</p>}
      {star.revokedAt && <div className="badge warn">Abgekratzt {when(star.revokedAt)}{star.revokeNote ? `: ${star.revokeNote}` : ''}</div>}
    </Sheet>
  );
}
