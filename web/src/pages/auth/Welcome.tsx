/** Nach der Einrichtung: kurze Checkliste der nächsten Schritte – alles optional, jederzeit später in den Einstellungen. */
import type { CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PALETTES } from '@shared/settings';
import { useSession } from '../../lib/session';
import { Mascot } from '../../ui/Mascot';
import { Icon } from '../../ui/icons';
import { Button } from '../../ui/kit';
import { saveHousehold } from '../settings/Settings';

interface Step {
  icon: string;
  title: string;
  sub: string;
  to: string;
  done: boolean;
  hidden?: boolean;
}

export default function Welcome() {
  const { me, members } = useSession();
  const nav = useNavigate();
  const u = me.user;
  const h = me.household;
  const steps: Step[] = [
    { icon: 'users', title: 'Partner einladen', sub: 'Link oder QR-Code', to: '/einstellungen/personen', done: members.length >= 2 },
    { icon: 'lock', title: 'PIN festlegen', sub: 'Schützt Finanzen und Privates am Wandtablet', to: '/einstellungen/profil', done: !!u?.hasPin },
    { icon: 'calendar', title: 'Google Kalender verbinden', sub: 'Termine beider Personen zusammen', to: '/einstellungen/kalender', done: false, hidden: !me.features.google },
    { icon: 'map-pin', title: 'Ort fürs Wetter', sub: 'Optional', to: '/einstellungen/haushalt', done: !!h.location },
    { icon: 'trash-2', title: 'Müllkalender anlegen', sub: 'Von Hand oder als Kalenderdatei importieren', to: '/muell', done: false },
    { icon: 'bell', title: 'Benachrichtigungen', sub: 'Push auf diesem Handy aktivieren', to: '/einstellungen/benachrichtigungen', done: false },
    { icon: 'tablet', title: 'Wandtablet einrichten', sub: 'Am Tablet anmelden und dort „Als Wandtablet einrichten“', to: '/einstellungen/wandtablet', done: false },
  ];
  return (
    <div className="welcome">
      <div className="center col" style={{ gap: 6, marginBottom: 18 }}>
        <Mascot mood="cheer" size={112} className="m-float" />
        <h1>Willkommen{u ? `, ${u.name.split(' ')[0]}` : ''}!</h1>
        <div className="muted">Ein paar Dinge, die das Zuhause komplett machen – alles optional.</div>
      </div>

      <div className="card col" style={{ gap: 10, marginBottom: 14 }}>
        <div className="strong">Farbwelt</div>
        <div className="palette-grid">
          {(Object.keys(PALETTES) as Array<keyof typeof PALETTES>).map((k) => (
            <button key={k} type="button" className="palette-pick" aria-pressed={h.design.palette === k} onClick={() => void saveHousehold({ design: { palette: k, accent: null } }, `Farbwelt ${PALETTES[k].name}`)}>
              <span className="palette-dot" style={{ background: PALETTES[k].accent } as CSSProperties} />
              {PALETTES[k].name}
            </button>
          ))}
        </div>
      </div>

      <div className="settings-list">
        {steps
          .filter((s) => !s.hidden)
          .map((s) => (
            <Link key={s.title} to={s.to} className={`settings-item${s.done ? ' done' : ''}`}>
              <span className="settings-ico">
                <Icon name={s.done ? 'check' : s.icon} size={20} />
              </span>
              <span className="grow">
                <span className="strong">{s.title}</span>
                <span className="small muted">{s.done ? 'erledigt' : s.sub}</span>
              </span>
              <Icon name="chevron-right" size={18} className="muted" />
            </Link>
          ))}
      </div>
      <Button variant="primary" size="big" block onClick={() => nav('/')} style={{ marginTop: 18 }}>
        Los geht’s
      </Button>
    </div>
  );
}
