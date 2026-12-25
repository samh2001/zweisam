/** Groß ansehen: laden, auf dem Handy entschlüsseln, zeigen. Beim Schließen ist es wieder aus dem Speicher weg. */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SpicyItem } from '@shared/types';
import { errorText, get } from '../../lib/api';
import { codecOf, itemBlob, itemMeta, type SpicyMeta } from '../../lib/spicy';
import { toastError } from '../../lib/toast';
import { IconButton, Sheet, Button } from '../../ui/kit';
import { Icon } from '../../ui/icons';
import { Clip } from './Clip';
import { SpicyGate } from './Gate';

export function SpicyViewer({ item, onClose, onSend, onEdit, onDelete }: { item: SpicyItem; onClose: () => void; onSend?: () => void; onEdit?: (m: SpicyMeta) => void; onDelete?: () => void }) {
  const [src, setSrc] = useState<{ url: string; blob: Blob; meta: SpicyMeta } | null>(null);
  const [part, setPart] = useState(0);
  const [bad, setBad] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    let url = '';
    setSrc(null);
    setPart(0);
    setBad(null);
    itemBlob(item, ctrl.signal, (p) => setPart(Math.floor(p * 100))).then(
      ({ blob, meta }) => {
        if (ctrl.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSrc({ url, blob, meta });
      },
      (e) => {
        if (ctrl.signal.aborted) return;
        setBad(e instanceof DOMException && e.name === 'OperationError' ? 'Datei ist beschädigt' : errorText(e));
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
  }, [item.id, round]);
  // Titel geändert: nur die Angaben neu lesen, nicht die ganze Datei
  useEffect(() => {
    let on = true;
    itemMeta(item).then((meta) => on && setSrc((s) => s && { ...s, meta }), () => undefined);
    return () => void (on = false);
  }, [item]);
  return createPortal(
    <div className="spicy-full" role="dialog" aria-modal="true" aria-label="Spicy Inhalt" onContextMenu={(e) => e.preventDefault()}>
      {bad ? (
        <div className="spicy-bad">
          <Icon name="alert" size={34} />
          <strong>{bad}</strong>
          <Button icon="refresh" onClick={() => setRound((r) => r + 1)}>
            Nochmal
          </Button>
        </div>
      ) : !src ? (
        <div className="spicy-bad" role="status" aria-label="Lädt">
          <span className="spinner" />
          {part > 0 && <span>{part} %</span>}
        </div>
      ) : src.meta.kind === 'video' ? (
        <Clip
          src={src.url}
          onBroken={async (why) => {
            const c = await codecOf(src.blob).catch(() => 'unbekannt');
            setBad(`Dieses Handy kann das Video nicht abspielen (${why}, ${c}, ${src.meta.mime})`);
          }}
          controlsList="nodownload noremoteplayback" disablePictureInPicture disableRemotePlayback />
      ) : (
        <img src={src.url} alt="Spicy Inhalt" draggable={false} />
      )}
      <div className="spicy-top">
        <IconButton icon="x" label="Schließen" onClick={onClose} />
        <span className="row" style={{ gap: 8 }}>
          {onEdit && src && <IconButton icon="pencil" label="Titel und Details" onClick={() => onEdit(src.meta)} />}
          {onSend && <IconButton icon="send" label="Schicken" onClick={onSend} />}
          {onDelete && <IconButton icon="trash-2" label="Löschen" onClick={onDelete} />}
        </span>
      </div>
      {src && (src.meta.title || src.meta.note) && (
        <div className={`spicy-info${src.meta.kind === 'video' ? ' vid' : ''}`}>
          {src.meta.title && <strong>{src.meta.title}</strong>}
          {src.meta.note && <span>{src.meta.note}</span>}
        </div>
      )}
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
