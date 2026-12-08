/** Ersteinrichtung des Haushalts (nur solange noch niemand angelegt ist). */
import { Mascot } from '../../ui/Mascot';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Me } from '@shared/types';
import { api, errorText } from '../../lib/api';
import { qc } from '../../lib/query';
import { Button, Field } from '../../ui/kit';
import { PasswordInput, passwordHint } from './PasswordInput';
import { ProfileFields, PERSON_COLORS, type ProfileDraft } from './ProfileFields';

const TZS = ['Europe/Berlin', 'Europe/Vienna', 'Europe/Zurich', 'Europe/Amsterdam', 'Europe/Paris', 'Europe/London', 'Europe/Madrid', 'Europe/Rome', 'Europe/Warsaw'];

export function SetupWizard({ onDone }: { onDone: () => void }) {
  const nav = useNavigate();
  const [step, setStep] = useState(0);
  const [token, setToken] = useState(new URLSearchParams(location.search).get('code') ?? '');
  const [household, setHousehold] = useState('Unser Zuhause');
  const [tz, setTz] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin');
  const [profile, setProfile] = useState<ProfileDraft>({ name: '', color: PERSON_COLORS[0], emoji: null });
  const [username, setUsername] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const hint = passwordHint(pw, username);
  const canNext = [token.trim() && household.trim(), profile.name.trim(), username.trim().length >= 2 && pw.length >= 10 && !hint && pw === pw2][step];

  const finish = async () => {
    setBusy(true);
    setErr(null);
    try {
      const me = await api<Me>('POST', '/api/setup', {
        token: token.trim(),
        household: household.trim(),
        timezone: tz,
        username: username.trim(),
        password: pw,
        profile: { name: profile.name.trim(), color: profile.color, emoji: profile.emoji },
      });
      qc.setQueryData(['me'], me);
      nav('/willkommen', { replace: true });
      onDone();
    } catch (e) {
      setErr(errorText(e));
      if (/Einrichtungscode/.test(errorText(e))) setStep(0);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <form
        className="auth-card card"
        style={{ padding: 28 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!canNext) return;
          if (step < 2) setStep(step + 1);
          else void finish();
        }}
      >
        <Mascot mood="happy" size={92} className="m-float auth-mascot" />
        <div className="steps" aria-label={`Schritt ${step + 1} von 3`}>
          {[0, 1, 2].map((i) => (
            <i key={i} className={i <= step ? 'on' : ''} />
          ))}
        </div>
        {step === 0 && (
          <>
            <h1 style={{ textAlign: 'center' }}>Euer Zuhause</h1>
            <Field label="Einrichtungscode" help="Steht in der Ausgabe des Installationsskripts bzw. im Server-Protokoll („Einrichtungscode“).">
              <input className="input" value={token} onChange={(e) => setToken(e.target.value)} autoCapitalize="characters" autoComplete="off" spellCheck={false} />
            </Field>
            <Field label="Name des Haushalts">
              <input className="input" value={household} maxLength={60} onChange={(e) => setHousehold(e.target.value)} />
            </Field>
            <Field label="Zeitzone">
              <select className="select" value={tz} onChange={(e) => setTz(e.target.value)}>
                {[...new Set([tz, ...TZS])].map((z) => (
                  <option key={z}>{z}</option>
                ))}
              </select>
            </Field>
          </>
        )}
        {step === 1 && (
          <>
            <h1 style={{ textAlign: 'center' }}>Wer bist du?</h1>
            <ProfileFields value={profile} onChange={setProfile} />
          </>
        )}
        {step === 2 && (
          <>
            <h1 style={{ textAlign: 'center' }}>Dein Zugang</h1>
            <Field label="Anmeldename">
              <input className="input" value={username} autoCapitalize="none" autoCorrect="off" autoComplete="username" spellCheck={false} onChange={(e) => setUsername(e.target.value.replace(/\s/g, ''))} />
            </Field>
            <Field label="Passwort" error={hint}>
              <PasswordInput value={pw} onChange={setPw} />
            </Field>
            <Field label="Passwort wiederholen" error={pw2 && pw !== pw2 ? 'Stimmt nicht überein' : null}>
              <PasswordInput value={pw2} onChange={setPw2} />
            </Field>
          </>
        )}
        {err && <div className="small" style={{ color: 'var(--danger)' }}>{err}</div>}
        <div className="row">
          {step > 0 && (
            <Button variant="ghost" onClick={() => setStep(step - 1)}>
              Zurück
            </Button>
          )}
          <span className="spacer" />
          <Button type="submit" variant="primary" disabled={!canNext} loading={busy}>
            {step < 2 ? 'Weiter' : 'Fertig'}
          </Button>
        </div>
      </form>
    </div>
  );
}
