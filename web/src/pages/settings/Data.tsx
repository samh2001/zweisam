/** Verbindungen (Google, WhatsApp, Claude) und Daten (Sicherung, Wiederherstellung, Export, Speicher, Konto löschen). */
import { useRef, useState } from 'react';
import { act } from '../../lib/actions';
import { api, errorText } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { toast, toastError } from '../../lib/toast';
import { bytes, when } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Button, ErrorBox, Field, Help, Sheet, Skeleton } from '../../ui/kit';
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
  receipts: { claudeConfigured: boolean; fromEnv: boolean; model: string; localAvailable: boolean };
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

function ClaudeCard({ d }: { d: Integrations }) {
  const [key, setKey] = useState('');
  const [model, setModel] = useState(d.receipts.model);
  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="row">
        <Icon name="sparkles" size={22} />
        <span className="grow strong">Belegerkennung</span>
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
  backups: Array<{ name: string; size: number; createdAt: string }>;
  keepDays: number;
  lastAuto: string | null;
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
      <div className="card col" style={{ gap: 10 }}>
        <div className="row">
          <Icon name="hard-drive" size={22} />
          <span className="grow strong">Sicherung</span>
          <Help>Der Server sichert jede Nacht automatisch. Sicherungen enthalten alle Daten beider Personen – auch private Einträge. Bitte heruntergeladene Dateien entsprechend sicher aufbewahren.</Help>
        </div>
        {b.data && (
          <div className="small muted">
            Letzte automatische Sicherung: {b.data.lastAuto ? when(b.data.lastAuto) : 'noch keine'} · aufbewahrt {b.data.keepDays} Tage
          </div>
        )}
        <div className="row wrap">
          <Button
            icon="save"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              const r = await act('POST', '/api/backups', {}, { topics: ['backups'], label: 'Sicherung', ok: 'Sicherung erstellt' });
              setBusy(false);
              if (r.ok) void b.refetch();
            }}
          >
            Jetzt sichern
          </Button>
          <a className="btn" href="/api/backup/full" download>
            <Icon name="download" size={18} /> Vollständig herunterladen (mit Fotos)
          </a>
          <Button variant="ghost" icon="upload" onClick={() => setRestore({})}>
            Wiederherstellen
          </Button>
        </div>
        {(b.data?.backups.length ?? 0) > 0 && (
          <details className="more">
            <summary>
              <Icon name="chevron-right" size={16} /> {b.data!.backups.length} Sicherungen auf dem Server
            </summary>
            {b.data!.backups.map((x) => (
              <div key={x.name} className="row small" style={{ padding: '4px 0' }}>
                <span className="grow">
                  {when(x.createdAt)} · {bytes(x.size)}
                </span>
                <a href={`/api/backups/${encodeURIComponent(x.name)}`} download className="btn ghost small">
                  <Icon name="download" size={14} />
                </a>
                <Button size="small" variant="ghost" onClick={() => setRestore({ name: x.name })}>
                  Zurückspielen
                </Button>
              </div>
            ))}
          </details>
        )}
      </div>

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
