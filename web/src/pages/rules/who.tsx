/** „Für wen“: Person oder beide – Bild und Text (Regeln, Ziele). */
import { useSession } from '../../lib/session';
import { Avatar } from '../../ui/kit';

export function WhoAvatar({ who, size }: { who: string | 'both'; size?: 'small' | 'big' }) {
  const { members, person } = useSession();
  if (who === 'both' && members.length === 2) return <Avatar both={[members[0], members[1]]} size={size} />;
  return <Avatar person={who === 'both' ? members[0] : person(who)} size={size} />;
}

export function useWhoLabel() {
  const { person } = useSession();
  return (who: string | 'both') => (who === 'both' ? 'Für beide' : `Für ${person(who)?.name ?? '?'}`);
}
