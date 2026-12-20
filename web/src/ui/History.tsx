/** Verlauf (wer hat wann was geändert) – aus dem Aktivitätsprotokoll. */
import { Icon } from './icons';
import type { ActivityEntry } from '@shared/types';
import { useApi } from '../lib/query';
import { fileUrl } from '../lib/api';
import { useSession } from '../lib/session';
import { when } from '../lib/format';

export function History({ type, id, entries }: { type: string; id: string; entries?: ActivityEntry[] }) {
  const { person } = useSession();
  const q = useApi<ActivityEntry[]>(['activity', type, id], entries ? null : `/api/activity/${type}/${id}`);
  const list = entries ?? q.data ?? [];
  if (!list.length) return null;
  return (
    <details className="more">
      <summary>Verlauf ({list.length})</summary>
      <div className="timeline-list small">
        {list.map((e) => (
          <div key={e.id}>
            <div>{e.summary}</div>
            {e.proof?.photo && (
              <a className="proof-line" href={fileUrl(e.proof.photo)} target="_blank" rel="noreferrer">
                <img src={fileUrl(e.proof.photo)} alt="Foto zur Erledigung" loading="lazy" />
              </a>
            )}
            {e.proof?.file && (
              <a className="proof-doc" href={fileUrl(e.proof.file)} target="_blank" rel="noreferrer">
                <Icon name="file-text" size={14} /> Dokument
              </a>
            )}
            <div className="tiny muted">
              {when(e.at)}
              {e.userId ? ` · ${person(e.userId)?.name ?? ''}` : ''}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}
