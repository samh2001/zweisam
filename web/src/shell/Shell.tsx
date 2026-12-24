/** Rahmen der App: Navigation (Leiste/untere Leiste), Statushinweise, Wandtablet-Verhalten. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { MODULES, MODULE_LOOK, MODULE_ORDER, bottomBar, fullOrder, type ModuleKey } from '@shared/settings';
import { Mascot } from '../ui/Mascot';
import { Glyph, GlyphsAttr } from '../ui/Glyph';
import { inWindow, nowIn } from '@shared/dates';
import { useSession } from '../lib/session';
import { useApi } from '../lib/query';
import { useConn, onCelebrate } from '../lib/sync';
import { useTyping } from '../lib/typing';
import { useHidden } from '../lib/hidden';
import { discard, outboxEntries, retryEntry, subscribeOutbox, flushOutbox } from '../lib/outbox';
import { confetti, heartRain, sounds, unlockAudio } from '../lib/fx';
import { ago } from '../lib/format';
import { Icon } from '../ui/icons';
import { Avatar, Button, ConfirmHost, IconButton, Sheet, Toasts } from '../ui/kit';
import { ScanHost } from './ScanHost';
import { CompleteHost } from '../pages/tasks/Complete';
import { NudgeHost } from '../ui/Nudge';
import { ReceiptScanHost } from '../ui/ReceiptScan';
import { GoalPopupHost } from '../pages/goals/GoalPopupHost';
import type { Star } from '@shared/types';
import { scrollPageTop, usePageScroll } from '../lib/scroll';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { reportPosition } from '../lib/geo';
import { useCertProblem } from '../lib/cert';
import { clearAllPush, isStandalone, subscribePush } from '../lib/push';
import { api, errorText } from '../lib/api';
import { toast, toastError } from '../lib/toast';

export function useOutbox() {
  return useSyncExternalStore(subscribeOutbox, outboxEntries);
}

/** Module, die auf diesem Gerät sichtbar sind (ohne das, was die Person für sich ausgeblendet hat) */
export function useModules(): ModuleKey[] {
  const { me, isWall, wall } = useSession();
  const hidden = useHidden();
  return useMemo(() => {
    return fullOrder(me.household.nav.order).filter((k) => {
      // Chat ist privat zwischen den beiden – nie am Wandtablet
      if ((k === 'chat' || k === 'location') && isWall) return false;
      // Finanzen gehören zum Büro (ein Bereich mit zwei Teilen) – eigener Eintrag nur, wenn das Büro fehlt
      if (k === 'finance' && !(isWall && wall?.modules.office === false)) return false;
      if (isWall && wall?.modules[k] === false) return false;
      if (k !== 'settings' && hidden(k)) return false;
      if (k === 'office' && hidden('office.cases') && hidden('office.finance')) return false;
      return true;
    });
  }, [me.household.nav.order, isWall, wall, hidden]);
}

/** Ziel eines Bereichs in der Navigation – Büro ohne Anträge führt direkt zu den Finanzen */
export function useModulePath(): (k: ModuleKey) => string {
  const hidden = useHidden();
  return (k) => (k === 'office' && hidden('office.cases') ? '/finanzen' : MODULES[k].path);
}

/** Bereich zur Seite (für „gesehen“) */
function moduleOfPath(path: string): ModuleKey | null {
  if (path.startsWith('/finanzen')) return 'finance';
  return (MODULE_ORDER.find((k) => MODULES[k].path !== '/' && (path === MODULES[k].path || path.startsWith(`${MODULES[k].path}/`))) ?? null) as ModuleKey | null;
}

