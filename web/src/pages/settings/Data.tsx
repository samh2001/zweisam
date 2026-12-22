/** Verbindungen (Google, WhatsApp, ChatGPT, Claude) und Daten (Sicherung, Wiederherstellung, Export, Speicher, Konto löschen). */
import { useRef, useState } from 'react';
import { act } from '../../lib/actions';
import { api, errorText } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { toast, toastError } from '../../lib/toast';
import { bytes, when } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Button, ErrorBox, Field, Help, Segmented, Sheet, Skeleton, ToggleRow, confirmDialog } from '../../ui/kit';
import { saveHousehold } from './Settings';
import type { BackupSettings } from '@shared/settings';
import { PasswordInput } from '../auth/PasswordInput';

interface Integrations {
  google: { configured: boolean; fromEnv: boolean; clientId: string | null; redirectUri: string };
  whatsapp: {
    configured: boolean;
    phoneNumberId: string | null;
    hasToken: boolean;
    hasAppSecret: boolean;
    hasVerifyToken: boolean;
    templateNotify: string;
    templateDigest: string;
    templateLang: string;
    webhookUrl: string;
  };
  receipts: { claudeConfigured: boolean; fromEnv: boolean; model: string; openai: { configured: boolean; fromEnv: boolean; model: string }; localAvailable: boolean };
  productLookup: { enabled: boolean; offline: boolean };
  publicUrl: string;
}

function Copyable({ value }: { value: string }) {
  return (
    <div className="row" style={{ gap: 6 }}>
      <input className="input small" readOnly value={value} onFocus={(e) => e.target.select()} />
      <Button size="small" icon="copy" onClick={() => void navigator.clipboard?.writeText(value).then(() => toast('Kopiert'))}>
        Kopieren
      </Button>
    </div>
  );
}

function Status({ ok, text }: { ok: boolean; text: string }) {
  return (
    <span className={`badge${ok ? ' ok' : ''}`}>
      <Icon name={ok ? 'check' : 'circle-dot'} size={12} /> {text}
    </span>
  );
}

export function IntegrationsSettings() {
  const q = useApi<Integrations>(['settings', 'integrations'], '/api/settings/integrations');
  if (q.isLoading) return <Skeleton rows={6} />;
  if (!q.data) return <ErrorBox error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  return (
    <div className="col" style={{ gap: 16 }}>
      <GoogleCard d={d} />
      <WhatsAppCard d={d} />
      <OpenAiCard d={d} />
      <ClaudeCard d={d} />
    </div>
  );
}

function GoogleCard({ d }: { d: Integrations }) {
  const [clientId, setClientId] = useState(d.google.clientId ?? '');
  const [secret, setSecret] = useState('');
  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="row">
        <Icon name="calendar" size={22} />
        <span className="grow strong">Google Kalender</span>
        <Status ok={d.google.configured} text={d.google.configured ? 'eingerichtet' : 'nicht eingerichtet'} />
        <Help>
          In der Google Cloud Console ein Projekt anlegen, „Google Calendar API“ aktivieren, OAuth-Zustimmungsbildschirm auf „In Produktion“ stellen (sonst laufen Verbindungen nach 7 Tagen ab), dann eine OAuth-Client-ID vom Typ „Webanwendung“ mit der Weiterleitungs-URI unten erstellen. Danach verbindet jede Person unter Einstellungen → Kalender ihr eigenes Konto.
        </Help>
      </div>
      <Field label="Weiterleitungs-URI (in Google eintragen)">
        <Copyable value={d.google.redirectUri} />
      </Field>
      {d.google.fromEnv ? (
        <div className="small muted">Über die Serverkonfiguration gesetzt.</div>
      ) : (
        <>
          <Field label="Client-ID">
            <input className="input" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="….apps.googleusercontent.com" autoComplete="off" />
          </Field>
          <Field label="Client-Geheimnis">
            <PasswordInput value={secret} onChange={setSecret} autoComplete="off" placeholder={d.google.configured ? '•••••• (gespeichert)' : ''} />
          </Field>
          <Button
            variant="primary"
            disabled={!clientId.trim() || (!secret && !d.google.configured)}
            onClick={() =>
              void act('PUT', '/api/settings/integrations/google', { clientId: clientId.trim() || null, ...(secret ? { clientSecret: secret } : {}) }, { topics: ['settings', 'calendar'], label: 'Google', ok: 'Google gespeichert' }).then(() => setSecret(''))
            }
          >
            Speichern
          </Button>
        </>
      )}
    </div>
  );
}

