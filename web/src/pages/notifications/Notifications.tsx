/** Benachrichtigungs-Center: alle Hinweise mit ehrlichem Zustellstatus je Kanal. */
import { useEffect, useMemo, useRef, useState } from 'react';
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

/** Ordner: Hinweise je Bereich gebündelt (Chat steht immer einzeln oben) */
const FOLDER_OF: Record<string, string> = {
  calendar: 'calendar',
  partner_event: 'calendar',
  waste: 'waste',
  task: 'tasks',
  assigned: 'tasks',
  case: 'office',
  case_reminder: 'office',
  star: 'stars',
  rule: 'rules',
  goal: 'goals',
  finance: 'finance',
  board: 'board',
  shopping: 'shopping',
  location: 'location',
  partner: 'partner',
  nudge: 'partner',
  digest: 'digest',
};
const FOLDERS: Record<string, { name: string; icon: string }> = {
  calendar: { name: 'Kalender', icon: 'calendar' },
  tasks: { name: 'Aufgaben', icon: 'check-circle' },
  waste: { name: 'Müll', icon: 'trash-2' },
  office: { name: 'Büro', icon: 'stamp' },
  stars: { name: 'Sterne', icon: 'star' },
  rules: { name: 'Regeln', icon: 'scale' },
  goals: { name: 'Ziele', icon: 'target' },
  finance: { name: 'Finanzen', icon: 'wallet' },
  board: { name: 'Pinnwand', icon: 'sticky-note' },
  shopping: { name: 'Einkauf', icon: 'shopping-cart' },
  location: { name: 'Standort', icon: 'map-pin' },
  partner: { name: 'Neuigkeiten', icon: 'heart' },
  digest: { name: 'Tagesüberblick', icon: 'sun' },
  system: { name: 'Zweisam', icon: 'bell' },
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

  const folders = useMemo(() => {
    const m = new Map<string, NotificationItem[]>();
    for (const n of q.data?.items ?? []) {
      const f = FOLDER_OF[n.type] ?? 'system';
      m.set(f, [...(m.get(f) ?? []), n]);
    }
    // neuester Hinweis zuerst
    return [...m.entries()].sort((x, y) => y[1][0].createdAt.localeCompare(x[1][0].createdAt));
  }, [q.data]);
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  const chatUnread = useApi<{ unread: number }>(['chat', 'unread'], isWall ? null : '/api/chat/unread');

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
  // Beim Verlassen: wirklich alles gelesen (auch was währenddessen kam) – alle Bubbles weg
  useEffect(
    () => () => {
      if (isWall && !acting) return;
      void act('POST', '/api/notifications/read-all', {}, { topics: ['notifications'], label: 'Gelesen', silent: true });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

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
      {!!chatUnread.data?.unread && (
        <div className="card notif-folder chat" role="button" tabIndex={0} onClick={() => nav('/chat')} onKeyDown={(e) => e.key === 'Enter' && nav('/chat')}>
          <span className="notif-ico">
            <Icon name="message-circle" size={18} />
          </span>
          <div className="grow">
            <div className="strong">Chat</div>
            <div className="small muted">{chatUnread.data.unread === 1 ? '1 neue Nachricht' : `${chatUnread.data.unread} neue Nachrichten`}</div>
          </div>
          <Icon name="chevron-right" size={18} />
        </div>
      )}
      <div className="col" style={{ gap: 10 }}>
        {folders.map(([f, list]) => {
          const meta = FOLDERS[f] ?? FOLDERS.system;
          const fresh_ = list.filter((n) => !n.readAt || fresh.current.has(n.id)).length;
          const isOpen = openFolder === f;
          return (
            <section key={f} className={`card notif-folder-card${isOpen ? ' open' : ''}`}>
              <button type="button" className="notif-folder" aria-expanded={isOpen} onClick={() => setOpenFolder(isOpen ? null : f)}>
                <span className="notif-ico">
                  <Icon name={meta.icon} size={18} />
                </span>
                <span className="grow" style={{ minWidth: 0 }}>
                  <span className="row" style={{ gap: 6 }}>
                    <span className="strong grow ellipsis">{meta.name}</span>
                    <span className="tiny muted">{ago(list[0].createdAt)}</span>
                  </span>
                  <span className="small muted ellipsis" style={{ display: 'block' }}>
                    {list.length === 1 ? list[0].title : `${list.length} Hinweise · zuletzt: ${list[0].title}`}
                  </span>
                </span>
                {fresh_ > 0 && <span className="count-dot">{fresh_ > 9 ? '9+' : fresh_}</span>}
                <Icon name="chevron-down" size={18} className="notif-chev" />
              </button>
              {isOpen && (
                <div className="notif-folder-list">
                  {list.map((n) => (
                    <div key={n.id} className={`notif-row${!n.readAt || fresh.current.has(n.id) ? ' unread' : ''}`} role="button" tabIndex={0} onClick={() => open(n)} onKeyDown={(e) => e.key === 'Enter' && open(n)}>
                      <div className="grow" style={{ minWidth: 0 }}>
                        <div className="row" style={{ gap: 6 }}>
                          <span className="strong grow ellipsis">{n.title}</span>
                          <span className="tiny muted">{dayLabel(dateOf(n.createdAt))} · {ago(n.createdAt)}</span>
                        </div>
                        {n.body && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>}
                        <DeliveryChips n={n} failedOnly />
                      </div>
                      {(!n.readAt || fresh.current.has(n.id)) && <span className="unread-dot" aria-label="neu" />}
                    </div>
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}
