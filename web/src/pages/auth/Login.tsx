import { Mascot } from '../../ui/Mascot';
import { useState } from 'react';
import type { Me } from '@shared/types';
import { api, ApiError, errorText } from '../../lib/api';
import { Button, Field } from '../../ui/kit';
import { PasswordInput } from './PasswordInput';

export function Login({ onDone }: { onDone: (me: Me) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const me = await api<Me>('POST', '/api/auth/login', { username: username.trim(), password, ...(code ? { code } : {}) });
      onDone(me);
    } catch (x) {
      // Passwort stimmt, jetzt fehlt nur noch der Code
      if (x instanceof ApiError && x.code === 'code_required') setCode('');
      else setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="auth-wrap">
      <form className="auth-card card" onSubmit={submit} style={{ padding: 28 }}>
        <Mascot mood="happy" size={92} className="m-float auth-mascot" />
        <h1 style={{ textAlign: 'center' }}>Willkommen zurück</h1>
        <Field label="Anmeldename">
          <input className="input" value={username} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setUsername(e.target.value)} autoFocus />
        </Field>
        <Field label="Passwort" error={code === null ? err : null}>
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
        </Field>
        {code !== null && <CodeField value={code} onChange={setCode} error={err} />}
        <Button type="submit" variant="primary" size="big" block loading={busy} disabled={!username || !password || code === ''}>
          Anmelden
        </Button>
      </form>
    </div>
  );
}

/** Zweiter Faktor: Code aus der Authenticator-App oder ein Notfallcode */
export function CodeField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string | null }) {
  return (
    <Field label="Code" error={error} help="6 Ziffern aus deiner Authenticator-App. Handy weg? Dann einen deiner Notfallcodes eingeben.">
      <input className="input code-input" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={12} autoFocus />
    </Field>
  );
}
