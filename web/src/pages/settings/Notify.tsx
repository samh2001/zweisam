/** Benachrichtigungen je Person: Arten, Kanäle, Ruhezeit, Tagesübersicht, Push-Anmeldung, WhatsApp-Einwilligung, Testnachrichten. */
import { useEffect, useState } from 'react';
import type { NotificationItem } from '@shared/types';
import { NOTIF_TYPES, type ChannelSet, type NotifType, type NotifyPrefs } from '@shared/settings';
import { act } from '../../lib/actions';
import { api, errorText } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { toast, toastError } from '../../lib/toast';
import { when } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Button, ErrorBox, Field, Skeleton, ToggleRow } from '../../ui/kit';
import { DeliveryChips } from '../notifications/Notifications';
import { isIos, isStandalone, subscribePush } from '../../lib/push';

interface Channels {
  push: { available: boolean; devices: number; publicKey: string | null };
  whatsapp: { available: boolean; phone: string | null; consent: string | null; verified: string | null };
  recentFailures: Array<{ channel: string; error: string | null; updated_at: string }>;
}

export function NotifySettings() {
  const { isWall, acting } = useSession();
  const prefs = useApi<NotifyPrefs>(['notify', 'prefs'], isWall && !acting ? null : '/api/notify/prefs');
  const channels = useApi<Channels>(['notify', 'channels'], isWall && !acting ? null : '/api/notify/channels');
  const [p, setP] = useState<NotifyPrefs | null>(null);
  useEffect(() => {
    if (prefs.data) setP(prefs.data);
  }, [prefs.data]);

  if (isWall && !acting) return <div className="card small muted">Bitte oben eine Person wählen.</div>;
  if (prefs.isLoading || !p || typeof p !== 'object' || !p.types) return prefs.error ? <ErrorBox error={prefs.error} retry={() => void prefs.refetch()} /> : <Skeleton rows={5} />;

  const save = (next: NotifyPrefs) => {
    setP(next);
    void act('PUT', '/api/notify/prefs', next, { topics: ['notify'], label: 'Benachrichtigungen', ok: 'Gespeichert' });
  };
  const setType = (t: NotifType, patch: Partial<NotifyPrefs['types'][NotifType]>) => save({ ...p, types: { ...p.types, [t]: { ...p.types[t], ...patch } } });
  // nur gültige Antwort verwenden (alter/defekter Zwischenspeicher darf die Seite nicht leeren)
  const ch = channels.data && typeof channels.data === 'object' && channels.data.push && channels.data.whatsapp ? channels.data : undefined;
  const wa = !!ch?.whatsapp.available && !!ch.whatsapp.phone && !!ch.whatsapp.consent;

  return (
    <div className="col" style={{ gap: 16 }}>
      {!isWall && <PushCard ch={ch} refetch={() => void channels.refetch()} />}
      {!isWall && ch?.whatsapp.available && <WhatsAppCard ch={ch} refetch={() => void channels.refetch()} />}
      {(ch?.recentFailures?.length ?? 0) > 0 && (
        <div className="banner warn small">
          <Icon name="alert" size={16} />
          <span className="grow">
            Zuletzt fehlgeschlagen: {ch!.recentFailures.map((f) => `${f.channel === 'push' ? 'Push' : 'WhatsApp'} (${f.error ?? 'Fehler'}, ${when(f.updated_at)})`).join('; ')}
          </span>
        </div>
      )}

      <div className="card col" style={{ gap: 4 }}>
        <h3 style={{ marginBottom: 6 }}>Wofür</h3>
        {(Object.keys(NOTIF_TYPES) as NotifType[]).map((t) => {
          const tp = p.types[t];
          const meta = NOTIF_TYPES[t];
          if (!tp) return null;
          return (
            <div key={t} className="notif-type">
              <ToggleRow label={meta.label} sub={meta.hint} checked={tp.enabled} onChange={(enabled) => setType(t, { enabled })} />
              {tp.enabled && (
                <div className="notif-type-opts">
                  <ChannelPicker value={tp.channels} noApp={t === 'chat'} wa={wa} waAvail={!!ch?.whatsapp.available} push={!!ch?.push.devices} onChange={(channels) => setType(t, { channels })} />
                  {meta.lead && (
                    <label className="row small" style={{ gap: 6 }}>
                      Vorlauf
                      <select className="input small" style={{ width: 'auto' }} value={tp.leadMinutes ?? 0} onChange={(e) => setType(t, { leadMinutes: Number(e.target.value) })}>
                        {[0, 5, 10, 15, 30, 60, 120, 1440].map((m) => (
                          <option key={m} value={m}>
                            {m === 0 ? 'zur Zeit' : m < 60 ? `${m} Min.` : m < 1440 ? `${m / 60} Std.` : '1 Tag'}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {meta.repeat && (
                    <label className="row small" style={{ gap: 6 }}>
                      Wiederholen
                      <select className="input small" style={{ width: 'auto' }} value={tp.repeatHours ?? 0} onChange={(e) => setType(t, { repeatHours: Number(e.target.value) || null })}>
                        <option value={0}>nein</option>
                        {[1, 2, 4, 8, 24].map((h) => (
                          <option key={h} value={h}>
                            alle {h} Std.
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="card col" style={{ gap: 10 }}>
        <ToggleRow label="Ruhezeit" sub={p.quiet.enabled ? `${p.quiet.from}–${p.quiet.to}: Push/WhatsApp warten bis danach` : undefined} checked={p.quiet.enabled} onChange={(enabled) => save({ ...p, quiet: { ...p.quiet, enabled } })} />
        {p.quiet.enabled && (
          <div className="grid-2">
            <Field label="Von">
              <input className="input" type="time" value={p.quiet.from} onChange={(e) => e.target.value && save({ ...p, quiet: { ...p.quiet, from: e.target.value } })} />
            </Field>
            <Field label="Bis">
              <input className="input" type="time" value={p.quiet.to} onChange={(e) => e.target.value && save({ ...p, quiet: { ...p.quiet, to: e.target.value } })} />
            </Field>
          </div>
        )}
        <ToggleRow
          label="Tagesübersicht"
          sub={p.digest.enabled ? `um ${p.digest.time} – nur wenn es etwas gibt` : 'Termine, Müll, Aufgaben am Morgen'}
          checked={p.digest.enabled}
          onChange={(enabled) => save({ ...p, digest: { ...p.digest, enabled } })}
        />
        {p.digest.enabled && (
          <div className="col" style={{ gap: 8, paddingLeft: 4 }}>
            <Field label="Uhrzeit">
              <input className="input" type="time" value={p.digest.time} onChange={(e) => e.target.value && save({ ...p, digest: { ...p.digest, time: e.target.value } })} />
            </Field>
            <ChannelPicker value={p.digest.channels} wa={wa} waAvail={!!ch?.whatsapp.available} push={!!ch?.push.devices} onChange={(channels) => save({ ...p, digest: { ...p.digest, channels } })} />
            <div className="chips">
              {(
                [
                  ['calendar', 'Termine'],
                  ['waste', 'Müll'],
                  ['tasks', 'Aufgaben'],
                  ['cases', 'Büro'],
                  ['meals', 'Essen'],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" className="chip" aria-pressed={p.digest.include[k]} onClick={() => save({ ...p, digest: { ...p.digest, include: { ...p.digest.include, [k]: !p.digest.include[k] } } })}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        <ToggleRow label="Zurückhaltende Inhalte" sub="Keine Beträge oder privaten Titel in Push/WhatsApp" checked={p.reduceSensitive} onChange={(reduceSensitive) => save({ ...p, reduceSensitive })} />
        <ToggleRow label="Bündeln" sub="Mehrere Hinweise kurz hintereinander als eine Nachricht" checked={p.bundle} onChange={(bundle) => save({ ...p, bundle })} />
      </div>

      <TestCard push={!!ch?.push.devices} wa={wa} />
    </div>
  );
}

function ChannelPicker({ value, onChange, push, wa, waAvail, noApp }: { value: ChannelSet; onChange: (c: ChannelSet) => void; push: boolean; wa: boolean; waAvail: boolean; noApp?: boolean }) {
  return (
    <div className="chips">
      {!noApp && (
        <button type="button" className="chip" aria-pressed={value.app} onClick={() => onChange({ ...value, app: !value.app })}>
          <Icon name="bell" size={14} /> App
        </button>
      )}
      <button type="button" className="chip" aria-pressed={value.push} onClick={() => onChange({ ...value, push: !value.push })} title={push ? undefined : 'Noch kein Gerät für Push angemeldet'}>
        <Icon name="smartphone" size={14} /> Push{!push && value.push ? ' (kein Gerät)' : ''}
      </button>
      {waAvail && (wa || value.whatsapp) && (
        <button type="button" className="chip" aria-pressed={value.whatsapp} onClick={() => onChange({ ...value, whatsapp: !value.whatsapp })} title={wa ? undefined : 'Nummer oder Einwilligung fehlt'}>
          <Icon name="message-circle" size={14} /> WhatsApp{!wa && value.whatsapp ? ' (nicht eingerichtet)' : ''}
        </button>
      )}
    </div>
  );
}

function PushCard({ ch, refetch }: { ch?: Channels; refetch: () => void }) {
  const [busy, setBusy] = useState(false);
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  useEffect(() => {
    if (!supported) return;
    void navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription().then((s) => setSubscribed(!!s)) ?? setSubscribed(false));
  }, [supported]);

  const enable = async () => {
    if (!ch?.push.publicKey) return;
    setBusy(true);
    try {
      await subscribePush(ch.push.publicKey);
      setSubscribed(true);
      toast('Push aktiv – gleich kommt eine Test-Benachrichtigung');
      void api('POST', '/api/notify/test', { channel: 'push' }).catch(() => undefined);
      refetch();
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const disable = async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      setSubscribed(false);
      toast('Push auf diesem Gerät aus');
      refetch();
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="row">
        <Icon name="smartphone" size={22} />
        <div className="grow">
          <div className="strong">Push auf diesem Gerät</div>
          <div className="small muted">
            {!ch?.push.available
              ? 'Auf dem Server nicht eingerichtet'
              : !supported
                ? isIos() && !isStandalone()
                  ? 'Auf iPhone/iPad: erst „Zum Home-Bildschirm“ hinzufügen, dann hier aktivieren'
                  : 'Dieser Browser unterstützt kein Push'
                : subscribed
                  ? `aktiv · ${ch.push.devices} ${ch.push.devices === 1 ? 'Gerät' : 'Geräte'} angemeldet`
                  : `aus${ch.push.devices ? ` · ${ch.push.devices} andere(s) Gerät(e) angemeldet` : ''}`}
          </div>
        </div>
        {ch?.push.available && supported && (subscribed ? (
          <Button size="small" onClick={() => void disable()} loading={busy}>
            Ausschalten
          </Button>
        ) : (
          <Button size="small" variant="primary" onClick={() => void enable()} loading={busy}>
            Aktivieren
          </Button>
        ))}
      </div>
      {supported && 'Notification' in window && Notification.permission === 'denied' && (
        <div className="small" style={{ color: 'var(--warn)' }}>
          {isIos() ? 'Blockiert – iPhone: Einstellungen › Mitteilungen › Zweisam › „Mitteilungen erlauben“, Töne und Banner an.' : 'Blockiert – bitte in den App-/Website-Einstellungen Benachrichtigungen erlauben.'}
        </div>
      )}
      {subscribed && (
        <div className="tiny muted">
          {isIos()
            ? 'Ton & Banner: iPhone-Einstellungen › Mitteilungen › Zweisam. Im Fokus-/Schlafmodus kommen sie leise.'
            : 'Ton & Vibration: in den Android-Einstellungen › Apps › Zweisam › Benachrichtigungen.'}
        </div>
      )}
    </div>
  );
}

function WhatsAppCard({ ch, refetch }: { ch: Channels; refetch: () => void }) {
  const [phone, setPhone] = useState(ch.whatsapp.phone ?? '');
  const [consent, setConsent] = useState(!!ch.whatsapp.consent);
  const dirty = phone !== (ch.whatsapp.phone ?? '') || consent !== !!ch.whatsapp.consent;
  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="row">
        <Icon name="message-circle" size={22} />
        <div className="grow">
          <div className="strong">WhatsApp</div>
          <div className="small muted">{ch.whatsapp.phone && ch.whatsapp.consent ? `an ${ch.whatsapp.phone}${ch.whatsapp.verified ? ' · bestätigt zugestellt' : ''}` : 'aus'}</div>
        </div>
      </div>
      <Field label="Handynummer mit Ländervorwahl">
        <input className="input" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+49 151 …" autoComplete="tel" />
      </Field>
      <ToggleRow
        label="Ich willige ein, Hinweise per WhatsApp zu bekommen"
        checked={consent}
        onChange={setConsent}
        help="Nachrichten laufen über die WhatsApp-Business-Plattform von Meta. Übertragen werden deine Nummer und der Hinweistext. Die Einwilligung kannst du jederzeit hier widerrufen."
      />
      {dirty && (
        <Button
          variant="primary"
          onClick={() =>
            void act('PUT', '/api/me/whatsapp', { phone: phone.trim() || null, consent: !!phone.trim() && consent }, { topics: ['me', 'notify'], label: 'WhatsApp', ok: phone.trim() && consent ? 'WhatsApp eingerichtet' : 'WhatsApp aus' }).then(refetch)
          }
        >
          Speichern
        </Button>
      )}
    </div>
  );
}

function TestCard({ push, wa }: { push: boolean; wa: boolean }) {
  const [res, setRes] = useState<NotificationItem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const test = async (channel: 'app' | 'push' | 'whatsapp') => {
    setBusy(channel);
    const r = await act<NotificationItem>('POST', '/api/notify/test', { channel }, { topics: ['notifications'], label: 'Testnachricht' });
    setBusy(null);
    if (r.ok) setRes(r.data);
  };
  return (
    <div className="card col" style={{ gap: 10 }}>
      <h3>Testen</h3>
      <div className="row wrap">
        <Button size="small" icon="bell" onClick={() => void test('app')} loading={busy === 'app'}>
          In der App
        </Button>
        <Button size="small" icon="smartphone" onClick={() => void test('push')} loading={busy === 'push'} disabled={!push}>
          Push
        </Button>
        {wa && (
          <Button size="small" icon="message-circle" onClick={() => void test('whatsapp')} loading={busy === 'whatsapp'}>
            WhatsApp
          </Button>
        )}
      </div>
      {res && (
        <div className="small">
          <div className="strong">{res.title}</div>
          {res.deliveries.length ? <DeliveryChips n={res} /> : <div className="muted">In der App angekommen.</div>}
          <div className="tiny muted" style={{ marginTop: 4 }}>„gesendet“ heißt: an den Dienst übergeben. „zugestellt“ erscheint erst, wenn das Gerät bzw. WhatsApp es bestätigt.</div>
        </div>
      )}
    </div>
  );
}
