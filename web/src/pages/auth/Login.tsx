import { Mascot } from '../../ui/Mascot';
import { useState } from 'react';
import type { Me } from '@shared/types';
import { api, errorText } from '../../lib/api';
import { Button, Field } from '../../ui/kit';
import { PasswordInput } from './PasswordInput';

export function Login({ onDone }: { onDone: (me: Me) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const me = await api<Me>('POST', '/api/auth/login', { username: username.trim(), password });
      onDone(me);
    } catch (x) {
      setErr(errorText(x));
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
        <Field label="Passwort" error={err}>
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
        </Field>
        <Button type="submit" variant="primary" size="big" block loading={busy} disabled={!username || !password}>
          Anmelden
        </Button>
      </form>
    </div>
  );
}
