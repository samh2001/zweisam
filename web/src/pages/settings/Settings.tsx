/** Einstellungen: übersichtlich gruppiert, Details erst beim Öffnen eines Bereichs. */
import { QuickEditor } from '../../ui/QuickActions';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { preloadFont } from '../../lib/theme';
import type { DesignSettings, HouseholdSettings, ModuleKey, StarMilestone } from '@shared/settings';
import { BACKGROUNDS, BACKGROUND_NAMES, FONTS, FONT_KEYS, BAR_MAX, MODULES, MODULE_LOOK, MODULE_ORDER, PALETTES, PASTEL_PALETTES, bottomBar, SHOPPING_CATEGORIES, TASK_CATEGORIES, fullOrder, sortMilestones } from '@shared/settings';
import { STATES } from '@shared/holidays';
import { HIDE_AREAS } from '@shared/hide';
import { act } from '../../lib/actions';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PageHead, useModules } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Glyph } from '../../ui/Glyph';
import type { Glyphs } from '@shared/types';
import { Avatar, Button, Chips, Field, IconButton, Segmented, Sheet, ToggleRow, confirmDialog, NumInput } from '../../ui/kit';
import { PhotoField } from '../../ui/PhotoField';
import { ProfileFields, type ProfileDraft } from '../auth/ProfileFields';
import { PasswordInput, passwordHint } from '../auth/PasswordInput';
import { TwoFactorRow } from './TwoFactor';
import { CalendarSettings } from '../calendar/Calendar';
import { logoutAndClear } from '../../App';
import { NotifySettings } from './Notify';
import { DevicesSettings, PeopleSettings, SessionsSettings, WallSettingsPage } from './Devices';
import { DataSettings, IntegrationsSettings } from './Data';
import { AiSettings } from './Ai';
import { TrashSettings } from './Trash';

interface SectionDef {
  path: string;
  title: string;
  icon: string;
  sub: string;
  user?: boolean;
  owner?: boolean;
  group: 'me' | 'home' | 'devices' | 'data';
}
const GROUPS: { key: SectionDef['group']; title: string }[] = [
  { key: 'me', title: 'Für mich' },
  { key: 'home', title: 'Haushalt' },
  { key: 'devices', title: 'Geräte & Verbindungen' },
  { key: 'data', title: 'Daten' },
];

const SECTIONS: SectionDef[] = [
  { path: 'profil', title: 'Profil & Sicherheit', icon: 'user', sub: 'Name, Farbe, Startseite, Passwort, Zwei-Faktor, PIN', user: true , group: 'me' },
  { path: 'personen', title: 'Personen', icon: 'users', sub: 'Partner einladen' , group: 'home' },
  { path: 'design', title: 'Aussehen', icon: 'palette', sub: 'Symbole, Hell/Dunkel, Farben, Schrift' , group: 'me' },
  { path: 'ausblenden', title: 'Ausblenden', icon: 'eye-off', sub: 'Was du nicht brauchst – nur für dich', user: true , group: 'me' },
  { path: 'haushalt', title: 'Haushalt', icon: 'home', sub: 'Name, Zeitzone, Ort, Menü' , group: 'home' },
  { path: 'module', title: 'Module', icon: 'grid', sub: 'Einkauf, Müll, Essen, Gute Nudel Board, Finanzen …' , group: 'home' },
  { path: 'kalender', title: 'Kalender', icon: 'calendar', sub: 'Google verbinden, Freigaben' , group: 'home' },
  { path: 'benachrichtigungen', title: 'Benachrichtigungen', icon: 'bell', sub: 'Push, WhatsApp, Ruhezeiten' , group: 'me' },
  { path: 'wandtablet', title: 'Wandtablet', icon: 'tablet', sub: 'Scanner, Privatsphäre, Nachtmodus' , group: 'devices' },
  { path: 'sitzungen', title: 'Geräte & Anmeldungen', icon: 'smartphone', sub: 'Wo du angemeldet bist', user: true , group: 'devices' },
  { path: 'verbindungen', title: 'Verbindungen', icon: 'plug', sub: 'Google, WhatsApp, Belegerkennung', user: true , group: 'devices' },
  { path: 'ki', title: 'KI-Assistent', icon: 'bot', sub: 'Claude oder ChatGPT verbinden', user: true , group: 'devices' },
  { path: 'papierkorb', title: 'Papierkorb', icon: 'trash-2', sub: 'Gelöschtes 30 Tage wiederherstellen', user: true , group: 'data' },
  { path: 'daten', title: 'Daten & Sicherung', icon: 'database', sub: 'Automatische Sicherung, Export, Löschen', user: true , group: 'data' },
];

export default function Settings() {
  return (
    <Routes>
      <Route index element={<Index />} />
      <Route path="profil" element={<Page title="Profil & Sicherheit"><Profile /></Page>} />
      <Route path="personen" element={<Page title="Personen"><PeopleSettings /></Page>} />
      <Route path="design" element={<Page title="Aussehen"><Design /></Page>} />
      <Route path="ausblenden" element={<Page title="Ausblenden"><HideSettings /></Page>} />
      <Route path="haushalt" element={<Page title="Haushalt"><Household /></Page>} />
      <Route path="module" element={<Page title="Module"><Modules /></Page>} />
      <Route path="kalender" element={<Page title="Kalender"><CalendarSettings /></Page>} />
      <Route path="benachrichtigungen" element={<Page title="Benachrichtigungen"><NotifySettings /></Page>} />
      <Route path="wandtablet" element={<Page title="Wandtablet"><WallOrDevices /></Page>} />
      <Route path="sitzungen" element={<Page title="Geräte & Anmeldungen"><SessionsSettings /></Page>} />
      <Route path="verbindungen" element={<Page title="Verbindungen"><IntegrationsSettings /></Page>} />
      <Route path="ki" element={<Page title="KI-Assistent"><AiSettings /></Page>} />
      <Route path="papierkorb" element={<Page title="Papierkorb"><TrashSettings /></Page>} />
      <Route path="daten" element={<Page title="Daten & Sicherung"><DataSettings /></Page>} />
      <Route path="*" element={<Navigate to="/einstellungen" replace />} />
    </Routes>
  );
}