function WhatsAppCard({ d }: { d: Integrations }) {
  const w = d.whatsapp;
  const [f, setF] = useState({ phoneNumberId: w.phoneNumberId ?? '', token: '', appSecret: '', verifyToken: '', templateNotify: w.templateNotify, templateDigest: w.templateDigest, templateLang: w.templateLang });
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="row">
        <Icon name="message-circle" size={22} />
        <span className="grow strong">WhatsApp</span>
        <Status ok={w.configured} text={w.configured ? 'eingerichtet' : 'nicht eingerichtet'} />
        <Help>
          Braucht ein Meta-Business-Konto mit WhatsApp Cloud API, eine eigene Absendernummer und zwei genehmigte Vorlagen (Hinweis mit zwei Textfeldern, Tagesübersicht). Pro Nachricht können bei Meta Kosten anfallen. Jede Person muss in ihren Benachrichtigungen selbst einwilligen.
        </Help>
      </div>
      <Field label="Webhook-URL (bei Meta eintragen)">
        <Copyable value={w.webhookUrl} />
      </Field>
      <Field label="Telefonnummer-ID">
        <input className="input" inputMode="numeric" value={f.phoneNumberId} onChange={(e) => set('phoneNumberId', e.target.value.replace(/\D/g, ''))} />
      </Field>
      <Field label="Zugriffstoken">
        <PasswordInput value={f.token} onChange={(v) => set('token', v)} autoComplete="off" placeholder={w.hasToken ? '•••••• (gespeichert)' : ''} />
      </Field>
      <div className="grid-2">
        <Field label="App-Geheimnis" help="Zur Prüfung der Webhook-Signatur.">
          <PasswordInput value={f.appSecret} onChange={(v) => set('appSecret', v)} autoComplete="off" placeholder={w.hasAppSecret ? '••• (gespeichert)' : ''} />
        </Field>
        <Field label="Verify-Token" help="Frei wählbar (mind. 8 Zeichen), identisch bei Meta eintragen.">
          <PasswordInput value={f.verifyToken} onChange={(v) => set('verifyToken', v)} autoComplete="off" placeholder={w.hasVerifyToken ? '••• (gespeichert)' : ''} />
        </Field>
      </div>
      <details className="more">
        <summary>
          <Icon name="chevron-right" size={16} /> Vorlagen
        </summary>
        <div className="grid-2">
          <Field label="Hinweis">
            <input className="input" value={f.templateNotify} onChange={(e) => set('templateNotify', e.target.value)} />
          </Field>
          <Field label="Tagesübersicht">
            <input className="input" value={f.templateDigest} onChange={(e) => set('templateDigest', e.target.value)} />
          </Field>
          <Field label="Sprache">
            <input className="input" value={f.templateLang} onChange={(e) => set('templateLang', e.target.value)} />
          </Field>
        </div>
      </details>
      <Button
        variant="primary"
        disabled={!f.phoneNumberId}
        onClick={() =>
          void act(
            'PUT',
            '/api/settings/integrations/whatsapp',
            {
              phoneNumberId: f.phoneNumberId || null,
              ...(f.token ? { token: f.token } : {}),
              ...(f.appSecret ? { appSecret: f.appSecret } : {}),
              ...(f.verifyToken ? { verifyToken: f.verifyToken } : {}),
              templateNotify: f.templateNotify,
              templateDigest: f.templateDigest,
              templateLang: f.templateLang,
            },
            { topics: ['settings', 'notify'], label: 'WhatsApp', ok: 'WhatsApp gespeichert' },
          ).then(() => setF((x) => ({ ...x, token: '', appSecret: '', verifyToken: '' })))
        }
      >
        Speichern
      </Button>
    </div>
  );
}

