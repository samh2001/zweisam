/** Personen (Einladung per Link/QR), Wandtablet-Einstellungen, Geräte, Anmeldungen. */
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { Me } from '@shared/types';
import type { ModuleKey, WallSettings } from '@shared/settings';
import { MODULES, MODULE_ORDER } from '@shared/settings';
import { act } from '../../lib/actions';
import { ApiError, api, errorText } from '../../lib/api';
import { qc, useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { listCameras } from '../../lib/scanner';
import { toast, toastError } from '../../lib/toast';
import { ago, when } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Avatar, Button, Empty, Field, IconButton, Segmented, Sheet, Skeleton, ToggleRow, confirmDialog, NumInput } from '../../ui/kit';
import { CodeField } from '../auth/Login';
import { PasswordInput } from '../auth/PasswordInput';

// ---------------------------------------------------------------- Personen

export function PeopleSettings() {
  const { members, me, isWall } = useSession();
  const [invite, setInvite] = useState<{ url: string; expiresAt: string; qr: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<{ code: string; url: string; expiresAt: string }>('POST', '/api/invites', {});
      const qr = await QRCode.toDataURL(r.url, { margin: 1, width: 280 });
      setInvite({ url: r.url, expiresAt: r.expiresAt, qr });
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card col" style={{ gap: 10 }}>
        {members.map((m) => (
          <div key={m.id} className="row">
            <Avatar person={m} />
            <div className="grow">
              <div className="strong">
                {m.name}
                {m.id === me.user?.id ? ' (du)' : ''}
              </div>
              <div className="small muted">
                @{m.username}
                {m.hasPin ? ' · PIN festgelegt' : ' · keine PIN'}
              </div>
            </div>
          </div>
        ))}
      </div>
      {members.length < 2 && !isWall && (
        <div className="card col" style={{ gap: 12 }}>
          <div className="strong">Zweite Person einladen</div>
          {!invite ? (
            <Button variant="primary" icon="qr-code" onClick={() => void create()} loading={busy}>
              Einladung erstellen
            </Button>
          ) : (
            <>
              <div className="center">
                <img src={invite.qr} alt="QR-Code der Einladung" width={220} height={220} style={{ borderRadius: 12, background: '#fff', padding: 8 }} />
              </div>
              <div className="small muted center">Mit der Handykamera scannen · gültig bis {when(invite.expiresAt)} · nur einmal nutzbar</div>
              <div className="row" style={{ gap: 6 }}>
                <input className="input" readOnly value={invite.url} onFocus={(e) => e.target.select()} />
                <IconButton
                  icon="copy"
                  label="Link kopieren"
                  variant="filled"
                  onClick={() => void navigator.clipboard?.writeText(invite.url).then(() => toast('Link kopiert'), () => toastError('Kopieren nicht möglich'))}
                />
              </div>
              {'share' in navigator && (
                <Button icon="send" onClick={() => void navigator.share({ title: 'Einladung zu Zweisam', url: invite.url }).catch(() => undefined)}>
                  Teilen
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Wandtablet-Einstellungen

function WallEditor({ id, settings, local }: { id: string; settings: WallSettings; local: boolean }) {
  const [s, setS] = useState(settings);
  const [cams, setCams] = useState<Array<{ id: string; label: string }>>([]);
  useEffect(() => setS(settings), [settings]);
  useEffect(() => {
    if (local && s.scanner.camera) void listCameras().then(setCams);
  }, [local, s.scanner.camera]);
  const save = (patch: Record<string, unknown>, ok = 'Gespeichert') => {
    void act('PUT', `/api/devices/${id}/settings`, patch, { topics: ['devices', 'me'], label: 'Wandtablet', ok });
  };
  const set = <K extends keyof WallSettings>(k: K, v: WallSettings[K]) => {
    setS({ ...s, [k]: v });
    save({ [k]: v });
  };
  const sub = <K extends 'scanner' | 'night' | 'pinFor'>(k: K, patch: Partial<WallSettings[K]>) => {
    setS({ ...s, [k]: { ...s[k], ...patch } });
    save({ [k]: patch });
  };
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="card col" style={{ gap: 10 }}>
        <Field label="Name">
          <input className="input" value={s.name} maxLength={40} onChange={(e) => setS({ ...s, name: e.target.value })} onBlur={() => s.name.trim() && s.name !== settings.name && save({ name: s.name.trim() })} />
        </Field>
      </div>

      <div className="card col" style={{ gap: 10 }}>
        <h3>Privatsphäre</h3>
        <Field label="Private Einträge am Tablet">
          <Segmented<WallSettings['privateVisibility']>
            value={s.privateVisibility}
            onChange={(v) => set('privateVisibility', v)}
            options={[
              { value: 'hide', label: 'Verbergen' },
              { value: 'busy', label: '„Beschäftigt“' },
              { value: 'show', label: 'Anzeigen' },
            ]}
          />
        </Field>
        <ToggleRow label="Finanzbeträge sichtbar" sub={s.financeAmounts ? 'ohne PIN sichtbar' : 'nur nach PIN'} checked={s.financeAmounts} onChange={(v) => set('financeAmounts', v)} />
        <div className="small muted strong" style={{ marginTop: 6 }}>
          PIN verlangen für
        </div>
        <ToggleRow label="Finanzen" checked={s.pinFor.finance} onChange={(v) => sub('pinFor', { finance: v })} />
        <ToggleRow label="Einstellungen" checked={s.pinFor.settings} onChange={(v) => sub('pinFor', { settings: v })} />
        <ToggleRow label="Private Einträge" checked={s.pinFor.private} onChange={(v) => sub('pinFor', { private: v })} />
        <ToggleRow label="Löschen" checked={s.pinFor.delete} onChange={(v) => sub('pinFor', { delete: v })} />
      </div>

      <div className="card col" style={{ gap: 10 }}>
        <h3>Barcode-Scanner</h3>
        <ToggleRow label="Scanner aktiv" checked={s.scanner.enabled} onChange={(v) => sub('scanner', { enabled: v })} />
        {s.scanner.enabled && (
          <>
            <ToggleRow label="Handscanner (USB/Bluetooth)" sub="Tippt wie eine Tastatur – stört Eingabefelder nicht" checked={s.scanner.hid} onChange={(v) => sub('scanner', { hid: v })} />
            <ToggleRow label="Kamera dauerhaft" sub="Erkennt Codes vor der Kamera im Hintergrund" checked={s.scanner.camera} onChange={(v) => sub('scanner', { camera: v })} />
            {s.scanner.camera && local && cams.length > 1 && (
              <Field label="Kamera">
                <select className="input" value={s.scanner.cameraId ?? ''} onChange={(e) => sub('scanner', { cameraId: e.target.value || null })}>
                  <option value="">Automatisch (Rückkamera)</option>
                  {cams.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {s.scanner.camera && (
              <div className="grid-2">
                <Field label="Bildabstand (ms)" help="Kleiner = schneller, aber mehr Rechenlast.">
                  <NumInput min={150} max={2000} value={s.scanner.interval} onChange={(v) => v !== null && (setS({ ...s, scanner: { ...s.scanner, interval: v } }), sub('scanner', { interval: v }))} />
                </Field>
                <Field label="Sperre gleicher Code (s)" help="So lange muss ein Code aus dem Bild verschwunden sein, bevor er erneut zählt.">
                  <NumInput min={1} max={30} value={s.scanner.cooldown} onChange={(v) => v !== null && (setS({ ...s, scanner: { ...s.scanner, cooldown: v } }), sub('scanner', { cooldown: v }))} />
                </Field>
              </div>
            )}
            <ToggleRow label="Piepton" checked={s.scanner.sound} onChange={(v) => sub('scanner', { sound: v })} />
          </>
        )}
      </div>

      <div className="card col" style={{ gap: 10 }}>
        <h3>Dauerbetrieb</h3>
        <ToggleRow label="Bildschirm wach halten" checked={s.wakeLock} onChange={(v) => set('wakeLock', v)} />
        <ToggleRow label="Nachtmodus (gedimmt)" checked={s.night.enabled} onChange={(v) => sub('night', { enabled: v })} />
        {s.night.enabled && (
          <>
            <div className="grid-2">
              <Field label="Von">
                <input className="input" type="time" value={s.night.from} onChange={(e) => e.target.value && sub('night', { from: e.target.value })} />
              </Field>
              <Field label="Bis">
                <input className="input" type="time" value={s.night.to} onChange={(e) => e.target.value && sub('night', { to: e.target.value })} />
              </Field>
            </div>
            <Field label={`Abdunkeln ${Math.round(s.night.dim * 100)} %`}>
              <input type="range" min={0.1} max={0.85} step={0.05} value={s.night.dim} onChange={(e) => setS({ ...s, night: { ...s.night, dim: Number(e.target.value) } })} onPointerUp={() => sub('night', { dim: s.night.dim })} />
            </Field>
          </>
        )}
        <div className="grid-2">
          <Field label="Zur Übersicht nach (Min.)" help="0 = aus">
            <NumInput min={0} max={120} value={s.idleReturnMinutes} onChange={(v) => v !== null && (setS({ ...s, idleReturnMinutes: v }), save({ idleReturnMinutes: v }))} />
          </Field>
          <Field label="Person abwählen nach (s)">
            <NumInput min={15} max={600} value={s.personTimeoutSec} onChange={(v) => v !== null && (setS({ ...s, personTimeoutSec: v }), save({ personTimeoutSec: v }))} />
          </Field>
        </div>
      </div>

      <div className="card col" style={{ gap: 4 }}>
        <h3 style={{ marginBottom: 6 }}>Module am Tablet</h3>
        {MODULE_ORDER.filter((k) => k !== 'dashboard' && k !== 'settings' && k !== 'chat' && k !== 'location').map((k: ModuleKey) => (
          <ToggleRow key={k} icon={MODULES[k].icon} label={MODULES[k].title} checked={s.modules[k] !== false} onChange={(v) => set('modules', { ...s.modules, [k]: v })} />
        ))}
      </div>
    </div>
  );
}

export function WallSettingsPage() {
  const { me } = useSession();
  const [leave, setLeave] = useState(false);
  if (!me.device) return null;
  return (
    <div className="col" style={{ gap: 14 }}>
      <WallEditor id={me.device.id} settings={me.device.settings} local />
      <Button variant="ghost" icon="log-out" onClick={() => setLeave(true)}>
        Tablet wieder persönlich nutzen
      </Button>
      {leave && <LeaveSheet onClose={() => setLeave(false)} />}
    </div>
  );
}

function LeaveSheet({ onClose }: { onClose: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  return (
    <Sheet
      open
      onClose={onClose}
      title="Persönlich anmelden"
      footer={
        <Button
          variant="primary"
          block
          loading={busy}
          disabled={!username || !password}
          onClick={async () => {
            setBusy(true);
            try {
              const me = await api<Me>('POST', '/api/wall/leave', { username, password, removeDevice: remove, ...(code ? { code } : {}) });
              qc.clear();
              localStorage.removeItem('zw.wall');
              qc.setQueryData(['me'], me);
              location.href = '/';
            } catch (e) {
              if (e instanceof ApiError && e.code === 'code_required') setCode('');
              else toastError(errorText(e));
              setBusy(false);
            }
          }}
        >
          Anmelden
        </Button>
      }
    >
      <Field label="Anmeldename">
        <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" />
      </Field>
      <Field label="Passwort">
        <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
      </Field>
      {code !== null && <CodeField value={code} onChange={setCode} />}
      <ToggleRow label="Wandtablet-Einstellungen löschen" checked={remove} onChange={setRemove} />
    </Sheet>
  );
}

// ---------------------------------------------------------------- Geräte (vom Handy aus)

interface Device {
  id: string;
  name: string;
  createdAt: string;
  lastSeen: string;
  settings: WallSettings;
}

export function DevicesSettings() {
  const q = useApi<Device[]>(['devices'], '/api/devices');
  const [open, setOpen] = useState<string | null>(null);
  const [setup, setSetup] = useState(false);
  const dev = q.data?.find((d) => d.id === open);
  return (
    <div className="col" style={{ gap: 14 }}>
      {q.isLoading && <Skeleton rows={2} />}
      {q.data && q.data.length === 0 && <Empty icon="tablet" title="Noch kein Wandtablet" />}
      {q.data?.map((d) => (
        <div key={d.id} className="card row">
          <Icon name="tablet" size={22} />
          <div className="grow">
            <div className="strong">{d.name}</div>
            <div className="small muted">zuletzt aktiv {ago(d.lastSeen)}</div>
          </div>
          <Button size="small" onClick={() => setOpen(open === d.id ? null : d.id)}>
            {open === d.id ? 'Schließen' : 'Einstellen'}
          </Button>
          <IconButton
            icon="trash-2"
            label="Gerät entfernen"
            size="small"
            onClick={async () => {
              if (await confirmDialog({ title: `„${d.name}“ entfernen?`, text: 'Das Tablet wird abgemeldet und muss neu eingerichtet werden.', ok: 'Entfernen', danger: true }))
                void act('DELETE', `/api/devices/${d.id}`, undefined, { topics: ['devices'], label: 'Gerät entfernen', ok: 'Entfernt' });
            }}
          />
        </div>
      ))}
      {dev && <WallEditor id={dev.id} settings={dev.settings} local={false} />}
      <div className="card col" style={{ gap: 10 }}>
        <div className="strong">Dieses Gerät als Wandtablet einrichten</div>
        <div className="small muted">Du wirst hier abgemeldet. Das Gerät zeigt danach den Haushalt für beide; Sensibles nur mit PIN.</div>
        <Button icon="tablet" onClick={() => setSetup(true)}>
          Als Wandtablet einrichten
        </Button>
      </div>
      {setup && <SetupWallSheet onClose={() => setSetup(false)} />}
    </div>
  );
}

function SetupWallSheet({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('Wandtablet');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      open
      onClose={onClose}
      title="Wandtablet einrichten"
      footer={
        <Button
          variant="primary"
          block
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const me = await api<Me>('POST', '/api/wall/setup', { name: name.trim() || 'Wandtablet' });
              qc.clear();
              localStorage.removeItem('zw.cache.v1');
              qc.setQueryData(['me'], me);
              location.href = '/';
            } catch (e) {
              toastError(errorText(e));
              setBusy(false);
            }
          }}
        >
          Einrichten
        </Button>
      }
    >
      <Field label="Name">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
      </Field>
      <ul className="small muted" style={{ paddingLeft: 18, margin: 0 }}>
        <li>Für Dauerbetrieb: Energiesparen und automatische Sperre am Gerät ausschalten.</li>
        <li>Im Browser „Zum Startbildschirm“ bzw. Vollbild verwenden.</li>
        <li>Damit Finanzen und Privates geschützt sind, braucht jede Person eine PIN (Profil).</li>
      </ul>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Anmeldungen

interface SessionRow {
  id: string;
  kind: 'user' | 'wall';
  current: boolean;
  createdAt: string;
  lastSeen: string;
  userAgent: string | null;
  deviceName: string | null;
}

function uaLabel(ua: string | null): string {
  if (!ua) return 'Unbekanntes Gerät';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Gerät';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${br} auf ${os}`;
}

export function SessionsSettings() {
  const q = useApi<SessionRow[]>(['sessions'], '/api/sessions');
  return (
    <div className="col" style={{ gap: 10 }}>
      {q.isLoading && <Skeleton rows={3} />}
      {q.data?.map((s) => (
        <div key={s.id} className="card row">
          <Icon name={s.kind === 'wall' ? 'tablet' : 'smartphone'} size={22} />
          <div className="grow">
            <div className="strong">
              {s.kind === 'wall' ? (s.deviceName ?? 'Wandtablet') : uaLabel(s.userAgent)}
              {s.current && <span className="badge accent" style={{ marginLeft: 6 }}>dieses Gerät</span>}
            </div>
            <div className="small muted">
              aktiv {ago(s.lastSeen)} · seit {when(s.createdAt)}
            </div>
          </div>
          {!s.current && (
            <Button
              size="small"
              variant="ghost"
              onClick={async () => {
                if (await confirmDialog({ title: 'Abmelden?', text: 'Das Gerät muss sich danach neu anmelden.', ok: 'Abmelden', danger: true }))
                  void act('DELETE', `/api/sessions/${s.id}`, undefined, { topics: ['sessions', 'devices'], label: 'Abmelden', ok: 'Abgemeldet' });
              }}
            >
              Abmelden
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
