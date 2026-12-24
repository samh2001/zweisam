/** „Auch im Hintergrund“: die kostenlose App OwnTracks sendet den Standort direkt an den eigenen Server, auch bei geschlossener App. */
import { useState } from 'react';
import type { PersonLocation } from '@shared/types';
import { act } from '../../lib/actions';
import { ago } from '../../lib/format';
import { toast } from '../../lib/toast';
import { Icon } from '../../ui/icons';
import { Button, Help, Segmented, Sheet } from '../../ui/kit';

interface Access {
  url: string;
  username: string;
  password: string;
}

const IOS = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STORE = IOS ? 'https://apps.apple.com/app/owntracks/id692424691' : 'https://play.google.com/store/apps/details?id=org.owntracks.android';

function configLink(a: Access, mode: 'eco' | 'live') {
  const c = {
    _type: 'configuration',
    mode: 3,
    url: a.url,
    auth: true,
    username: a.username,
    password: a.password,
    deviceId: 'handy',
    monitoring: mode === 'live' ? 2 : 1,
    locatorInterval: mode === 'live' ? 30 : 180,
    locatorDisplacement: mode === 'live' ? 25 : 100,
    cmd: false,
    remoteConfiguration: false,
  };
  return `owntracks:///config?inline=${encodeURIComponent(btoa(JSON.stringify(c)))}`;
}

export function BackgroundRow({ state }: { state: PersonLocation['background'] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="settings-item" onClick={() => setOpen(true)}>
        <span className="grow">
          <span className="strong">Auch im Hintergrund</span>
          <span className="small muted">{!state ? 'aus' : state.lastAt ? `an · zuletzt ${ago(state.lastAt)}` : 'eingerichtet, noch nichts angekommen'}</span>
        </span>
        <Icon name="chevron-right" size={18} className="muted" />
      </button>
      {open && <BackgroundSheet on={!!state} onClose={() => setOpen(false)} />}
    </>
  );
}

function BackgroundSheet({ on, onClose }: { on: boolean; onClose: () => void }) {
  const [mode, setMode] = useState<'eco' | 'live'>('live');
  const [access, setAccess] = useState<Access | null>(null);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    const r = await act<Access>('POST', '/api/location/sender', {}, { topics: ['location'], label: 'Hintergrund' });
    setBusy(false);
    if (r.ok && r.data) setAccess(r.data);
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={
        <>
          Auch im Hintergrund{' '}
          <Help>
            Eine Web-App darf den Standort nur senden, solange sie offen ist. Die kostenlose App OwnTracks sendet ihn auch danach – direkt an euren eigenen Server, ohne Konto. Beim Einrichten den
            Standortzugriff auf „Immer“ stellen.
          </Help>
        </>
      }
      footer={
        on ? (
          <Button
            variant="ghost"
            icon="x"
            onClick={async () => {
              const r = await act('DELETE', '/api/location/sender', undefined, { topics: ['location'], label: 'Hintergrund', ok: 'Ausgeschaltet' });
              if (r.ok) onClose();
            }}
          >
            Ausschalten
          </Button>
        ) : undefined
      }
    >
      <ol className="bg-steps">
        <li>
          <span className="grow strong">OwnTracks laden</span>
          <a className="btn small" href={STORE} target="_blank" rel="noreferrer">
            {IOS ? 'App Store' : 'Play Store'}
          </a>
        </li>
        <li>
          <span className="grow strong">Genauigkeit</span>
          <Segmented
            value={mode}
            onChange={setMode}
            label="Genauigkeit"
            options={[
              { value: 'live', label: 'Live' },
              { value: 'eco', label: 'Akku sparen' },
            ]}
          />
        </li>
        <li>
          <span className="grow strong">Verbinden</span>
          {access ? (
            <a className="btn small primary" href={configLink(access, mode)}>
              In OwnTracks öffnen
            </a>
          ) : (
            <Button size="small" variant="primary" loading={busy} onClick={() => void create()}>
              {on ? 'Neu verbinden' : 'Zugang erstellen'}
            </Button>
          )}
        </li>
      </ol>
      {access && (
        <details className="bg-manual">
          <summary>Von Hand eintragen</summary>
          {(
            [
              ['Modus', 'HTTP'],
              ['URL', access.url],
              ['Benutzer', access.username],
              ['Passwort', access.password],
            ] as const
          ).map(([k, v]) => (
            <button key={k} type="button" className="bg-val" onClick={() => void navigator.clipboard?.writeText(v).then(() => toast(`${k} kopiert`))}>
              <span className="muted small">{k}</span>
              <span className="ellipsis">{v}</span>
              <Icon name="copy" size={15} className="muted" />
            </button>
          ))}
        </details>
      )}
    </Sheet>
  );
}
