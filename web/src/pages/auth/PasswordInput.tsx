import { useState } from 'react';
import { IconButton } from '../../ui/kit';

export function PasswordInput({
  value,
  onChange,
  autoComplete = 'new-password',
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  placeholder?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="input-group">
      <input
        className="input"
        type={show ? 'text' : 'password'}
        value={value}
        autoComplete={autoComplete}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <span className="addon">
        <IconButton icon={show ? 'eye-off' : 'eye'} label={show ? 'Verbergen' : 'Anzeigen'} size="small" onClick={() => setShow((s) => !s)} />
      </span>
    </div>
  );
}

/** Gleiche Regeln wie der Server – Hinweis schon beim Tippen */
export function passwordHint(pw: string, username: string): string | null {
  if (!pw) return null;
  if (pw.length < 10) return `Noch ${10 - pw.length} Zeichen`;
  if (username && pw.toLowerCase().includes(username.toLowerCase())) return 'Darf den Anmeldenamen nicht enthalten';
  if (/^(.)\1+$/.test(pw)) return 'Zu einfach';
  return null;
}
PasswordInput.fieldControl = true;
