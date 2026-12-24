/** Groß ansehen: laden, auf dem Handy entschlüsseln, zeigen. Beim Schließen ist es wieder aus dem Speicher weg. */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SpicyItem } from '@shared/types';
import { errorText, get } from '../../lib/api';
import { itemBlob } from '../../lib/spicy';
import { toastError } from '../../lib/toast';
import { IconButton, Sheet, Button } from '../../ui/kit';
import { Icon } from '../../ui/icons';
import { SpicyGate } from './Gate';

export function SpicyViewer({ item, onClose, onSend, onDelete }: { item: SpicyItem; onClose: () => void; onSend?: () => void; onDelete?: () => void }) {
  const [src, setSrc] = useState<{ url: string; video: boolean } | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    let url = '';
    itemBlob(item, ctrl.signal).then(
      ({ blob, meta }) => {
        if (ctrl.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSrc({ url, video: meta.kind === 'video' });
      },
      (e) => {
        if (ctrl.signal.aborted) return;
        toastError(errorText(e));
        onClose();
      },
    );
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => {
      ctrl.abort();
      window.removeEventListener('keydown', k);
      if (url) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);
  return createPortal(
    <div className="spicy-full" role="dialog" aria-modal="true" aria-label="Spicy Inhalt" onContextMenu={(e) => e.preventDefault()}>
      {!src ? (
        <span className="spinner" />
      ) : src.video ? (
        <video src={src.url} controls controlsList="nodownload noremoteplayback" disablePictureInPicture disableRemotePlayback playsInline autoPlay loop />
      ) : (
        <img src={src.url} alt="Spicy Inhalt" draggable={false} />
      )}
      <div className="spicy-top">
        <IconButton icon="x" label="Schließen" onClick={onClose} />
        <span className="row" style={{ gap: 8 }}>
          {onSend && <IconButton icon="send" label="Schicken" onClick={onSend} />}
          {onDelete && <IconButton icon="trash-2" label="Löschen" onClick={onDelete} />}
        </span>
      </div>
    </div>,
    document.body,
  );
}

/** Aus dem Chat: Warnung bestätigen → PIN → ansehen. Zu = wieder gesperrt. */
export default function SpicyOpen({ id, onClose }: { id: string; onClose: () => void }) {
  const [sure, setSure] = useState(false);
  return (
    <Sheet open onClose={onClose} title={sure ? 'Spicy' : 'Achtung, Spicy Inhalt'}>
      {sure ? (
        <SpicyGate title="PIN eingeben">
          <Load id={id} onClose={onClose} />
        </SpicyGate>
      ) : (
        <div className="spicy-gate">
          <span className="spicy-lock">
            <Icon name="flame" size={30} />
          </span>
          <h2>Schaut gerade niemand zu?</h2>
          <Button variant="primary" icon="eye" onClick={() => setSure(true)}>
            Ansehen
          </Button>
        </div>
      )}
    </Sheet>
  );
}

function Load({ id, onClose }: { id: string; onClose: () => void }) {
  const [item, setItem] = useState<SpicyItem | null>(null);
  useEffect(() => {
    let on = true;
    get<SpicyItem>(`/api/spicy/items/${id}`).then(
      (i) => on && setItem(i),
      (e) => {
        if (!on) return;
        toastError(errorText(e));
        onClose();
      },
    );
    return () => void (on = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return item ? <SpicyViewer item={item} onClose={onClose} /> : <span className="spinner" />;
}