export function Shell() {
  const { isWall, me } = useSession();
  const modules = useModules();
  const loc = useLocation();
  useEffect(() => unlockAudio(), []);
  usePageScroll();
  // App sichtbar → alle Push-Mitteilungen und den Punkt am App-Symbol wegräumen (man ist ja drin)
  useEffect(() => {
    if (isWall) return;
    if (document.visibilityState === 'visible') clearAllPush();
    const onVis = () => document.visibilityState === 'visible' && clearAllPush();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [isWall]);
  const chatUnread = useApi<{ unread: number }>(['chat', 'unread'], isWall || !me.user ? null : '/api/chat/unread', { refetchInterval: 120_000 });
  const hints = useApi<{ unread: number; byModule?: Record<string, number> }>(['notifications', 'unread'], me.kind === 'user' ? '/api/notifications/unread' : null, {
    refetchInterval: 300_000,
  });
  const byModule = hints.data?.byModule ?? {};
  const badges: Partial<Record<ModuleKey, number>> = { chat: chatUnread.data?.unread || 0 };
  for (const [m, n] of Object.entries(byModule)) {
    // Finanzen gehören in der Leiste zum Büro
    const k = (m === 'finance' && !modules.includes('finance') ? 'office' : m) as ModuleKey;
    badges[k] = (badges[k] ?? 0) + n;
  }
  // Bereich geöffnet → seine Hinweise sind gesehen (Bubble weg)
  const here = moduleOfPath(loc.pathname);
  const hereKeys = here === 'office' ? ['office', 'finance'] : here === 'finance' ? ['finance'] : here ? [here] : [];
  const hereUnread = hereKeys.reduce((n, k) => n + (byModule[k] ?? 0), 0);
  useEffect(() => {
    if (isWall || !hereUnread) return;
    for (const k of hereKeys) if (byModule[k]) void api('POST', '/api/notifications/read-module', { module: k }).then(() => void hints.refetch()).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc.pathname, hereUnread, isWall]);

  return (
    <div className="shell">
      <Rail modules={modules} badges={badges} />
      <main className="main" id="main">
        {isWall && <WallTopbar />}
        <ErrorBoundary resetKey={loc.pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
      <BottomNav modules={modules} badges={badges} />
      <StatusStrip />
      <CertBanner />
      {!isWall && me.user && <PushPrompt />}
      {!isWall && me.user && <LocationReporter />}
      <GlyphsAttr />
      <Toasts />
      <ConfirmHost />
      <CompleteHost />
      <NudgeHost />
      <GoalPopupHost />
      {!isWall && <ReceiptScanHost />}
      <ScanHost />
      <Celebrations />
      {isWall && <WallHost />}
      {!isWall && me.user && <PushNavigationBridge />}
    </div>
  );
}

/** Drei hüpfende Punkte am Chat-Symbol, solange die andere Person schreibt */
function TypingDots({ className = '' }: { className?: string }) {
  return (
    <span className={`nav-typing ${className}`} aria-label="schreibt gerade">
      <i />
      <i />
      <i />
    </span>
  );
}

/** Schreibt die andere Person gerade? (nur persönliche App) */
function usePartnerTyping(): boolean {
  const { me, members } = useSession();
  const partner = me.user ? members.find((m) => m.id !== me.user!.id) : null;
  return useTyping(partner?.id);
}

/** Symbol des Bereichs in seiner Farbe (aktiv: gefüllt) */
function ModIcon({ k, size, className = '' }: { k: ModuleKey; size: number; className?: string }) {
  return (
    <span className={`nico ${className}`}>
      <Glyph emoji={MODULE_LOOK[k].emoji} icon={MODULES[k].icon} size={size} level="nav" />
    </span>
  );
}

/** Farbe + Emoji des Bereichs, in dem man gerade ist (für die Titelmarke) */
function useHere(): { emoji: string; icon: string } | null {
  const { pathname } = useLocation();
  if (pathname.startsWith('/benachrichtigungen')) return { emoji: '🔔', icon: 'bell' };
  const k = pathname === '/' ? 'dashboard' : MODULE_ORDER.find((m) => m !== 'dashboard' && pathname.startsWith(MODULES[m].path));
  return k ? { emoji: MODULE_LOOK[k].emoji, icon: MODULES[k].icon } : null;
}

/** Aktiv-Zustand der Navigation: Büro bleibt auch in den Finanzen markiert */
function navOn(k: ModuleKey, isActive: boolean, pathname: string) {
  return isActive || (k === 'office' && pathname.startsWith('/finanzen'));
}

function Rail({ modules, badges }: { modules: ModuleKey[]; badges: Partial<Record<ModuleKey, number>> }) {
  const { isWall, me } = useSession();
  const { pathname } = useLocation();
  const typing = usePartnerTyping();
  const path = useModulePath();
  return (
    <nav className="rail" aria-label="Hauptnavigation">
      <div className="brand">
        <img src="/icon.svg" alt="" />
        <span>{me.household.name}</span>
      </div>
      {modules.map((k) => (
        <NavLink key={k} to={path(k)} end={k === 'dashboard'} className={({ isActive }) => (navOn(k, isActive, pathname) ? 'active' : '')}>
          <ModIcon k={k} size={21} />
          <span>{isWall ? MODULES[k].short : MODULES[k].title}</span>
          {k === 'chat' && typing ? <TypingDots /> : !!badges[k] && <span className="count-dot">{badges[k]}</span>}
        </NavLink>
      ))}
      <div className="rail-foot">
        {isWall ? (
          <PersonSwitch />
        ) : (
          <>
            <NavLink to="/benachrichtigungen" className={({ isActive }) => (isActive ? 'active' : '')}>
              <Icon name="bell" size={21} />
              <span>Benachrichtigungen</span>
            </NavLink>
            <NavLink to="/einstellungen/profil" className={({ isActive }) => (isActive ? 'active' : '')}>
              <Avatar person={me.user} size="small" />
              <span>{me.user?.name}</span>
            </NavLink>
          </>
        )}
      </div>
    </nav>
  );
}

function BottomNav({ modules, badges }: { modules: ModuleKey[]; badges: Partial<Record<ModuleKey, number>> }) {
  const { me } = useSession();
  const [more, setMore] = useState(false);
  const loc = useLocation();
  const typing = usePartnerTyping();
  const path = useModulePath();
  const main = bottomBar(modules, me.user?.navBar, me.household.nav.highlight);
  const others = modules.filter((k) => !main.includes(k));
  // Zahl am „Mehr“-Knopf nur für Bereiche (Chat) – Hinweise zeigen ihre Zahl erst im Blatt an der Kachel
  const moreBadge = others.reduce((n, k) => n + (badges[k] ?? 0), 0);
  const hints = useApi<{ unread: number }>(['notifications', 'unread'], me.kind === 'user' ? '/api/notifications/unread' : null, { refetchInterval: 300_000 });
  const hintCount = hints.data?.unread ?? 0;
  const moreActive = others.some((k) => navOn(k, loc.pathname.startsWith(MODULES[k].path), loc.pathname)) || loc.pathname.startsWith('/benachrichtigungen');
  useEffect(() => setMore(false), [loc.pathname]);
  const tile = (k: ModuleKey) => (
    <NavLink key={k} to={path(k)} style={{ position: 'relative' }}>
      <ModIcon k={k} size={22} className="ico" />
      {MODULES[k].short}
      {!!badges[k] && (
        <span className="count-dot" style={{ position: 'absolute', top: 8, right: 14 }}>
          {badges[k]}
        </span>
      )}
    </NavLink>
  );
  return (
    <>
      <nav className="bottom-nav" aria-label="Navigation" data-n={main.length + 1}>
        {main.map((k) => (
          <NavLink key={k} to={path(k)} end={k === 'dashboard'} className={({ isActive }) => (navOn(k, isActive, loc.pathname) ? 'active' : '')}>
            <ModIcon k={k} size={22} />
            {MODULES[k].short}
            {k === 'chat' && typing ? <TypingDots className="nav-badge" /> : !!badges[k] && <span className="count-dot nav-badge">{badges[k]! > 9 ? '9+' : badges[k]}</span>}
          </NavLink>
        ))}
        <button type="button" className={moreActive ? 'active' : ''} onClick={() => setMore(true)} aria-haspopup="dialog">
          <Icon name="grid" size={23} />
          Mehr
          {moreBadge > 0 && <span className="count-dot nav-badge">{moreBadge > 9 ? '9+' : moreBadge}</span>}
        </button>
      </nav>
      <Sheet open={more} onClose={() => setMore(false)} title="Mehr">
        <div className="more-grid">
          {others.filter((k) => k !== 'settings').map(tile)}
          {me.kind === 'user' && (
            <NavLink to="/benachrichtigungen" style={{ position: 'relative' }}>
              <span className="nico ico">
                <Glyph emoji="🔔" icon="bell" size={22} level="nav" />
              </span>
              Hinweise
              {hintCount > 0 && (
                <span className="count-dot" style={{ position: 'absolute', top: 8, right: 14 }}>
                  {hintCount > 9 ? '9+' : hintCount}
                </span>
              )}
            </NavLink>
          )}
          {/* Hinweise und Einstellungen stehen immer am Ende */}
          {others.includes('settings') && tile('settings')}
        </div>
        {me.kind === 'user' && (
          <NavLink to="/einstellungen/design" className="tiny muted more-edit">
            <Icon name="pencil" size={13} /> Leiste unten anpassen
          </NavLink>
        )}
      </Sheet>
    </>
  );
}

/** Wandtablet: Wer bedient gerade? */
export function PersonSwitch({ horizontal }: { horizontal?: boolean }) {
  const { members, acting, setActing } = useSession();
  return (
    <div className="person-switch" style={horizontal ? { display: 'flex' } : undefined} role="group" aria-label="Wer bedient?">
      {members.map((m) => (
        <button key={m.id} type="button" aria-pressed={acting === m.id} style={{ '--pc': m.color } as CSSProperties} onClick={() => setActing(acting === m.id ? null : m.id)}>
          <Avatar person={m} />
          <span>{m.name.split(' ')[0]}</span>
        </button>
      ))}
    </div>
  );
}

function WallTopbar() {
  return (
    <div className="wall-topbar">
      <PersonSwitch horizontal />
    </div>
  );
}

// ---------------------------------------------------------------- Status (offline / Warteschlange)

function StatusStrip() {
  const conn = useConn();
  const queue = useOutbox();
  const [open, setOpen] = useState(false);
  const failed = queue.filter((e) => e.error);
  // Kurze Aussetzer (z. B. Handy wacht auf) nicht anzeigen – erst nach einigen Sekunden offline
  const [longOffline, setLongOffline] = useState(false);
  useEffect(() => {
    if (conn === 'online') {
      setLongOffline(false);
      return;
    }
    const t = setTimeout(() => setLongOffline(true), 8000);
    return () => clearTimeout(t);
  }, [conn]);

  let content: ReactNode = null;
  let warn = false;
  if (failed.length) {
    warn = true;
    content = (
      <>
        <Icon name="alert" size={16} /> {failed.length === 1 ? '1 Änderung' : `${failed.length} Änderungen`} nicht gespeichert
      </>
    );
  } else if (conn !== 'online' && longOffline) {
    content = (
      <>
        <span className="live-dot off" /> Offline{queue.length ? ` · ${queue.length} wartet` : ' · letzter Stand'}
      </>
    );
  } else if (queue.length && conn !== 'online') {
    content = (
      <>
        <span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} /> Wird gespeichert … ({queue.length})
      </>
    );
  }
  return (
    <>
      {content && (
        <button type="button" className={`status-strip${warn ? ' warn' : ''}`} onClick={() => setOpen(true)} style={{ border: 0 }}>
          {content}
        </button>
      )}
      <Sheet open={open} onClose={() => setOpen(false)} title="Verbindung">
        <div className="row">
          <span className={`live-dot${conn === 'online' ? '' : ' off'}`} />
          <span className="strong">{conn === 'online' ? 'Verbunden – Änderungen erscheinen sofort' : conn === 'connecting' ? 'Verbinde …' : 'Offline – du siehst den letzten Stand'}</span>
        </div>
        {queue.length > 0 ? (
          <div className="list">
            {queue.map((e) => (
              <div key={e.id} className="list-item">
                <Icon name={e.error ? 'alert' : 'cloud-off'} className="muted" />
                <div className="grow">
                  <div className="strong ellipsis">{e.label}</div>
                  <div className="small muted">{e.error ? `Nicht gespeichert: ${e.error}` : `wartet seit ${ago(new Date(e.createdAt).toISOString())}`}</div>
                </div>
                {e.error && <IconButton icon="refresh" label="Erneut senden" onClick={() => void retryEntry(e.id)} />}
                <IconButton icon="x" label="Verwerfen" onClick={() => discard(e.id)} />
              </div>
            ))}
          </div>
        ) : (
          <p className="muted small">Alles gespeichert.</p>
        )}
        {queue.length > 0 && conn === 'online' && (
          <Button icon="refresh" onClick={() => void flushOutbox()}>
            Jetzt senden
          </Button>
        )}
      </Sheet>
    </>
  );
}

/** Zertifikat fehlt auf diesem Gerät (Heimnetz) → kurzer Hinweis mit Link zur Anleitung */
function CertBanner() {
  const bad = useCertProblem();
  const [hidden, setHidden] = useState(() => sessionStorage.getItem('zw.certHint') === '1');
  if (!bad || hidden) return null;
  return (
    <div className="cert-banner" role="alert">
      <Icon name="lock" size={18} />
      <div className="grow">
        <div className="strong">Zertifikat fehlt auf diesem Gerät</div>
        <div className="small">Ohne kann Zweisam nicht als App installiert werden und Push geht nicht.</div>
      </div>
      <a className="btn small primary" href={`http://${location.host}/`}>
        Anleitung
      </a>
      <IconButton
        icon="x"
        label="Ausblenden"
        size="small"
        onClick={() => {
          sessionStorage.setItem('zw.certHint', '1');
          setHidden(true);
        }}
      />
    </div>
  );
}

/** Solange die App offen ist: eigenen Standort alle paar Minuten melden (nur wenn „Standort teilen“ an ist) */
function LocationReporter() {
  const { me } = useSession();
  const q = useApi<{ people: Array<{ userId: string; sharing: boolean }> }>(['location'], '/api/location', { staleTime: 5 * 60_000 });
  const on = !!q.data?.people.find((p) => p.userId === me.user?.id)?.sharing;
  useEffect(() => {
    if (!on) return;
    const tick = () => {
      if (document.visibilityState === 'visible') void reportPosition(150_000).catch(() => undefined);
    };
    tick();
    const t = setInterval(tick, 180_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [on]);
  return null;
}

/** Nach der Installation einmal fragen: Benachrichtigungen mit Ton und Vibration einschalten */
function PushPrompt() {
  const can = typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  const ask = can && isStandalone() && Notification.permission === 'default' && localStorage.getItem('zw.pushAsk') !== '1';
  const ch = useApi<{ push: { available: boolean; publicKey: string | null } }>(['notify', 'channels'], ask ? '/api/notify/channels' : null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = ch.data?.push?.available ? ch.data.push.publicKey : null;
  if (!ask || hidden || !key) return null;
  const done = () => {
    localStorage.setItem('zw.pushAsk', '1');
    setHidden(true);
  };
  return (
    <div className="cert-banner push-ask" role="dialog" aria-label="Benachrichtigungen">
      <Icon name="bell" size={18} />
      <div className="grow">
        <div className="strong">Benachrichtigungen einschalten?</div>
        <div className="small">Mit Ton und Vibration – z. B. für Müll, Termine und Sterne.</div>
      </div>
      <Button
        size="small"
        variant="primary"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await subscribePush(key);
            toast('Push aktiv – gleich kommt eine Test-Benachrichtigung');
            void api('POST', '/api/notify/test', { channel: 'push' }).catch(() => undefined);
          } catch (e) {
            toastError(errorText(e));
          } finally {
            setBusy(false);
            done();
          }
        }}
      >
        Einschalten
      </Button>
      <IconButton icon="x" label="Später" size="small" onClick={done} />
    </div>
  );
}

// ---------------------------------------------------------------- Feiern (Stern, Stempel)

function Celebrations() {
  const { me, members, isWall } = useSession();
  const hidden = useHidden();
  const [stamp, setStamp] = useState<number | null>(null);
  const [star, setStar] = useState<{ id: string; to: string; n: number; milestone?: string | null } | null>(null);
  const shownStars = useRef(new Set<string>());
  useEffect(
    () =>
      onCelebrate((c) => {
        const s = me.household.stars;
        if (c.kind === 'star') {
          // App im Hintergrund: nicht ungesehen verpuffen lassen – kommt beim Zurückkehren
          if (document.visibilityState !== 'visible' && c.to === me.user?.id) return;
          if (c.id) shownStars.current.add(c.id);
          if (s.confetti) confetti({ stars: true });
          if (c.to && c.to === me.user?.id) setTimeout(() => heartRain(12), 500);
          if (s.sound) sounds.star();
          setStar({ id: c.id ?? '', to: c.to ?? '', n: Date.now(), milestone: c.milestone ?? null });
        } else if (c.kind === 'stamp') {
          sounds.stamp();
          setStamp(Date.now());
          setTimeout(() => setStamp(null), 1400);
        }
      }),
    [me.household.stars, me.user?.id],
  );
  const mineOn = !isWall && !!me.user && !hidden('stars');
  const q = useApi<{ stars: Star[] }>(['stars', 'all', ''], mineOn ? '/api/stars' : null);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const f = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, []);
  // Sterne, die kamen, während die App zu war: beim Öffnen zeigen (Stand: Zeit des letzten gesehenen Sterns, Server-Uhr)
  useEffect(() => {
    if (!mineOn || !q.data || !visible) return;
    const key = `zw.starSeen.${me.user!.id}`;
    const seen = localStorage.getItem(key);
    const mine = q.data.stars.filter((x) => x.toUser === me.user!.id && !x.revokedAt).sort((a, b) => a.givenAt.localeCompare(b.givenAt));
    const newest = mine[mine.length - 1];
    localStorage.setItem(key, newest && newest.givenAt > (seen ?? '') ? newest.givenAt : (seen ?? ''));
    if (seen === null) return;
    const fresh = mine.filter((x) => x.givenAt > seen && !shownStars.current.has(x.id));
    if (!fresh.length) return;
    fresh.forEach((x) => shownStars.current.add(x.id));
    if (me.household.stars.confetti) confetti({ stars: true });
    if (me.household.stars.sound) sounds.star();
    setStar({ id: fresh[fresh.length - 1].id, to: me.user!.id, n: Date.now() });
  }, [mineOn, q.data, visible, me.user, me.household.stars]);
  const info = q.data?.stars.find((x) => x.id === star?.id);
  const why = info ? info.reason || info.message : null;
  const giver = info?.fromUser ? members.find((m) => m.id === info.fromUser) : null;
  useEffect(() => {
    if (!star) return;
    const t = setTimeout(() => setStar(null), star.milestone ? 4200 : star.to === me.user?.id ? 3800 : 2400);
    return () => clearTimeout(t);
  }, [star, me.user?.id]);
  const p = members.find((m) => m.id === star?.to);
  return (
    <>
      {star && p && (
        <div className="celebrate-pop" key={star.n} aria-live="polite">
          <Mascot mood="cheer" size={120} className="m-hop" />
          <svg viewBox="0 0 24 24" width="88" height="88" className="star new">
            <path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" fill="#f6c343" stroke="#d49a12" strokeWidth="1" />
          </svg>
          <div className="strong">Stern für {p.name}!</div>
          {giver && (
            <div className="celebrate-from">
              von {giver.name}
              {why ? `: ${why}` : ''}
            </div>
          )}
          {star.milestone && (
            <div className="celebrate-goal">
              <Icon name="gift" size={18} /> {star.milestone}
            </div>
          )}
        </div>
      )}
      {stamp && (
        <div className="celebrate-pop" key={stamp}>
          <span className="stamp big slam" style={{ '--sc': 'var(--ok)' } as CSSProperties}>
            Erledigt
          </span>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Wandtablet: Leerlauf, Nacht, Bildschirm an

function WallHost() {
  const { wall } = useSession();
  const nav = useNavigate();
  const loc = useLocation();
  const [dim, setDim] = useState(0);
  const [wokeAt, setWokeAt] = useState(0);

  // Zurück zur Übersicht nach Leerlauf
  useEffect(() => {
    if (!wall?.idleReturnMinutes) return;
    let last = Date.now();
    const touch = () => (last = Date.now());
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    const t = setInterval(() => {
      if (Date.now() - last > wall.idleReturnMinutes * 60_000 && !document.querySelector('.overlay')) {
        if (loc.pathname !== '/') nav('/');
        scrollPageTop();
        last = Date.now();
      }
    }, 10_000);
    return () => {
      clearInterval(t);
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
    };
  }, [wall?.idleReturnMinutes, loc.pathname, nav]);

  // Nachtmodus: abdunkeln, Antippen weckt für 1 Minute
  const { tz } = useSession();
  useEffect(() => {
    if (!wall?.night.enabled) {
      setDim(0);
      return;
    }
    const check = () => {
      const n = nowIn(tz);
      const night = inWindow(n.minutes, wall.night.from, wall.night.to);
      setDim(night && Date.now() - wokeAt > 60_000 ? wall.night.dim : 0);
    };
    check();
    const t = setInterval(check, 15_000);
    return () => clearInterval(t);
  }, [wall?.night, tz, wokeAt]);
  useEffect(() => {
    if (!dim) return;
    const wake = () => setWokeAt(Date.now());
    window.addEventListener('pointerdown', wake, true);
    return () => window.removeEventListener('pointerdown', wake, true);
  }, [dim]);

  // Bildschirm anlassen
  useEffect(() => {
    if (!wall?.wakeLock || !('wakeLock' in navigator)) return;
    let lock: { release(): Promise<void> } | null = null;
    const req = async () => {
      try {
        lock = await (navigator as unknown as { wakeLock: { request(t: string): Promise<{ release(): Promise<void> }> } }).wakeLock.request('screen');
      } catch {
        /* nicht erlaubt (z. B. ohne Bedienung) – beim nächsten Antippen erneut */
      }
    };
    void req();
    const onVis = () => document.visibilityState === 'visible' && void req();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pointerdown', onVis, { once: true });
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      void lock?.release().catch(() => undefined);
    };
  }, [wall?.wakeLock]);

  return <div className="night-dim" style={{ opacity: dim }} aria-hidden="true" />;
}

/** Klick auf Push-Benachrichtigung → Seite öffnen */
function PushNavigationBridge() {
  const nav = useNavigate();
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type === 'navigate' && typeof e.data.link === 'string' && e.data.link.startsWith('/')) nav(e.data.link);
    };
    navigator.serviceWorker?.addEventListener('message', onMsg);
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg);
  }, [nav]);
  return null;
}

// ---------------------------------------------------------------- Seitenkopf

export function PageHead({ title, back, actions, sub, tabs }: { title: ReactNode; back?: string | true; actions?: ReactNode; sub?: ReactNode; tabs?: ReactNode }) {
  const nav = useNavigate();
  const here = useHere();
  return (
    <header className={`page-head${tabs ? ' has-tabs' : ''}`}>
      <div className="ph-row">
        {back && <IconButton icon="arrow-left" label="Zurück" onClick={() => (back === true ? nav(-1) : nav(back))} />}
        {!back && here && (
          <span className="ph-bubble" aria-hidden="true">
            <Glyph emoji={here.emoji} icon={here.icon} size={21} />
          </span>
        )}
        <div className="ph-title">
          <h1>{title}</h1>
          {sub && <div className="small muted ellipsis">{sub}</div>}
        </div>
        {actions && <div className="ph-actions">{actions}</div>}
      </div>
      {tabs && <div className="ph-tabs">{tabs}</div>}
    </header>
  );
}
