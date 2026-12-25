/** Zwischen PIN und Inhalt: es passiert etwas, bitte kurz warten */
import { Icon } from '../../ui/icons';

export function Decrypting({ part = 0 }: { part?: number }) {
  return (
    <div className="spicy-opening" role="status">
      <span className="spicy-lock">
        <Icon name="lock" size={30} />
      </span>
      <strong>Wird entschlüsselt</strong>
      {part > 0 && <span>{part} %</span>}
    </div>
  );
}