function OpenAiCard({ d }: { d: Integrations }) {
  const { me } = useSession();
  const o = d.receipts.openai;
  const [key, setKey] = useState('');
  const put = (body: Record<string, unknown>, ok: string) => act('PUT', '/api/settings/integrations/openai', body, { topics: ['settings', 'me'], label: 'ChatGPT', ok });
  const active = me.household.receipts.engine === 'openai';
  const activate = async () => {
    if (await confirmDialog({ title: 'Belege mit ChatGPT erkennen?', text: 'Belegbilder werden dann zur Erkennung an OpenAI (ChatGPT) übertragen.', ok: 'Einverstanden' }))
      await saveHousehold({ receipts: { engine: 'openai' } });
  };
  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="row">
        <Icon name="sparkles" size={22} />
        <span className="grow strong">Belegerkennung mit ChatGPT</span>
        <Help>
          Liest Händler, Datum, Summe und Positionen aus dem Beleg. Das Bild wird dafür an OpenAI übertragen, erkannte Werte werden immer zur Prüfung angezeigt. Den Schlüssel gibt es auf platform.openai.com
          unter „API keys“; das API-Guthaben ist unabhängig vom ChatGPT-Abo. Günstig (GPT-6 Luna) kostet weit unter einem Cent je Beleg, Genauer (GPT-6.1 Terra) etwa das Zehnfache.
        </Help>
      </div>
      <div className="row wrap" style={{ gap: 6 }}>
        <Status ok={o.configured} text={o.configured ? 'Schlüssel hinterlegt' : 'kein Schlüssel'} />
        {o.configured && <Status ok={active} text={active ? 'wird für Belege genutzt' : 'nicht aktiv'} />}
      </div>
      {o.fromEnv ? (
        <div className="small muted">Schlüssel über die Serverkonfiguration gesetzt.</div>
      ) : (
        <Field label="OpenAI-API-Schlüssel">
          <PasswordInput value={key} onChange={setKey} autoComplete="off" placeholder={o.configured ? '•••••• (gespeichert)' : 'sk-…'} />
        </Field>
      )}
      <Field label="Modell">
        <Segmented
          value={o.model}
          onChange={(model) => void put({ model }, 'Gespeichert')}
          options={[
            { value: 'gpt-6-luna', label: 'Günstig' },
            { value: 'gpt-6.1-terra', label: 'Genauer' },
          ]}
        />
      </Field>
      <div className="row wrap">
        {!o.fromEnv && (
          <Button
            variant="primary"
            disabled={!key.trim()}
            onClick={async () => {
              const r = await put({ apiKey: key.trim() }, 'Gespeichert');
              if (!r.ok) return;
              setKey('');
              if (!active) await activate();
            }}
          >
            Speichern
          </Button>
        )}
        {o.configured && !active && !key && <Button onClick={() => void activate()}>Für Belege nutzen</Button>}
        {o.configured && !o.fromEnv && (
          <Button
            variant="ghost"
            onClick={async () => {
              const r = await put({ apiKey: null }, 'Schlüssel entfernt');
              if (r.ok && active) await saveHousehold({ receipts: { engine: 'local' } });
            }}
          >
            Schlüssel entfernen
          </Button>
        )}
      </div>
    </div>
  );
}

