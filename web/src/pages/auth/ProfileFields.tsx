/** Profil: Name, Farbe, Emoji – gemeinsam für Einrichtung, Einladung und Einstellungen */
import type { CSSProperties } from 'react';
import { Field, PASTELS, Swatches } from '../../ui/kit';
import { initials } from '../../lib/format';

export const PERSON_COLORS = ['#e8684a', '#3d74c5', '#2f9e6b', '#9b59d0', '#d9468a', '#d08a1c', '#2f9fb8', '#5b6472', ...PASTELS];
const EMOJIS = ['', '😊', '😎', '🦊', '🐻', '🐱', '🐶', '🌻', '🌙', '⭐', '🍀', '🎧', '☕', '🚲', '🎨'];

export interface ProfileDraft {
  name: string;
  color: string;
  emoji: string | null;
}

export function ProfileFields({ value, onChange }: { value: ProfileDraft; onChange: (v: ProfileDraft) => void }) {
  return (
    <>
      <div className="center">
        <span className="avatar big" style={{ '--pc': value.color, width: 84, height: 84, fontSize: value.emoji ? '2.4rem' : '1.8rem' } as CSSProperties}>
          {value.emoji || initials(value.name || '?')}
        </span>
      </div>
      <Field label="Name">
        <input className="input" value={value.name} maxLength={40} autoComplete="given-name" onChange={(e) => onChange({ ...value, name: e.target.value })} />
      </Field>
      <Field label="Deine Farbe" help="Damit erkennt man auf einen Blick, wem ein Termin, eine Aufgabe oder ein Stern gehört.">
        <Swatches value={value.color} colors={PERSON_COLORS} onChange={(color) => onChange({ ...value, color })} />
      </Field>
      <Field label="Symbol">
        <div className="chips">
          {EMOJIS.map((e) => (
            <button key={e || 'none'} type="button" className="chip" aria-pressed={(value.emoji ?? '') === e} onClick={() => onChange({ ...value, emoji: e || null })} style={{ fontSize: e ? '1.15rem' : undefined }}>
              {e || 'Initialen'}
            </button>
          ))}
        </div>
      </Field>
    </>
  );
}
