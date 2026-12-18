/** Einträge der App im Chat teilen (Aufgabe, Termin, Rezept, Einkauf, Notiz, Antrag). */
import type { ChatRefType } from '@shared/types';
import { act } from './actions';
import { uuid } from './api';
import { toast } from './toast';

export async function shareToChat(ref: { type: ChatRefType; id: string }, opts: { text?: string | null; replyTo?: string | null; quiet?: boolean } = {}): Promise<boolean> {
  const r = await act('POST', '/api/chat', { id: uuid(), kind: 'ref', ref, text: opts.text || null, replyTo: opts.replyTo ?? null }, { topics: ['chat'], label: 'Im Chat teilen' });
  if (r.ok && !opts.quiet)
    toast('Im Chat geteilt', {
      action: {
        label: 'Öffnen',
        run: () => {
          window.history.pushState({}, '', '/chat');
          window.dispatchEvent(new PopStateEvent('popstate'));
        },
      },
    });
  return r.ok;
}