function ClaudeCard({ d }: { d: Integrations }) {
  const [key, setKey] = useState('');
  const [model, setModel] = useState(d.receipts.model);
  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="row">
        <Icon name="sparkles" size={22} />
        <span className="grow strong">Belegerkennung mit Claude</span>
        <Help>
          Lokal: Texterkennung auf dem eigenen Server, nichts verlässt das Haus. Claude (Anthropic): erkennt Positionen deutlich zuverlässiger; das Belegbild wird dafür an Anthropic übertragen. Nur wenn unter Module → Finanzen „Claude“ gewählt ist oder du es beim Beleg ausdrücklich bestätigst. Erkannte Werte werden immer zur Prüfung angezeigt.
        </Help>
      </div>
      <div className="row wrap" style={{ gap: 6 }}>
        <Status ok={d.receipts.localAvailable} text={d.receipts.localAvailable ? 'Lokal verfügbar' : 'Lokal nicht installiert'} />
        <Status ok={d.receipts.claudeConfigured} text={d.receipts.claudeConfigured ? 'Claude-Schlüssel hinterlegt' : 'kein Claude-Schlüssel'} />
      </div>
      {d.receipts.fromEnv ? (
        <div className="small muted">Schlüssel über die Serverkonfiguration gesetzt.</div>
      ) : (
        <Field label="Anthropic-API-Schlüssel">
          <PasswordInput value={key} onChange={setKey} autoComplete="off" placeholder={d.receipts.claudeConfigured ? '•••••• (gespeichert)' : 'sk-ant-…'} />
        </Field>
      )}
      <Field label="Modell">
        <input className="input" value={model} onChange={(e) => setModel(e.target.value)} />
      </Field>
      <div className="row wrap">
        <Button
          variant="primary"
          disabled={!key && model === d.receipts.model}
          onClick={() => void act('PUT', '/api/settings/integrations/claude', { ...(key ? { apiKey: key } : {}), model: model.trim() }, { topics: ['settings', 'me'], label: 'Claude', ok: 'Gespeichert' }).then(() => setKey(''))}
        >
          Speichern
        </Button>
        {d.receipts.claudeConfigured && !d.receipts.fromEnv && (
          <Button variant="ghost" onClick={() => void act('PUT', '/api/settings/integrations/claude', { apiKey: null }, { topics: ['settings', 'me'], label: 'Claude', ok: 'Schlüssel entfernt' })}>
            Schlüssel entfernen
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Daten

interface Backups {
  backups: Array<{ name: string; size: number; createdAt: string; full: boolean }>;
  keepDays: number;
  lastAuto: string | null;
  lastFull: string | null;
  error: string | null;
  next: string | null;
  offsite: { last: string | null; error: string | null; hasPassword: boolean };
}

function saveBackup(patch: Partial<BackupSettings>, ok = 'Gespeichert') {
  return act('PATCH', '/api/settings/household', { backup: patch }, { topics: ['settings', 'me', 'backups'], label: 'Sicherung', ok });
}

/** Sicherung: Zustand, Plan, Kopie auf zweiten Speicher, manuell sichern/herunterladen/wiederherstellen */
function BackupCard({ b, refetch, onRestore }: { b?: Backups; refetch: () => void; onRestore: (r: { name?: string }) => void }) {
  const { me } = useSession();
  const plan = me.household.backup;
  const [busy, setBusy] = useState<'db' | 'full' | 'test' | null>(null);
  const [site, setSite] = useState({ url: plan?.offsite.url ?? '', user: plan?.offsite.user ?? '' });
  const [pass, setPass] = useState('');
  if (!plan) return null;
  const run = async (full: boolean) => {
    setBusy(full ? 'full' : 'db');
    const r = await act('POST', '/api/backups', { full }, { topics: ['backups'], label: 'Sicherung', ok: full ? 'Vollständige Sicherung erstellt' : 'Sicherung erstellt' });
    setBusy(null);
    if (r.ok) refetch();
  };
  const saveSite = async (test: boolean) => {
    setBusy('test');
    const url = site.url.trim();
    if (url !== plan.offsite.url || site.user.trim() !== plan.offsite.user) await saveBackup({ offsite: { enabled: true, url, user: site.user.trim() } }, 'Speicher gespeichert');
    if (pass) {
      await act('PUT', '/api/backups/offsite-password', { password: pass }, { topics: ['backups'], label: 'Passwort', silent: true });
      setPass('');
    }
    if (test) await act('POST', '/api/backups/offsite-test', { copy: true }, { topics: ['backups'], label: 'Speicher prüfen', ok: 'Verbunden – Kopie abgelegt' });
    setBusy(null);
    refetch();
  };
  const ok = b && !b.error;
  const fullN = b?.backups.filter((x) => x.full).length ?? 0;
  return (
    <div className="card col backup-card" style={{ gap: 14 }}>
      <div className="row">
        <span className={`backup-state${b?.error ? ' bad' : ok && b?.lastAuto ? ' good' : ''}`}>
          <Icon name={b?.error ? 'alert' : 'hard-drive'} size={20} />
        </span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="strong">Sicherung</div>
          <div className="small muted">
            {b?.error ? `Fehler: ${b.error}` : b?.lastAuto ? `Zuletzt ${when(b.lastAuto)}` : 'Noch keine automatische Sicherung'}
            {b?.next ? ` · nächste ${when(b.next)}` : !plan.auto ? ' · automatisch aus' : ''}
          </div>
        </div>
        <Help>Sicherungen enthalten alle Daten beider Personen – auch private Einträge. Heruntergeladene Dateien bitte sicher aufbewahren. Bei einem Fehler kommt eine Benachrichtigung.</Help>
      </div>

      <ToggleRow label="Automatisch sichern" checked={plan.auto} onChange={(auto) => void saveBackup({ auto })} />
      {plan.auto && (
        <>
          <Field label="Wie oft">
            <Segmented<BackupSettings['every']>
              full
              value={plan.every}
              onChange={(every) => void saveBackup({ every })}
              options={[
                { value: 'daily', label: 'Täglich' },
                { value: 'twice', label: '2× täglich' },
                { value: 'weekly', label: 'Sonntags' },
              ]}
            />
          </Field>
          <div className="form-grid">
            <Field label="Uhrzeit">
              <input className="input" type="time" value={plan.time} onChange={(e) => e.target.value && void saveBackup({ time: e.target.value })} />
            </Field>
            <Field label="Aufbewahren">
              <select className="input" value={plan.keepDays} onChange={(e) => void saveBackup({ keepDays: Number(e.target.value) })}>
                {[7, 14, 30, 60, 90, 180].map((d) => (
                  <option key={d} value={d}>
                    {d} Tage
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Mit Fotos, Belegen und Dokumenten" help="Die vollständige Sicherung ist größer und enthält zusätzlich alle hochgeladenen Dateien.">
            <Segmented<BackupSettings['withFiles']>
              full
              value={plan.withFiles}
              onChange={(withFiles) => void saveBackup({ withFiles })}
              options={[
                { value: 'off', label: 'Nie' },
                { value: 'weekly', label: 'Wöchentlich' },
                { value: 'monthly', label: 'Monatlich' },
              ]}
            />
          </Field>
        </>
      )}

      <div className="backup-sub">
        <ToggleRow
          label="Kopie auf zweitem Speicher"
          sub={plan.offsite.enabled ? (b?.offsite.error ? `Fehler: ${b.offsite.error}` : b?.offsite.last ? `Zuletzt ${when(b.offsite.last)}` : 'Noch keine Kopie') : 'Schutz, falls der Server ausfällt'}
          checked={plan.offsite.enabled}
          onChange={(enabled) => void saveBackup({ offsite: { ...plan.offsite, enabled } })}
          help="Jede Sicherung wird zusätzlich per WebDAV kopiert, z. B. auf eine Hetzner Storage Box (https://u12345.your-storagebox.de/zweisam) oder in eine Nextcloud. Den Ordner vorher dort anlegen. Ältere Kopien dort bei Bedarf selbst löschen."
        />
        {plan.offsite.enabled && (
          <div className="col" style={{ gap: 10, marginTop: 10 }}>
            <Field label="Adresse (WebDAV-Ordner)">
              <input className="input" type="url" inputMode="url" value={site.url} onChange={(e) => setSite({ ...site, url: e.target.value })} placeholder="https://…" autoComplete="off" />
            </Field>
            <div className="form-grid">
              <Field label="Benutzer">
                <input className="input" value={site.user} onChange={(e) => setSite({ ...site, user: e.target.value })} autoComplete="off" autoCapitalize="off" />
              </Field>
              <Field label="Passwort">
                <PasswordInput value={pass} onChange={setPass} autoComplete="new-password" placeholder={b?.offsite.hasPassword ? '•••••••• (gespeichert)' : undefined} />
              </Field>
            </div>
            <Button icon="cloud-upload" loading={busy === 'test'} disabled={!site.url.trim().startsWith('https://')} onClick={() => void saveSite(true)}>
              Speichern & prüfen
            </Button>
          </div>
        )}
      </div>

      <div className="row wrap">
        <Button icon="save" loading={busy === 'db'} onClick={() => void run(false)}>
          Jetzt sichern
        </Button>
        <a className="btn" href="/api/backup/full" download>
          <Icon name="download" size={18} /> Herunterladen (mit Fotos)
        </a>
        <Button variant="ghost" icon="upload" onClick={() => onRestore({})}>
          Wiederherstellen
        </Button>
      </div>
      {(b?.backups.length ?? 0) > 0 && (
        <details className="more">
          <summary>
            <Icon name="chevron-right" size={16} /> {b!.backups.length} Sicherungen auf dem Server{fullN ? ` · ${fullN} mit Fotos` : ''} · {plan.keepDays} Tage
          </summary>
          {b!.backups.map((x) => (
            <div key={x.name} className="row small" style={{ padding: '4px 0' }}>
              <Icon name={x.full ? 'image' : 'database'} size={15} className="muted" />
              <span className="grow">
                {when(x.createdAt)} · {bytes(x.size)}
              </span>
              <a href={`/api/backups/${encodeURIComponent(x.name)}`} download className="btn ghost small" aria-label="Herunterladen">
                <Icon name="download" size={14} />
              </a>
              <Button size="small" variant="ghost" onClick={() => onRestore({ name: x.name })}>
                Zurückspielen
              </Button>
            </div>
          ))}
          <Button size="small" variant="ghost" icon="image" loading={busy === 'full'} onClick={() => void run(true)}>
            Mit Fotos sichern
          </Button>
        </details>
      )}
    </div>
  );
}

export function DataSettings() {
  const { me } = useSession();
  const b = useApi<Backups>(['backups'], '/api/backups');
  const st = useApi<{ files: number; fileBytes: number; dbBytes: number; maxFile: number }>(['settings', 'storage'], '/api/settings/storage');
  const [restore, setRestore] = useState<{ name?: string } | null>(null);
  const [del, setDel] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="col" style={{ gap: 16 }}>
      <BackupCard b={b.data} refetch={() => void b.refetch()} onRestore={setRestore} />

      <div className="card col" style={{ gap: 10 }}>
        <div className="row">
          <Icon name="download" size={22} />
          <span className="grow strong">Meine Daten exportieren</span>
          <Help>Alle Daten als JSON-Dateien (Datenschutz-Auskunft). Private Einträge der anderen Person sind nicht enthalten.</Help>
        </div>
        <div className="row wrap">
          <a className="btn" href="/api/export" download>
            <Icon name="download" size={18} /> Export (ZIP)
          </a>
          <a className="btn ghost" href="/api/finance/export.csv" download>
            <Icon name="download" size={18} /> Finanzen (CSV)
          </a>
        </div>
      </div>

      {st.data && (
        <div className="card col" style={{ gap: 6 }}>
          <div className="strong">Speicher</div>
          <div className="small muted">
            Datenbank {bytes(st.data.dbBytes)} · {st.data.files} Dateien ({bytes(st.data.fileBytes)}) · max. {bytes(st.data.maxFile)} je Datei
          </div>
        </div>
      )}

      <div className="card col" style={{ gap: 10, borderColor: 'color-mix(in srgb, var(--danger) 30%, transparent)' }}>
        <div className="strong" style={{ color: 'var(--danger)' }}>
          Konto löschen
        </div>
        <div className="small muted">Persönliche Daten von {me.user?.name} werden gelöscht. Gemeinsame Einträge bleiben für die andere Person erhalten. Vorher wird automatisch gesichert.</div>
        <Button variant="danger" onClick={() => setDel(true)}>
          Konto löschen …
        </Button>
      </div>

      {restore && <RestoreSheet name={restore.name} onClose={() => setRestore(null)} />}
      {del && <DeleteSheet onClose={() => setDel(false)} />}
    </div>
  );
}

function RestoreSheet({ name, onClose }: { name?: string; onClose: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('password', password);
      if (name) fd.append('name', name);
      if (picked) fd.append('file', picked, picked.name);
      await api('POST', '/api/backups/restore', fd);
      toast('Wiederhergestellt – lädt neu …');
      setTimeout(() => location.reload(), 800);
    } catch (e) {
      toastError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Wiederherstellen"
      footer={
        <Button variant="danger" block loading={busy} disabled={!password || (!name && !picked)} onClick={() => void run()}>
          Jetzt wiederherstellen
        </Button>
      }
    >
      <div className="banner warn small">
        <Icon name="alert" size={16} /> Der aktuelle Stand wird durch die Sicherung ersetzt (vorher wird automatisch gesichert). Beide Geräte laden danach neu.
      </div>
      {name ? (
        <div className="small">Sicherung: {name}</div>
      ) : (
        <>
          <Button icon="upload" onClick={() => file.current?.click()}>
            {picked ? picked.name : 'Sicherungsdatei wählen'}
          </Button>
          <input ref={file} type="file" accept=".zip,.gz,.db,application/zip,application/gzip" hidden onChange={(e) => setPicked(e.target.files?.[0] ?? null)} />
        </>
      )}
      <Field label="Dein Passwort">
        <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
      </Field>
    </Sheet>
  );
}

function DeleteSheet({ onClose }: { onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      open
      onClose={onClose}
      title="Konto löschen"
      footer={
        <Button
          variant="danger"
          block
          loading={busy}
          disabled={!password || confirm !== 'LÖSCHEN'}
          onClick={async () => {
            setBusy(true);
            try {
              await api('POST', '/api/me/delete', { password, confirm });
              location.href = '/';
            } catch (e) {
              toastError(errorText(e));
              setBusy(false);
            }
          }}
        >
          Endgültig löschen
        </Button>
      }
    >
      <Field label="Passwort">
        <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
      </Field>
      <Field label="Zur Bestätigung LÖSCHEN eingeben">
        <input className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoCapitalize="characters" />
      </Field>
    </Sheet>
  );
}