/** Persönlich ausblenden: Bereiche ganz oder einzelne Teile. Funktionen und Hinweise bleiben, Links öffnen weiter. */
function HideSettings() {
  const { me, isWall } = useSession();
  if (isWall || !me.user) return <Navigate to="/einstellungen" replace />;
  const hidden = me.hidden ?? [];
  const docs = me.household.documents.enabled;
  const save = (next: string[]) => void act('PUT', '/api/me/hidden', { hidden: next }, { topics: ['me'], label: 'Ausblenden' });
  const set = (key: string, show: boolean) => save(show ? hidden.filter((k) => k !== key) : [...hidden, key]);
  return (
    <div className="col" style={{ gap: 10 }}>
      {HIDE_AREAS.map((a) => {
        const fixed = a.module === 'dashboard';
        const on = fixed || !hidden.includes(a.module);
        const feats = a.features.filter((f) => f.key !== 'board.docs' || docs);
        return (
          <div key={a.module} className={`card hide-area${on ? '' : ' off'}`}>
            {fixed ? (
              <div className="toggle-row">
                <Icon name={MODULES[a.module].icon} size={20} className="muted" />
                <span className="grow strong">{MODULES[a.module].title}</span>
              </div>
            ) : (
              <ToggleRow icon={MODULES[a.module].icon} label={MODULES[a.module].title} checked={on} onChange={(v) => set(a.module, v)} />
            )}
            {on && feats.length > 0 && (
              <div className="chips hide-feats" role="group" aria-label={`${MODULES[a.module].title}: Teile`}>
                {feats.map((f) => {
                  const shown = !hidden.includes(f.key);
                  return (
                    <button key={f.key} type="button" className={`chip${shown ? '' : ' hide-off'}`} aria-pressed={shown} onClick={() => set(f.key, !shown)}>
                      <Icon name={shown ? f.icon : 'eye-off'} size={14} /> {f.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      {hidden.length > 0 && (
        <Button variant="ghost" icon="eye" block onClick={() => save([])}>
          Alles wieder einblenden
        </Button>
      )}
    </div>
  );
}

function WallOrDevices() {
  const { isWall } = useSession();
  return isWall ? <WallSettingsPage /> : <DevicesSettings />;
}

function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <PageHead title={title} back="/einstellungen" />
      <div className="settings-page">{children}</div>
    </>
  );
}

function Index() {
  const { me, isWall } = useSession();
  const list = SECTIONS.filter((s) => !(s.user && isWall));
  return (
    <>
      <PageHead title="Einstellungen" />
      {me.user && (
        <Link to="profil" className="card row settings-me">
          <Avatar person={me.user} size="big" />
          <div className="grow">
            <div className="strong">{me.user.name}</div>
            <div className="small muted">@{me.user.username}</div>
          </div>
          <Icon name="chevron-right" size={18} className="muted" />
        </Link>
      )}
      {GROUPS.map((g) => {
        const items = list.filter((s) => s.group === g.key);
        if (!items.length) return null;
        return (
          <section key={g.key} className="settings-sec">
            <h3 className="settings-sec-title">{g.title}</h3>
            <div className="settings-group">
              {items.map((s) => (
                <Link key={s.path} to={s.path} className="settings-item">
                  <span className="settings-ico">
                    <Icon name={s.icon} size={18} />
                  </span>
                  <span className="grow">
                    <span className="strong">{s.title}</span>
                    <span className="small muted ellipsis">{s.sub}</span>
                  </span>
                  <Icon name="chevron-right" size={18} className="muted" />
                </Link>
              ))}
            </div>
          </section>
        );
      })}
      {me.user && (
        <Button variant="ghost" icon="log-out" block onClick={() => void logoutAndClear()} style={{ marginTop: 16 }}>
          Abmelden
        </Button>
      )}
      <div className="tiny muted center" style={{ marginTop: 18 }}>
        Zweisam · Version {me.version}
      </div>
    </>
  );
}

/** Haushaltseinstellung speichern (PIN am Wandtablet wird bei Bedarf abgefragt) */
export function saveHousehold(patch: Partial<Record<keyof HouseholdSettings, unknown>>, ok = 'Gespeichert') {
  return act('PATCH', '/api/settings/household', patch, { topics: ['settings', 'me'], label: 'Einstellungen', ok });
}

// ---------------------------------------------------------------- Profil

function Profile() {
  const { me } = useSession();
  const u = me.user!;
  const [p, setP] = useState<ProfileDraft>({ name: u.name, color: u.color, emoji: u.emoji });
  const [avatar, setAvatar] = useState<string | null>(u.avatar);
  const [pw, setPw] = useState(false);
  const [pin, setPin] = useState(false);
  const dirty = p.name !== u.name || p.color !== u.color || p.emoji !== u.emoji || avatar !== u.avatar;
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card col" style={{ gap: 12 }}>
        <ProfileFields value={p} onChange={setP} />
        <Field label="Foto (optional)">
          <PhotoField value={avatar} onChange={setAvatar} label="Profilfoto" />
        </Field>
        <Button
          variant="primary"
          disabled={!dirty || !p.name.trim()}
          onClick={() => void act('PATCH', '/api/me/profile', { name: p.name.trim(), color: p.color, accent: p.color, emoji: p.emoji, avatar }, { topics: ['users'], label: 'Profil', ok: 'Profil gespeichert' })}
        >
          Speichern
        </Button>
      </div>
      <StartPageSetting />
      <div className="card col" style={{ gap: 4 }}>
        <button type="button" className="settings-item" onClick={() => setPw(true)}>
          <span className="settings-ico">
            <Icon name="key" size={20} />
          </span>
          <span className="grow">
            <span className="strong">Passwort ändern</span>
          </span>
          <Icon name="chevron-right" size={18} className="muted" />
        </button>
        <TwoFactorRow />
        <button type="button" className="settings-item" onClick={() => setPin(true)}>
          <span className="settings-ico">
            <Icon name="lock" size={20} />
          </span>
          <span className="grow">
            <span className="strong">PIN fürs Wandtablet</span>
            <span className="small muted">{u.hasPin ? 'festgelegt' : 'noch keine PIN'}</span>
          </span>
          <Icon name="chevron-right" size={18} className="muted" />
        </button>
      </div>
      {pw && <PasswordSheet onClose={() => setPw(false)} />}
      {pin && <PinSheet has={u.hasPin} onClose={() => setPin(false)} />}
    </div>
  );
}

/** Seite, mit der die App beim Öffnen startet (je Person) */
function StartPageSetting() {
  const { me } = useSession();
  const modules: ModuleKey[] = useModules().filter((k) => k !== 'dashboard' && k !== 'settings');
  const value = me.startPage && modules.includes(me.startPage) ? me.startPage : '';
  return (
    <div className="card">
      <Field label="Startseite" help="Mit dieser Seite öffnet sich die App. „Übersicht“ in der Leiste führt weiterhin zur Übersicht.">
        <select
          className="input"
          value={value}
          onChange={(e) => void act('PUT', '/api/me/start', { page: e.target.value || null }, { topics: ['me'], label: 'Startseite', ok: 'Startseite gespeichert' })}
        >
          <option value="">Übersicht</option>
          {modules.map((k) => (
            <option key={k} value={k}>
              {MODULES[k].title}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

function PasswordSheet({ onClose }: { onClose: () => void }) {
  const { me } = useSession();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [rep, setRep] = useState('');
  const hint = next ? passwordHint(next, me.user!.username) : null;
  return (
    <Sheet
      open
      onClose={onClose}
      title="Passwort ändern"
      footer={
        <Button
          variant="primary"
          block
          disabled={!cur || !next || !!hint || next !== rep}
          onClick={async () => {
            const r = await act<{ endedSessions: number }>('POST', '/api/me/password', { current: cur, next }, { topics: [], label: 'Passwort', silent: false });
            if (r.ok) onClose();
          }}
        >
          Ändern
        </Button>
      }
    >
      <Field label="Aktuelles Passwort">
        <PasswordInput value={cur} onChange={setCur} autoComplete="current-password" />
      </Field>
      <Field label="Neues Passwort" error={hint}>
        <PasswordInput value={next} onChange={setNext} autoComplete="new-password" />
      </Field>
      <Field label="Wiederholen" error={rep && rep !== next ? 'stimmt nicht überein' : null}>
        <PasswordInput value={rep} onChange={setRep} autoComplete="new-password" />
      </Field>
      <div className="small muted">Andere Geräte werden dabei abgemeldet (das Wandtablet nicht).</div>
    </Sheet>
  );
}

function PinSheet({ has, onClose }: { has: boolean; onClose: () => void }) {
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const save = async (value: string | null) => {
    const r = await act('POST', '/api/me/pin', { pin: value, password }, { topics: ['users'], label: 'PIN', ok: value ? 'PIN gespeichert' : 'PIN entfernt' });
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="PIN fürs Wandtablet"
      footer={
        <div className="row" style={{ width: '100%' }}>
          {has && (
            <Button variant="ghost" disabled={!password} onClick={() => void save(null)}>
              PIN entfernen
            </Button>
          )}
          <span className="spacer" />
          <Button variant="primary" disabled={!/^\d{4,8}$/.test(pin) || !password} onClick={() => void save(pin)}>
            Speichern
          </Button>
        </div>
      }
    >
      <Field label="PIN (4–8 Ziffern)" help="Am Wandtablet schützt die PIN Finanzen, private Einträge und Einstellungen.">
        <input className="input input-big" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} style={{ letterSpacing: '0.4em' }} />
      </Field>
      <Field label="Zur Bestätigung: dein Passwort">
        <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
      </Field>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Aussehen

/** Persönlich: Icons, gemischt oder Emojis – jede Person stellt das für sich ein */
function GlyphSetting() {
  const { me } = useSession();
  const u = me.user;
  if (!u) return null;
  const g = u.glyphs ?? 'hybrid';
  return (
    <div className="card col" style={{ gap: 12 }}>
      <Field label="Symbole – nur für dich" help="Icons: schlichte Linien-Symbole. Gemischt: Icons in Menüs, Emojis nur bei Akzenten. Emojis: überall bunte Emojis.">
        <Segmented<Glyphs>
          value={g}
          onChange={(glyphs) => void act('PATCH', '/api/me/profile', { glyphs }, { topics: ['users', 'me'], label: 'Symbole', ok: 'Gespeichert' })}
          options={[
            { value: 'icons', label: 'Icons' },
            { value: 'hybrid', label: 'Gemischt' },
            { value: 'emoji', label: 'Emojis' },
          ]}
        />
      </Field>
      <div className="glyph-demo" aria-hidden>
        <Glyph emoji="🛒" icon="shopping-cart" size={22} level="nav" />
        <Glyph emoji="🗑️" icon="trash-2" size={22} level="nav" />
        <Glyph emoji="🍝" icon="utensils" size={22} level="nav" />
        <Glyph emoji="⭐" icon="star" size={22} level="mark" />
        <Glyph emoji="🎉" icon="party-popper" size={22} level="mark" />
      </div>
    </div>
  );
}

/** Persönlich: welche Bereiche unten in der Leiste stehen und in welcher Reihenfolge */
function NavBarSetting() {
  const { me } = useSession();
  const modules = useModules();
  const u = me.user;
  if (!u) return null;
  const bar = bottomBar(modules, u.navBar, me.household.nav.highlight);
  const others = modules.filter((k) => !bar.includes(k));
  const save = (navBar: ModuleKey[] | null) => void act('PATCH', '/api/me/profile', { navBar }, { topics: ['users', 'me'], label: 'Leiste', ok: navBar ? undefined : 'Standard-Leiste wiederhergestellt' });
  const move = (k: ModuleKey, dir: -1 | 1) => {
    const l = [...bar];
    const i = l.indexOf(k);
    const j = i + dir;
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
    save(l);
  };
  const glyph = (k: ModuleKey) => <Glyph emoji={MODULE_LOOK[k].emoji} icon={MODULES[k].icon} size={20} level="nav" />;
  return (
    <div className="card col" style={{ gap: 8 }}>
      <Field label="Leiste unten – nur für dich" help={`Bis zu ${BAR_MAX} Bereiche, in deiner Reihenfolge. Alles andere findest du unter „Mehr“. Gilt am Handy.`}>
        <div className="bar-preview" aria-hidden>
          {bar.map((k) => (
            <span key={k}>
              {glyph(k)}
              <small>{MODULES[k].short}</small>
            </span>
          ))}
          <span>
            <Icon name="grid" size={20} />
            <small>Mehr</small>
          </span>
        </div>
      </Field>
      <div className="col" role="list" aria-label="In der Leiste">
        {bar.map((k, i) => (
          <div key={k} role="listitem" className="row nav-order-row">
            <span className="muted">{glyph(k)}</span>
            <span className="grow">{MODULES[k].title}</span>
            <IconButton icon="chevron-up" label={`${MODULES[k].short} nach vorne`} size="small" disabled={i === 0} onClick={() => move(k, -1)} />
            <IconButton icon="chevron-down" label={`${MODULES[k].short} nach hinten`} size="small" disabled={i === bar.length - 1} onClick={() => move(k, 1)} />
            <IconButton icon="minus" label={`${MODULES[k].short} aus der Leiste`} size="small" disabled={bar.length <= 1} onClick={() => save(bar.filter((x) => x !== k))} />
          </div>
        ))}
      </div>
      {others.length > 0 && (
        <>
          <div className="palette-sub">{bar.length >= BAR_MAX ? `Leiste ist voll (${BAR_MAX}) – erst einen Bereich herausnehmen` : 'Hinzufügen'}</div>
          <div className="chips wrap">
            {others.map((k) => (
              <button key={k} type="button" className="chip" disabled={bar.length >= BAR_MAX} aria-label={`${MODULES[k].short} in die Leiste`} onClick={() => save([...bar, k])}>
                <Icon name="plus" size={14} /> {MODULES[k].short}
              </button>
            ))}
          </div>
        </>
      )}
      {u.navBar && (
        <Button size="small" variant="ghost" onClick={() => save(null)}>
          Standard wiederherstellen
        </Button>
      )}
    </div>
  );
}

function Design() {
  const { me, isWall } = useSession();
  // Eigenes Gerät: Aussehen nur für dich; Wandtablet: für den Haushalt
  const own = !isWall && !!me.user;
  const current = (own && me.design) || me.household.design;
  const [d, setD] = useState<DesignSettings>(current);
  useEffect(() => setD(current), [current]);
  useEffect(() => FONT_KEYS.forEach(preloadFont), []);
  const set = (patch: Partial<DesignSettings>) => {
    const next = { ...d, ...patch };
    setD(next);
    if (own) void act('PUT', '/api/me/design', { design: next }, { topics: ['me'], label: 'Aussehen', ok: 'Aussehen gespeichert' });
    else void saveHousehold({ design: patch }, 'Aussehen gespeichert');
  };
  return (
    <div className="col" style={{ gap: 16 }}>
      {own && me.design && (
        <Button size="small" variant="ghost" icon="undo" onClick={() => void act('PUT', '/api/me/design', { design: null }, { topics: ['me'], label: 'Aussehen', ok: 'Wie das Wandtablet' })}>
          Aussehen wie das Wandtablet
        </Button>
      )}
      <GlyphSetting />
      <NavBarSetting />
      {own && (
        <div className="card">
          <Field label="Schnellaktionen – nur für dich" help="Was im Plus auf der Übersicht steht, in deiner Reihenfolge.">
            <QuickEditor />
          </Field>
        </div>
      )}
      <div className="card col" style={{ gap: 12 }}>
        <Field label="Hell oder dunkel">
          <Segmented<DesignSettings['theme']>
            value={d.theme}
            onChange={(theme) => set({ theme })}
            options={[
              { value: 'light', label: 'Hell', icon: 'sun' },
              { value: 'dark', label: 'Dunkel', icon: 'moon' },
              { value: 'system', label: 'Gerät' },
              { value: 'time', label: 'Nach Uhrzeit', icon: 'clock' },
            ]}
          />
        </Field>
        {d.theme === 'time' && (
          <div className="grid-2">
            <Field label="Dunkel ab">
              <input className="input" type="time" value={d.darkFrom} onChange={(e) => e.target.value && set({ darkFrom: e.target.value })} />
            </Field>
            <Field label="Hell ab">
              <input className="input" type="time" value={d.darkTo} onChange={(e) => e.target.value && set({ darkTo: e.target.value })} />
            </Field>
          </div>
        )}
      </div>
      <div className="card col" style={{ gap: 12 }}>
        <Field label="Farbwelt" help="Die App nutzt nur diese eine Farbe als Akzent. Pastell wirkt sanfter.">
          <div className="col" style={{ gap: 6 }}>
            {[
              { title: 'Kräftig', keys: (Object.keys(PALETTES) as Array<keyof typeof PALETTES>).filter((k) => !PASTEL_PALETTES.includes(k)) },
              { title: 'Pastell', keys: PASTEL_PALETTES },
            ].map((g) => (
              <div key={g.title}>
                <div className="palette-sub">{g.title}</div>
                <div className="palette-grid">
                  {g.keys.map((k) => (
                    <button key={k} type="button" className="palette-pick" aria-pressed={d.palette === k && !d.accent} onClick={() => set({ palette: k, accent: null })}>
                      <span className="palette-dot" style={{ background: PALETTES[k].accent }} />
                      {PALETTES[k].name}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Field>
        <Field label="Hintergrund">
          <div className="bg-grid">
            {BACKGROUNDS.map((k) => (
              <button key={k} type="button" className="bg-pick" aria-pressed={d.background === k} onClick={() => set({ background: k })}>
                <span className="bg-prev" data-bg={k} />
                {BACKGROUND_NAMES[k]}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Karten">
          <Segmented<DesignSettings['cardStyle']>
            value={d.cardStyle}
            onChange={(cardStyle) => set({ cardStyle })}
            options={[
              { value: 'soft', label: 'Schatten' },
              { value: 'flat', label: 'Flach' },
              { value: 'outline', label: 'Rahmen' },
            ]}
          />
        </Field>
      </div>
      <div className="card col" style={{ gap: 12 }}>
        <Field label="Schriftart">
          <div className="font-grid">
            {FONT_KEYS.map((k) => (
              <button key={k} type="button" className="font-pick" aria-pressed={(d.font ?? 'standard') === k} onClick={() => set({ font: k })}>
                <span className="font-sample" style={{ fontFamily: `${FONTS[k].family}, system-ui, sans-serif` }}>
                  Aa Zweisam
                </span>
                <span className="tiny muted">{FONTS[k].name}</span>
              </button>
            ))}
          </div>
        </Field>
        <Field label={`Schriftgröße ${Math.round(d.fontScale * 100)} %`}>
          <input type="range" min={0.85} max={1.4} step={0.05} value={d.fontScale} onChange={(e) => setD({ ...d, fontScale: Number(e.target.value) })} onPointerUp={() => set({ fontScale: d.fontScale })} onKeyUp={() => set({ fontScale: d.fontScale })} />
        </Field>
        <Field label="Abstände">
          <Segmented<DesignSettings['density']>
            value={d.density}
            onChange={(density) => set({ density })}
            options={[
              { value: 'compact', label: 'Kompakt' },
              { value: 'normal', label: 'Normal' },
              { value: 'comfy', label: 'Luftig' },
            ]}
          />
        </Field>
        <Field label="Bewegung" help="„Reduziert“ folgt auch der Systemeinstellung „Bewegung reduzieren“.">
          <Segmented<DesignSettings['animations']>
            value={d.animations}
            onChange={(animations) => set({ animations })}
            options={[
              { value: 'full', label: 'Voll' },
              { value: 'reduced', label: 'Reduziert' },
              { value: 'off', label: 'Aus' },
            ]}
          />
        </Field>
        <ToggleRow label="Töne" checked={d.sounds} onChange={(sounds) => set({ sounds })} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Haushalt

interface GeoResult {
  name: string;
  lat: number;
  lon: number;
  detail: string;
  state?: string | null;
}

function Household() {
  const { me } = useSession();
  const h = me.household;
  const [name, setName] = useState(h.name);
  const [tz, setTz] = useState(h.timezone);
  const [geoQ, setGeoQ] = useState('');
  const [geo, setGeo] = useState<GeoResult[] | null>(null);
  // Finanzen stecken im Büro → kein eigener Menüeintrag
  const menuOrder = (o: ModuleKey[]) => fullOrder(o).filter((k) => k !== 'finance');
  const [order, setOrder] = useState<ModuleKey[]>(menuOrder(h.nav.order));
  useEffect(() => setOrder(menuOrder(h.nav.order)), [h.nav.order]);
  const search = async () => {
    if (geoQ.trim().length < 2) return;
    try {
      setGeo(await api<GeoResult[]>('GET', `/api/geocode?q=${encodeURIComponent(geoQ.trim())}`));
    } catch {
      setGeo([]);
    }
  };
  const moveNav = (k: ModuleKey, dir: -1 | 1) => {
    const l = [...order];
    const i = l.indexOf(k);
    const j = i + dir;
    if (j < 1 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
    setOrder(l);
    void saveHousehold({ nav: { order: l } }, 'Menü gespeichert');
  };
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card col" style={{ gap: 12 }}>
        <Field label="Name des Haushalts">
          <div className="row" style={{ gap: 6 }}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
            {name !== h.name && name.trim() && (
              <Button variant="primary" onClick={() => void saveHousehold({ name: name.trim() })}>
                OK
              </Button>
            )}
          </div>
        </Field>
        <Field label="Zeitzone" help="Alle Termine, Erinnerungen und Tageswechsel richten sich danach.">
          <div className="row" style={{ gap: 6 }}>
            <input className="input" value={tz} onChange={(e) => setTz(e.target.value)} list="tz-all" />
            {tz !== h.timezone && (
              <Button variant="primary" onClick={() => void saveHousehold({ timezone: tz.trim() })}>
                OK
              </Button>
            )}
          </div>
          <datalist id="tz-all">
            {(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['Europe/Berlin']).map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </Field>
      </div>
      <div className="card col" style={{ gap: 12 }}>
        <ToggleRow label="Wetter anzeigen" sub={h.location ? h.location.name : 'Ort festlegen'} checked={h.weatherEnabled} onChange={(v) => void saveHousehold({ weatherEnabled: v })} disabled={!h.location} help="Vorhersage des Deutschen Wetterdienstes (DWD-Modell ICON) über Open-Meteo; übertragen wird nur der Ort. Orte gibt es nur in Deutschland." />
        <Field label="Ort">
          <form
            className="row"
            style={{ gap: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <input className="input" value={geoQ} onChange={(e) => setGeoQ(e.target.value)} placeholder={h.location?.name ?? 'Ort oder Postleitzahl'} />
            <IconButton icon="search" label="Suchen" variant="filled" type="submit" />
          </form>
          {geo && geo.length === 0 && <div className="small muted">Nichts gefunden</div>}
          {geo?.map((g) => (
            <button
              key={`${g.lat},${g.lon}`}
              type="button"
              className="settings-item"
              onClick={() => {
                // Bundesland des Ortes gleich für die Feiertage übernehmen (nur wenn noch keins gewählt ist)
                void saveHousehold(
                  { location: { name: g.name, lat: g.lat, lon: g.lon }, weatherEnabled: true, ...(g.state && !h.waste.shift.state ? { waste: { shift: { state: g.state } } } : {}) },
                  `Ort: ${g.name}`,
                );
                setGeo(null);
                setGeoQ('');
              }}
            >
              <Icon name="map-pin" size={18} />
              <span className="grow">
                <span className="strong">{g.name}</span>
                <span className="small muted">{g.detail}</span>
              </span>
            </button>
          ))}
        </Field>
      </div>
      <div className="card col" style={{ gap: 6 }}>
        <div className="row">
          <h3 className="grow">Menü</h3>
          <span className="small muted">Reihenfolge</span>
        </div>
        {order
          .filter((k) => MODULES[k])
          .map((k, i) => (
            <div key={k} className="row nav-order-row">
              <Icon name={MODULES[k].icon} size={18} className="muted" />
              <span className="grow">{MODULES[k].title}</span>
              {k !== 'dashboard' && k !== 'settings' && (
                <>
                  <IconButton icon="chevron-up" label="Nach oben" size="small" disabled={i <= 1} onClick={() => moveNav(k, -1)} />
                  <IconButton icon="chevron-down" label="Nach unten" size="small" disabled={i >= order.length - 1} onClick={() => moveNav(k, 1)} />
                </>
              )}
            </div>
          ))}
        <Button size="small" variant="ghost" onClick={() => void saveHousehold({ nav: { order: [...MODULE_ORDER] } }, 'Menü zurückgesetzt')}>
          Standardreihenfolge
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Module

function MilestoneEditor({
  value,
  scope,
  onScope,
  onSave,
}: {
  value: StarMilestone[];
  scope: 'month' | 'total';
  onScope: (s: 'month' | 'total') => void;
  onSave: (v: StarMilestone[]) => void;
}) {
  const [list, setList] = useState(value);
  useEffect(() => setList(value), [value]);
  const clean = sortMilestones(list.filter((m) => m.at > 0 && m.label.trim()).map((m) => ({ at: m.at, label: m.label.trim() })));
  const dirty = JSON.stringify(clean) !== JSON.stringify(sortMilestones(value));
  const set = (i: number, p: Partial<StarMilestone>) => setList(list.map((m, k) => (k === i ? { ...m, ...p } : m)));
  return (
    <Field label="Zwischenziele" help="Nach so vielen Sternen gibt es etwas – auf dem Board als Linie zwischen den Sternen.">
      <Segmented<'month' | 'total'>
        value={scope}
        onChange={onScope}
        options={[
          { value: 'month', label: 'Je Monat' },
          { value: 'total', label: 'Insgesamt' },
        ]}
      />
      <div className="ms-list">
        {list.map((m, i) => (
          <div key={i} className="ms-row">
            <span className="ms-at">
              <Icon name="star" size={15} />
              <NumInput min={1} max={9999} value={m.at} onChange={(v) => v != null && set(i, { at: v })} aria-label="Sterne" />
            </span>
            <input className="input" value={m.label} onChange={(e) => set(i, { label: e.target.value })} placeholder="z. B. Ein Wunsch frei" maxLength={80} aria-label="Belohnung" />
            <IconButton icon="x" label="Zwischenziel entfernen" onClick={() => setList(list.filter((_, k) => k !== i))} />
          </div>
        ))}
      </div>
      <div className="row">
        <Button size="small" variant="ghost" icon="plus" disabled={list.length >= 12} onClick={() => setList([...list, { at: (clean.at(-1)?.at ?? 0) + 10, label: '' }])}>
          Zwischenziel
        </Button>
        <span className="spacer" />
        {dirty && (
          <Button size="small" variant="primary" onClick={() => onSave(clean)}>
            Speichern
          </Button>
        )}
      </div>
    </Field>
  );
}

function ListEditor({ value, onSave, suggestions, label }: { value: string[]; onSave: (v: string[]) => void; suggestions?: string[]; label: string }) {
  const [list, setList] = useState(value);
  const [text, setText] = useState('');
  useEffect(() => setList(value), [value]);
  const dirty = JSON.stringify(list) !== JSON.stringify(value);
  return (
    <Field label={label}>
      <div className="chips">
        {list.map((c) => (
          <span key={c} className="chip" aria-pressed>
            {c}
            <button type="button" className="chip-x" aria-label={`${c} entfernen`} onClick={() => setList(list.filter((x) => x !== c))}>
              <Icon name="x" size={13} />
            </button>
          </span>
        ))}
      </div>
      <form
        className="row"
        style={{ gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          const t = text.trim();
          if (t && !list.includes(t)) setList([...list, t]);
          setText('');
        }}
      >
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Neu …" maxLength={40} />
        <IconButton icon="plus" label="Hinzufügen" variant="filled" type="submit" />
      </form>
      <div className="row">
        {suggestions && JSON.stringify(list) !== JSON.stringify(suggestions) && (
          <Button size="small" variant="ghost" onClick={() => setList(suggestions)}>
            Standard
          </Button>
        )}
        <span className="spacer" />
        {dirty && (
          <Button size="small" variant="primary" onClick={() => onSave(list)} disabled={!list.length}>
            Speichern
          </Button>
        )}
      </div>
    </Field>
  );
}

function Modules() {
  const { me, members } = useSession();
  const h = me.household;
  const [open, setOpen] = useState<string | null>(null);
  const block = (key: string, title: string, icon: string, body: ReactNode) => (
    <div className="card">
      <button type="button" className="settings-item" onClick={() => setOpen(open === key ? null : key)} aria-expanded={open === key}>
        <span className="settings-ico">
          <Icon name={icon} size={20} />
        </span>
        <span className="grow strong">{title}</span>
        <Icon name={open === key ? 'chevron-up' : 'chevron-down'} size={18} className="muted" />
      </button>
      {open === key && <div className="col" style={{ gap: 12, marginTop: 10 }}>{body}</div>}
    </div>
  );
  const pct = h.finance.defaultPercent ?? Object.fromEntries(members.map((m) => [m.id, 50]));
  return (
    <div className="col" style={{ gap: 10 }}>
      {block(
        'tasks',
        'Aufgaben',
        'check-circle',
        <ListEditor label="Kategorien" value={h.tasks.categories} suggestions={TASK_CATEGORIES} onSave={(categories) => void saveHousehold({ tasks: { categories } })} />,
      )}
      {block(
        'shopping',
        'Einkauf & Scanner',
        'shopping-cart',
        <>
          <Field label="Wenn ein Produkt schon auf der Liste steht" help="Gilt für Scans am Wandtablet und am Handy.">
            <Segmented
              value={h.shopping.scanRule}
              onChange={(scanRule) => void saveHousehold({ shopping: { scanRule } })}
              options={[
                { value: 'increment', label: 'Menge +1' },
                { value: 'ignore', label: 'Nichts tun' },
                { value: 'separate', label: 'Neu eintragen' },
              ]}
            />
          </Field>
          <ToggleRow
            label="Unbekannte Barcodes online nachschlagen"
            checked={h.shopping.productLookup}
            onChange={(productLookup) => void saveHousehold({ shopping: { productLookup } })}
            help="Fragt Open Food Facts nach dem Produktnamen. Übertragen wird nur der Barcode. Gefundene Namen werden dir zur Bestätigung angezeigt, nie automatisch übernommen."
          />
          <ListEditor label="Kategorien (Reihenfolge wie im Laden)" value={h.shopping.categories} suggestions={SHOPPING_CATEGORIES} onSave={(categories) => void saveHousehold({ shopping: { categories } })} />
        </>,
      )}
      {block(
        'waste',
        'Müll',
        'trash-2',
        <>
          <div className="grid-2">
            <Field label="Erinnerung am Vorabend">
              <input className="input" type="time" value={h.waste.reminderTimes.eve} onChange={(e) => e.target.value && void saveHousehold({ waste: { reminderTimes: { eve: e.target.value } } })} />
            </Field>
            <Field label="Erinnerung am Abholtag">
              <input className="input" type="time" value={h.waste.reminderTimes.day} onChange={(e) => e.target.value && void saveHousehold({ waste: { reminderTimes: { day: e.target.value } } })} />
            </Field>
          </div>
          <ToggleRow label="Feiertage berücksichtigen" checked={h.waste.shift.enabled} onChange={(enabled) => void saveHousehold({ waste: { shift: { enabled } } })} />
          {h.waste.shift.enabled && (
            <Field label="Bundesland">
              <select className="input" value={h.waste.shift.state ?? ''} onChange={(e) => void saveHousehold({ waste: { shift: { state: e.target.value || null } } })}>
                <option value="">nur bundesweite Feiertage</option>
                {Object.entries(STATES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>,
      )}
      {block(
        'meals',
        'Essen',
        'utensils',
        <>
          <ToggleRow label="Mahlzeiten getrennt planen" sub="Frühstück, Mittag, Abend" checked={h.meals.useSlots} onChange={(useSlots) => void saveHousehold({ meals: { useSlots } })} />
          {h.meals.useSlots && (
            <Chips
              multi
              value={h.meals.slots}
              onChange={(s) => {
                const next = h.meals.slots.includes(s) ? h.meals.slots.filter((x) => x !== s) : (['breakfast', 'lunch', 'dinner'] as const).filter((x) => x === s || h.meals.slots.includes(x));
                if (next.length) void saveHousehold({ meals: { slots: next } });
              }}
              options={[
                { value: 'breakfast', label: 'Frühstück' },
                { value: 'lunch', label: 'Mittag' },
                { value: 'dinner', label: 'Abend' },
              ]}
            />
          )}
        </>,
      )}
      {block(
        'stars',
        'Gute Nudel Board',
        'star',
        <>
          <Field label="Board">
            <Segmented
              value={h.stars.boardStyle}
              onChange={(boardStyle) => void saveHousehold({ stars: { boardStyle } })}
              options={[
                { value: 'cork', label: 'Kork' },
                { value: 'felt', label: 'Filz' },
                { value: 'chalk', label: 'Tafel' },
                { value: 'linen', label: 'Leinen' },
                { value: 'night', label: 'Nacht' },
              ]}
            />
          </Field>
          <Field label="Sternfarbe">
            <Segmented
              value={h.stars.starColor}
              onChange={(starColor) => void saveHousehold({ stars: { starColor } })}
              options={[
                { value: 'gold', label: 'Gold' },
                { value: 'rose', label: 'Rosé' },
                { value: 'silver', label: 'Silber' },
                { value: 'rainbow', label: 'Regenbogen' },
              ]}
            />
          </Field>
          <Field label="Monatsziel">
            <NumInput nullable min={1} max={500} value={h.stars.monthlyGoal ?? null} placeholder="kein Ziel" onChange={(v) => void saveHousehold({ stars: { monthlyGoal: v } })} />
          </Field>
          <MilestoneEditor
            value={h.stars.milestones ?? []}
            scope={h.stars.milestoneScope ?? 'month'}
            onScope={(milestoneScope) => void saveHousehold({ stars: { milestoneScope } })}
            onSave={(milestones) => void saveHousehold({ stars: { milestones } })}
          />
          <ToggleRow label="Konfetti" checked={h.stars.confetti} onChange={(confetti) => void saveHousehold({ stars: { confetti } })} />
          <ToggleRow label="Ton" checked={h.stars.sound} onChange={(sound) => void saveHousehold({ stars: { sound } })} />
          <ToggleRow label="Lob-Formulare vergeben Sterne" checked={h.stars.praiseStars} onChange={(praiseStars) => void saveHousehold({ stars: { praiseStars } })} />
          <ListEditor label="Schnellgründe" value={h.stars.quickReasons} onSave={(quickReasons) => void saveHousehold({ stars: { quickReasons } })} />
        </>,
      )}
      {block(
        'finance',
        'Finanzen & Belege',
        'wallet',
        <>
          {members.length > 1 && (
            <Field label="Standard-Aufteilung gemeinsamer Ausgaben">
              <Segmented
                value={h.finance.defaultSplit}
                onChange={(defaultSplit) => void saveHousehold({ finance: { defaultSplit, ...(defaultSplit === 'percent' ? { defaultPercent: pct } : {}) } })}
                options={[
                  { value: 'equal', label: 'Hälfte' },
                  { value: 'percent', label: 'Prozent' },
                ]}
              />
              {h.finance.defaultSplit === 'percent' && (
                <PercentEditor value={pct} onSave={(defaultPercent) => void saveHousehold({ finance: { defaultPercent } })} />
              )}
            </Field>
          )}
          <Field label="Belegerkennung" help="Lokal: Texterkennung auf dem eigenen Server, nichts verlässt das Haus. ChatGPT oder Claude: genauer, das Belegbild wird dafür an OpenAI bzw. Anthropic übertragen. Erkannte Werte werden immer erst zur Prüfung angezeigt.">
            <Segmented
              value={h.receipts.engine}
              onChange={async (engine) => {
                if (engine === 'claude' && !(await confirmDialog({ title: 'Belege mit Claude erkennen?', text: 'Belegbilder werden dann zur Erkennung an Anthropic (Claude) übertragen.', ok: 'Einverstanden' }))) return;
                if (engine === 'openai' && !(await confirmDialog({ title: 'Belege mit ChatGPT erkennen?', text: 'Belegbilder werden dann zur Erkennung an OpenAI (ChatGPT) übertragen.', ok: 'Einverstanden' }))) return;
                void saveHousehold({ receipts: { engine } });
              }}
              options={[
                { value: 'local', label: 'Lokal' },
                { value: 'openai', label: 'ChatGPT' },
                { value: 'claude', label: 'Claude' },
                { value: 'off', label: 'Aus' },
              ]}
            />
            {((h.receipts.engine === 'claude' && !me.features.receiptsClaude) || (h.receipts.engine === 'openai' && !me.features.receiptsOpenai)) && <div className="small" style={{ color: 'var(--warn)' }}>Noch kein Schlüssel hinterlegt (Verbindungen).</div>}
            {h.receipts.engine === 'local' && !me.features.receiptsLocal && <div className="small" style={{ color: 'var(--warn)' }}>Lokale Erkennung ist auf diesem Server nicht installiert.</div>}
          </Field>
        </>,
      )}
      {block(
        'documents',
        'Pinnwand & Dokumente',
        'sticky-note',
        <ToggleRow label="Dokumente-Bereich" sub="Wichtige Unterlagen mit Ablaufdatum" checked={h.documents.enabled} onChange={(enabled) => void saveHousehold({ documents: { enabled } })} />,
      )}
    </div>
  );
}

function PercentEditor({ value, onSave }: { value: Record<string, number>; onSave: (v: Record<string, number>) => void }) {
  const { members } = useSession();
  const [v, setV] = useState(value);
  const ids = members.map((m) => m.id);
  const a = v[ids[0]] ?? 50;
  return (
    <div className="col" style={{ gap: 6, marginTop: 8 }}>
      <input type="range" min={0} max={100} step={5} value={a} onChange={(e) => setV({ [ids[0]]: Number(e.target.value), [ids[1]]: 100 - Number(e.target.value) })} />
      <div className="row small">
        <span className="grow">
          {members[0].name}: {a} %
        </span>
        <span>
          {members[1].name}: {100 - a} %
        </span>
      </div>
      {JSON.stringify(v) !== JSON.stringify(value) && (
        <Button size="small" variant="primary" onClick={() => onSave(v)}>
          Übernehmen
        </Button>
      )}
    </div>
  );
}
