/** Zwei-Faktor-Anmeldung: einrichten (Passwort → App verbinden → Notfallcodes) und ausschalten */
import { useState } from 'react';
import { act } from '../../lib/actions';
import { useSession } from '../../lib/session';
import { toast } from '../../lib/toast';
import { Icon } from '../../ui/icons';
import { Button, Field, Help, Sheet } from '../../ui/kit';
import { PasswordInput } from '../auth/PasswordInput';

export function TwoFactorRow() {
  const { me } = useSession();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="settings-item" onClick={() => setOpen(true)}>
        <span className="settings-ico">
          <Icon name="shield-check" size={20} />
        </span>
        <span className="grow">
          <span className="strong">Zwei-Faktor-Anmeldung</span>
          <span className="small muted">{me.twoFactor ? 'an' : 'aus'}</span>
        </span>
        <Icon name="chevron-right" size={18} className="muted" />
      </button>
      {open && <TwoFactorSheet initial={me.twoFactor} onClose={() => setOpen(false)} />}
    </>
  );
}

function TwoFactorSheet({ initial, onClose }: { initial: boolean; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [setup, setSetup] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    await f();
    setBusy(false);
  };
  const opts = { topics: ['me'], label: 'Zwei-Faktor-Anmeldung' };
  const start = () =>
    run(async () => {
      const r = await act<{ secret: string; uri: string }>('POST', '/api/me/2fa/start', { password }, { ...opts, topics: [] });
      if (!r.ok) return;
      const { default: QRCode } = await import('qrcode');
      setSetup({ ...r.data, qr: await QRCode.toDataURL(r.data.uri, { margin: 1, width: 440 }) });
    });
  const confirm = () =>
    run(async () => {
      const r = await act<{ recovery: string[] }>('POST', '/api/me/2fa/confirm', { code }, opts);
      if (r.ok) setRecovery(r.data.recovery);
    });
  const off = () =>
    run(async () => {
      const r = await act('POST', '/api/me/2fa/off', { password }, { ...opts, ok: 'Zwei-Faktor-Anmeldung aus' });
      if (r.ok) onClose();
    });
  const copy = (t: string) => void navigator.clipboard?.writeText(t).then(() => toast('Kopiert'));

  return (
    <Sheet
      open
      onClose={onClose}
      title={
        recovery ? (
          'Notfallcodes'
        ) : (
          <>
            Zwei-Faktor-Anmeldung <Help>Beim Anmelden wird zusätzlich ein Code aus einer Authenticator-App verlangt. Selbst mit deinem Passwort kommt dann niemand anderes rein.</Help>
          </>
        )
      }
      footer={
        recovery ? (
          <Button variant="primary" block onClick={onClose}>
            Gespeichert
          </Button>
        ) : setup ? (
          <Button variant="primary" block loading={busy} disabled={code.replace(/\s/g, '').length !== 6} onClick={() => void confirm()}>
            Einschalten
          </Button>
        ) : (
          <Button variant={initial ? 'danger' : 'primary'} block loading={busy} disabled={!password} onClick={() => void (initial ? off() : start())}>
            {initial ? 'Ausschalten' : 'Weiter'}
          </Button>
        )
      }
    >
      {recovery ? (
        <div className="col" style={{ gap: 14 }}>
          <div className="row" style={{ gap: 8 }}>
            <Icon name="alert" size={18} className="accent-text" />
            <span className="grow">Jetzt sichern – ohne Handy kommst du nur damit rein.</span>
          </div>
          <div className="tfa-codes">
            {recovery.map((c) => (
              <code key={c}>{c}</code>
            ))}
          </div>
          <Button icon="copy" onClick={() => copy(recovery.join('\n'))}>
            Kopieren
          </Button>
        </div>
      ) : setup ? (
        <div className="col" style={{ gap: 14 }}>
          <img className="tfa-qr" src={setup.qr} alt="QR-Code für die Authenticator-App" />
          <div className="row" style={{ gap: 8 }}>
            <a className="btn grow" href={setup.uri}>
              In Authenticator öffnen
            </a>
            <Button icon="copy" onClick={() => copy(setup.secret)}>
              Schlüssel
            </Button>
          </div>
          <Field label="Code aus der App">
            <input className="input code-input" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} />
          </Field>
        </div>
      ) : (
        <Field label="Dein Passwort">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
        </Field>
      )}
    </Sheet>
  );
}
