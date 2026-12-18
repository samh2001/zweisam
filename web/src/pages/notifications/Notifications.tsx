/** Benachrichtigungs-Center: alle Hinweise mit ehrlichem Zustellstatus je Kanal. */
import { useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import type { NotificationItem } from '@shared/types';
import type { NotifyPrefs } from '@shared/settings';
import { act } from '../../lib/actions';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { ago, dateOf, dayLabel, today, when } from '../../lib/format';
import { PageHead, PersonSwitch } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Button, Empty, ErrorBox, Menu, Skeleton, confirmDialog } from '../../ui/kit';
import { addDays, zonedToUtc } from '@shared/dates';
import { householdTz } from '../../lib/format';

const TYPE_ICON: Record<string, string> = {
  calendar: 'calendar',
  waste: 'trash-2',
  task: 'check-circle',
  case: 'stamp',
  case_reminder: 'bell',
  star: 'star',
  finance: 'wallet',
  board: 'sticky-note',
  digest: 'sun',
  system: 'bell',
  shopping: 'shopping-cart',
  assigned: 'check-circle',
  partner_event: 'calendar',
  partner: 'heart',
  location: 'map-pin',
  chat: 'message-circle',
};

const STATUS_DE: Record<string, string> = {
  queued: 'wartet',
  sent: 'gesendet',
  delivered: 'zugestellt',
  read: 'gelesen',
  failed: 'fehlgeschlagen',
  skipped: 'übersprungen',
};

export function DeliveryChips({ n, failedOnly }: { n: NotificationItem; failedOnly?: boolean }) {
  const list = failedOnly ? n.deliveries.filter((d) => d.status === 'failed') : n.deliveries;
  if (!list.length) return null;
  return (
    <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
      {list.map((d) => (
        <span key={d.channel} className={`badge badge-long${d.status === 'failed' ? ' danger' : d.status === 'delivered' || d.status === 'read' ? ' ok' : ''}`} title={d.error ?? `${STATUS_DE[d.status] ?? d.status} · ${when(d.updatedAt)}`}>
          <Icon name={d.channel === 'push' ? 'smartphone' : 'message-circle'} size={12} /> {d.channel === 'push' ? 'Push' : 'WhatsApp'}: {STATUS_DE[d.status] ?? d.status}
          {(d.status === 'failed' || d.status === 'skipped') && d.error ? ` – ${d.error}` : ''}
        </span>
      ))}
    </div>
  );
}

export default function Notifications() {
  const { isWall, acting } = useSession();
  const nav = useNavigate();
  const q = useApi<{ items: NotificationItem[]; unread: number }>(['notifications', 'list'], isWall && !acting ? null : '/api/notifications?limit=150');
  const prefs = useApi<NotifyPrefs>(['notify', 'prefs'], isWall && !acting ? null : '/api/notify/prefs');
  const muted = prefs.data?.muteUntil && Date.parse(prefs.data.muteUntil) > Date.now() ? prefs.data.muteUntil : null;

  const groups = useMemo(() => {
    const m = new Map<string, NotificationItem[]>();
    for (const n of q.data?.items ?? []) {
      const d = dateOf(n.createdAt);
      m.set(d, [...(m.get(d) ?? []), n]);
    }
    return [...m.entries()];
  }, [q.data]);

  // Wer die Liste sieht, hat gelesen: sofort alles Ungelesene als gelesen markieren.
  // Was bei diesem Besuch neu war, bleibt bis zum Verlassen hervorgehoben.
  const fresh = useRef(new Set<string>());
  const unreadIds = (q.data?.items ?? []).filter((n) => !n.readAt).map((n) => n.id);
  const unreadKey = unreadIds.join(',');
  useEffect(() => {
    if (!unreadKey) return;
    const ids = unreadKey.split(',');
    ids.forEach((id) => fresh.current.add(id));
    void act('POST', '/api/notifications/read-all', { ids }, { topics: ['notifications'], label: 'Gelesen', silent: true });
  }, [unreadKey]);

  const open = (n: NotificationItem) => {
    if (n.link) nav(n.link);
  };
  const clearAll = async () => {
    if (!(await confirmDialog({ title: 'Liste leeren?', ok: 'Leeren', danger: true }))) return;
    void act('DELETE', '/api/notifications', undefined, { topics: ['notifications'], label: 'Liste leeren', ok: 'Liste geleert' });
  };
  const mute = (until: string | null) =>
    act('POST', '/api/notify/mute', { until }, { topics: ['me', 'notifications'], label: 'Stummschalten', ok: until ? `Stumm bis ${when(until)}` : 'Benachrichtigungen wieder an' }).then(() => void prefs.refetch());
  const tomorrowMorning = zonedToUtc(addDays(today(), 1), '07:00', householdTz()).toISOString();

  if (isWall && !acting)
    return (
      <>
        <PageHead title="Benachrichtigungen" />
        <Empty icon="user" title="Wer bist du?">
          <PersonSwitch horizontal />
        </Empty>
      </>
    );

  return (
    <>
      <PageHead
        title="Benachrichtigungen"
        actions={
          <>
            <Menu
              icon="bell-off"
              label="Stummschalten"
              items={[
                { label: '1 Stunde stumm', icon: 'clock', onClick: () => void mute(new Date(Date.now() + 3600_000).toISOString()) },
                { label: 'Bis morgen 7 Uhr stumm', icon: 'moon', onClick: () => void mute(tomorrowMorning) },
                { label: 'Wieder einschalten', icon: 'bell', onClick: () => void mute(null), hidden: !muted },
                { label: 'Liste leeren', icon: 'trash-2', onClick: () => void clearAll(), hidden: !q.data?.items.length },
                { label: 'Einstellungen', icon: 'settings', onClick: () => nav('/einstellungen/benachrichtigungen'), hidden: isWall },
              ]}
            />
          </>
        }
      />
      {muted && (
        <div className="banner" style={{ marginBottom: 12 }}>
          <Icon name="bell-off" size={18} />
          <span className="grow">Stumm bis {when(muted)} – Hinweise landen nur hier.</span>
          <Button size="small" onClick={() => void mute(null)}>
            Einschalten
          </Button>
        </div>
      )}
      {q.isLoading && <Skeleton rows={5} />}
      {q.error && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
      {q.data && q.data.items.length === 0 && <Empty icon="bell" title="Keine Benachrichtigungen" />}
      {groups.map(([d, list]) => (
        <section key={d}>
          <h3 className="section-title">{dayLabel(d, { weekday: true })}</h3>
          <div className="card" style={{ padding: 6 }}>
            {list.map((n) => (
              <div key={n.id} className={`notif-row${!n.readAt || fresh.current.has(n.id) ? ' unread' : ''}`} role="button" tabIndex={0} onClick={() => open(n)} onKeyDown={(e) => e.key === 'Enter' && open(n)}>
                <span className="notif-ico">
                  <Icon name={TYPE_ICON[n.type] ?? 'bell'} size={18} />
                </span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <span className="strong grow ellipsis">{n.title}</span>
                    <span className="tiny muted">{ago(n.createdAt)}</span>
                  </div>
                  {n.body && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>}
                  <DeliveryChips n={n} failedOnly />
                </div>
                {(!n.readAt || fresh.current.has(n.id)) && <span className="unread-dot" aria-label="neu" />}
              </div>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
