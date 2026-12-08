/** „Nudel“, das Maskottchen: eine freundliche Spaghetti-Schleife mit Gesicht. Reines SVG, keine Bilddatei. */
import type { CSSProperties } from 'react';

export type Mood = 'happy' | 'sleepy' | 'wow' | 'cheer' | 'think';

export function Mascot({ mood = 'happy', size = 96, className = '', style }: { mood?: Mood; size?: number; className?: string; style?: CSSProperties }) {
  const eyes =
    mood === 'sleepy' ? (
      <g stroke="#3a2a14" strokeWidth="2.6" strokeLinecap="round" fill="none">
        <path d="M37 52q4 3 8 0M59 52q4 3 8 0" />
      </g>
    ) : mood === 'cheer' ? (
      <g stroke="#3a2a14" strokeWidth="2.8" strokeLinecap="round" fill="none">
        <path d="M37 54q4-6 8 0M59 54q4-6 8 0" />
      </g>
    ) : (
      <g fill="#3a2a14">
        <ellipse className="m-eye" cx="41" cy="51" rx="3.2" ry={mood === 'wow' ? 4.4 : 3.6} />
        <ellipse className="m-eye" cx="63" cy="51" rx="3.2" ry={mood === 'wow' ? 4.4 : 3.6} />
        <circle cx="42.2" cy="49.6" r="1.1" fill="#fff" />
        <circle cx="64.2" cy="49.6" r="1.1" fill="#fff" />
      </g>
    );
  const mouth =
    mood === 'wow' ? (
      <ellipse cx="52" cy="66" rx="4" ry="5" fill="#8a3b2a" />
    ) : mood === 'sleepy' ? (
      <path d="M47 66q5 2.4 10 0" stroke="#3a2a14" strokeWidth="2.4" strokeLinecap="round" fill="none" />
    ) : mood === 'think' ? (
      <path d="M46 67h11" stroke="#3a2a14" strokeWidth="2.6" strokeLinecap="round" />
    ) : (
      <path d="M44 63q8 11 16 0" stroke="#3a2a14" strokeWidth="2.8" strokeLinecap="round" fill="#8a3b2a" />
    );
  return (
    <svg viewBox="0 0 104 104" width={size} height={size} className={`mascot ${className}`} style={style} role="img" aria-label="Nudel, das Maskottchen">
      <ellipse cx="52" cy="96" rx="26" ry="4.5" fill="currentColor" opacity="0.1" />
      {/* Spaghetti-Schleife */}
      <path
        d="M20 58c-6-24 12-42 32-42s38 18 32 42c-4 18-20 28-32 28S24 76 20 58z"
        fill="#fbd98a"
        stroke="#e2a63a"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <path d="M30 34c8-9 24-13 38-6M26 48c-1-5 0-9 2-12" stroke="#fff6dc" strokeWidth="3" strokeLinecap="round" fill="none" opacity="0.8" />
      <path d="M76 24c8-8 18-6 20 2s-8 12-4 18" stroke="#e2a63a" strokeWidth="3" strokeLinecap="round" fill="none" />
      <ellipse cx="34" cy="62" rx="5" ry="3.2" fill="#f08a6a" opacity="0.45" />
      <ellipse cx="70" cy="62" rx="5" ry="3.2" fill="#f08a6a" opacity="0.45" />
      {eyes}
      {mouth}
      {mood === 'think' && <path d="M82 14q4-8 12-4M94 8l1 3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.5" />}
      {mood === 'cheer' && (
        <g fill="#f2b01e">
          <path d="M14 22l2 4 4 .6-3 3 .8 4-3.8-2-3.8 2 .8-4-3-3 4-.6z" transform="scale(.8)" />
          <circle cx="92" cy="30" r="2.6" fill="#e0558a" />
          <circle cx="12" cy="40" r="2.2" fill="#4f7cff" />
        </g>
      )}
    </svg>
  );
}
