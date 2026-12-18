/** KI-Assistent: Zweisam mit Claude oder ChatGPT verbinden (MCP). Zugänge anlegen, Adresse kopieren, widerrufen. */
import { useState } from 'react';
import { act } from '../../lib/actions';
import { useApi } from '../../lib/query';
import { ago } from '../../lib/format';
import { toast } from '../../lib/toast';
import { Icon } from '../../ui/icons';
import { Button, Empty, Field, Help, Segmented, Sheet, Skeleton, confirmDialog } from '../../ui/kit';

interface Token {
  id: string;
  name: string;
  access: 'read' | 'write';
  createdAt: string;
  lastUsedAt: string | null;
}
interface Created {
  url: string;
  name: string;
}

export function AiSettings() {
  const q = useApi<{ tokens: Token[]; base: string }>(['ai', 'tokens'], '/api/ai/tokens');
  const [add, setAdd] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const revoke = async (t: Token) => {
    if (!(await confirmDialog({ title: `„${t.name}“ trennen?`, text: 'Die KI hat danach keinen Zugriff mehr.', ok: 'Trennen', danger: true }))) return;
    await act('DELETE', `/api/ai/tokens/${t.id}`, undefined, { topics: ['ai'], label: 'Zugang widerrufen', ok: 'Getrennt' });
  };
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card ai-hero">
        <span className="ai-hero-ic">
          <Icon name="bot" size={26} />
        </span>
        <div className="grow">
          <div className="strong">Claude oder ChatGPT verbinden</div>
          <div className="small muted">Termine, Aufgaben, Einkauf, Essen, Finanzen und Chat – per Sprache oder Text.</div>
        </div>
        <Help>
          Die Verbindung nutzt das offene Model Context Protocol (MCP). Die KI handelt in deinem Namen und sieht, was du in der App siehst – private Einträge der anderen
          Person nicht. Einstellungen, Sicherungen und Konten bleiben gesperrt. Jeder Zugang lässt sich hier jederzeit trennen.
        </Help>
      </div>

      <div className="col" style={{ gap: 8 }}>
        <div className="row">
          <h3 className="grow">Verbundene Assistenten</h3>
        </div>
        {q.isLoading && <Skeleton rows={2} />}
        {q.data && q.data.tokens.length === 0 && <Empty icon="plug" title="Noch nichts verbunden" />}
        {(q.data?.tokens ?? []).map((t) => (
          <div key={t.id} className="card row">
            <span className="settings-ico">
              <Icon name={t.access === 'read' ? 'eye' : 'bot'} size={20} />
            </span>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="strong ellipsis">{t.name}</div>
              <div className="small muted">
                {t.access === 'read' ? 'Nur lesen' : 'Lesen & ändern'} · {t.lastUsedAt ? `zuletzt ${ago(t.lastUsedAt)}` : 'noch nicht benutzt'}
              </div>
            </div>
            <Button size="small" variant="ghost" onClick={() => void revoke(t)}>
              Trennen
            </Button>
          </div>
        ))}
        <Button variant="primary" icon="plus" onClick={() => setAdd(true)}>
          Assistent verbinden
        </Button>
      </div>
      {add && (
        <AddSheet
          onClose={() => setAdd(false)}
          onCreated={(c) => {
            setAdd(false);
            setCreated(c);
          }}
        />
      )}
      {created && <CreatedSheet c={created} onClose={() => setCreated(null)} />}
    </div>
  );
}

function AddSheet({ onClose, onCreated }: { onClose: () => void; onCreated: (c: Created) => void }) {
  const [app, setApp] = useState<'Claude' | 'ChatGPT' | 'Andere'>('Claude');
  const [name, setName] = useState('Claude');
  const [access, setAccess] = useState<'write' | 'read'>('write');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = await act<{ url: string; name: string }>('POST', '/api/ai/tokens', { name: name.trim() || app, access }, { topics: ['ai'], label: 'Zugang anlegen' });
    setBusy(false);
    if (r.ok) onCreated({ url: r.data.url, name: r.data.name });
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Assistent verbinden"
      footer={
        <Button variant="primary" block onClick={() => void save()} loading={busy} disabled={!name.trim()}>
          Zugang erstellen
        </Button>
      }
    >
      <Field label="Assistent">
        <Segmented
          full
          value={app}
          onChange={(v) => {
            setApp(v);
            setName(v === 'Andere' ? '' : v);
          }}
          options={[
            { value: 'Claude', label: 'Claude' },
            { value: 'ChatGPT', label: 'ChatGPT' },
            { value: 'Andere', label: 'Andere' },
          ]}
        />
      </Field>
      <Field label="Name">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="z. B. Claude am Handy" />
      </Field>
      <Field label="Darf">
        <Segmented
          full
          value={access}
          onChange={setAccess}
          options={[
            { value: 'write', label: 'Lesen & ändern' },
            { value: 'read', label: 'Nur lesen' },
          ]}
        />
      </Field>
    </Sheet>
  );
}

function CreatedSheet({ c, onClose }: { c: Created; onClose: () => void }) {
  const [which, setWhich] = useState<'claude' | 'chatgpt'>(/chatgpt|openai/i.test(c.name) ? 'chatgpt' : 'claude');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(c.url);
      toast('Adresse kopiert');
    } catch {
      toast('Bitte die Adresse markieren und kopieren', { kind: 'error' });
    }
  };
  const steps =
    which === 'claude'
      ? ['claude.ai → Einstellungen → Konnektoren', '„Benutzerdefinierten Konnektor hinzufügen“', 'Name „Zweisam“, Adresse einfügen → Hinzufügen', 'Im Chat über „+“ / Werkzeuge Zweisam einschalten']
      : ['chatgpt.com → Einstellungen → Apps & Konnektoren → Erweitert → Entwicklermodus an', '„Erstellen“: Name „Zweisam“, Adresse als MCP-Server-URL, Authentifizierung „Keine“', 'Im Chat über „+“ → Entwicklermodus → Zweisam wählen'];
  return (
    <Sheet
      open
      onClose={onClose}
      title="Zugang erstellt"
      footer={
        <Button variant="primary" block onClick={onClose}>
          Fertig
        </Button>
      }
    >
      <div className="banner warn small">
        <Icon name="key" size={16} />
        <span className="grow">Die Adresse ist der Schlüssel – nur jetzt sichtbar, nicht weitergeben.</span>
      </div>
      <div className="ai-url">
        <code>{c.url}</code>
        <Button icon="copy" onClick={() => void copy()}>
          Kopieren
        </Button>
      </div>
      <Segmented
        full
        value={which}
        onChange={setWhich}
        options={[
          { value: 'claude', label: 'Claude' },
          { value: 'chatgpt', label: 'ChatGPT' },
        ]}
      />
      <ol className="ai-steps">
        {steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
    </Sheet>
  );
}
