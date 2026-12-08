/**
 * Darstellung pro Person: nur Icons, gemischt (Emojis nur als Marken an Seiten und Kacheln) oder Emojis.
 * Am Wandtablet gilt die Einstellung der Person, die gerade bedient.
 */
import { useEffect } from 'react';
import type { Glyphs } from '@shared/types';
import { useSession } from '../lib/session';
import { Icon } from './icons';

export function useGlyphs(): Glyphs {
  const { me, isWall, acting, person } = useSession();
  const p = isWall ? person(acting) : me.user;
  return p?.glyphs ?? 'hybrid';
}

/** Setzt data-glyphs am <html> (für CSS und Effekte) */
export function GlyphsAttr() {
  const g = useGlyphs();
  useEffect(() => {
    document.documentElement.dataset.glyphs = g;
  }, [g]);
  return null;
}

/** Emoji wenn gewünscht, sonst Icon. level 'mark' = Titelmarke/Kachel (gemischt: Emoji), 'nav' = Navigation (nur bei „Emojis“) */
export function Glyph({ emoji, icon, size = 20, level = 'mark' }: { emoji: string; icon: string; size?: number; level?: 'mark' | 'nav' }) {
  const g = useGlyphs();
  const asEmoji = g === 'emoji' || (g === 'hybrid' && level === 'mark');
  if (asEmoji)
    return (
      <span className="glyph-emoji" style={{ fontSize: Math.round(size * 1.05) }} aria-hidden="true">
        {emoji}
      </span>
    );
  return <Icon name={icon} size={size} />;
}

/** Text-Emoji nur zeigen, wenn die Person Emojis mag */
export function useEmojiText(): (e: string) => string {
  const g = useGlyphs();
  return (e: string) => (g === 'icons' ? '' : e);
}
