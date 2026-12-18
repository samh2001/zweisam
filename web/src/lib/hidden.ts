/** Ausblenden je Person (Einstellungen → Ausblenden). Am Wandtablet ist nie etwas ausgeblendet. */
import { useMemo } from 'react';
import { isHidden } from '@shared/hide';
import { useSession } from './session';

export function useHidden(): (key: string) => boolean {
  const { me, isWall } = useSession();
  const list = isWall ? null : (me.hidden ?? null);
  return useMemo(() => (key: string) => !!list?.length && isHidden(list, key), [list]);
}
