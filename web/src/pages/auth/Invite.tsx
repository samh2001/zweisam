/** Einladung annehmen: zweite Person legt ihr Konto an. */
import { Mascot } from '../../ui/Mascot';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, errorText, get } from '../../lib/api';
import { Button, Field, Empty } from '../../ui/kit';
import { PasswordInput, passwordHint } from './PasswordInput';
import { ProfileFields, PERSON_COLORS, type ProfileDraft } from './ProfileFields';

export function InvitePage() {
  const { code = '' } = useParams();
  const info = useQuery({ queryKey: ['invite', code], queryFn: () => get<{ valid: boolean; household: string | null; inviter: string | null }>(`/api/invites/${encodeURIComponent(code)}`), retry: 1 });
  const [profile, setProfile] = useState<ProfileDraft>({ name: '', color: PERSON_COLORS[1], emoji: null });
  const [username, setUsername] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hint = passwordHint(pw, username);
  const ok = profile.name.trim() && username.trim().length >= 2 && pw.length >= 10 && !hint && pw === pw2;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ok) return;
    setBusy(true);
    setErr(null);
    try {
      await api('POST', `/api/invites/${encodeURIComponent(code)}/accept`, {
        username: username.trim(),
        password: pw,
        profile: { name: profile.name.trim(), color: profile.color, emoji: profile.emoji },
      });
      window.location.href = '/willkommen';
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  };

  if (info.isLoading)
    return (
      <div className="auth-wrap">
        <span className="spinner" />
      </div>
    );
  if (!info.data?.valid)
    return (
      <div className="auth-wrap">
        <div className="auth-card card">
          <Empty icon="link" title="Einladung ungültig oder abgelaufen">
            Bitte eine neue Einladung erstellen lassen.
          </Empty>
          <Button onClick={() => (window.location.href = '/')}>Zur Anmeldung</Button>
        </div>
      </div>
    );
  return (
    <div className="auth-wrap">
      <form className="auth-card card" style={{ padding: 28 }} onSubmit={submit}>
        <Mascot mood="happy" size={92} className="m-float auth-mascot" />
        <h1 style={{ textAlign: 'center' }}>{info.data.household}</h1>
        <p className="muted" style={{ textAlign: 'center', marginTop: -8 }}>
          Einladung von {info.data.inviter}
        </p>
        <ProfileFields value={profile} onChange={setProfile} />
        <Field label="Anmeldename">
          <input className="input" value={username} autoCapitalize="none" autoCorrect="off" autoComplete="username" spellCheck={false} onChange={(e) => setUsername(e.target.value.replace(/\s/g, ''))} />
        </Field>
        <Field label="Passwort" error={hint}>
          <PasswordInput value={pw} onChange={setPw} />
        </Field>
        <Field label="Passwort wiederholen" error={pw2 && pw !== pw2 ? 'Stimmt nicht überein' : null}>
          <PasswordInput value={pw2} onChange={setPw2} />
        </Field>
        {err && <div className="small" style={{ color: 'var(--danger)' }}>{err}</div>}
        <Button type="submit" variant="primary" size="big" block disabled={!ok} loading={busy}>
          Konto anlegen
        </Button>
      </form>
    </div>
  );
}
