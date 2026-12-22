import { config } from '../config';
import { db, json, nowIso } from '../db/db';
import { decryptSecret, encryptSecret } from './crypto';
import { cleanHidden } from '@shared/hide';
import {
  MODULES,
  defaultHousehold,
  defaultNotifyPrefs,
  mergeDefaults,
  type DesignSettings,
  type HouseholdSettings,
  type ModuleKey,
  type NotifyPrefs,
} from '@shared/settings';

export function getHousehold(): HouseholdSettings {
  const row = db().prepare("SELECT value FROM settings WHERE key = 'household'").get() as { value: string } | undefined;
  return mergeDefaults(defaultHousehold(), json(row?.value, {}));
}

export function setHousehold(h: HouseholdSettings) {
  db()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('household', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, version = version + 1`,
    )
    .run(JSON.stringify(h), nowIso());
}

export function householdTz(): string {
  return getHousehold().timezone || 'Europe/Berlin';
}

export function getUserSetting<T>(userId: string, key: string, def: T): T {
  const row = db().prepare('SELECT value FROM user_settings WHERE user_id = ? AND key = ?').get(userId, key) as
    | { value: string }
    | undefined;
  return mergeDefaults(def, json(row?.value, null));
}

/** Eigenes Aussehen einer Person (null = wie der Haushalt) */
export function userDesign(userId: string): DesignSettings | null {
  const row = db().prepare("SELECT value FROM user_settings WHERE user_id = ? AND key = 'design'").get(userId) as { value: string } | undefined;
  if (!row) return null;
  return mergeDefaults(getHousehold().design, json(row.value, null));
}

/** Startseite einer Person (null = Übersicht) */
export function userStartPage(userId: string): ModuleKey | null {
  const row = db().prepare("SELECT value FROM user_settings WHERE user_id = ? AND key = 'start'").get(userId) as { value: string } | undefined;
  const v = json<string | null>(row?.value, null);
  return v && v in MODULES && v !== 'dashboard' && v !== 'settings' ? (v as ModuleKey) : null;
}

/** Ausgeblendete Bereiche/Funktionen einer Person */
export function userHidden(userId: string): string[] {
  const row = db().prepare("SELECT value FROM user_settings WHERE user_id = ? AND key = 'hidden'").get(userId) as { value: string } | undefined;
  return cleanHidden(json<unknown>(row?.value, []));
}

export function setUserSetting(userId: string, key: string, value: unknown) {
  db()
    .prepare(
      `INSERT INTO user_settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(userId, key, JSON.stringify(value), nowIso());
}

export function notifyPrefs(userId: string): NotifyPrefs {
  return getUserSetting(userId, 'notify', defaultNotifyPrefs());
}

// ---------------------------------------------------------------- Meta / Geheimnisse

export function getMeta(key: string): string | null {
  const r = db().prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return r?.value ?? null;
}

export function setMeta(key: string, value: string) {
  db().prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function getSecret(key: string): string | null {
  const r = db().prepare('SELECT value FROM secrets WHERE key = ?').get(key) as { value: string } | undefined;
  return decryptSecret(r?.value);
}

export function setSecret(key: string, value: string | null) {
  if (value === null || value === '') {
    db().prepare('DELETE FROM secrets WHERE key = ?').run(key);
    return;
  }
  db()
    .prepare(
      `INSERT INTO secrets (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, encryptSecret(value), nowIso());
}

// ---------------------------------------------------------------- Integrationen (ENV hat Vorrang)

/** Belegerkennung über OpenAI: erstes = Standard (günstigstes mit Bildverständnis), zweites = genauer */
export const OPENAI_MODELS = ['gpt-6-luna', 'gpt-6.1-terra'] as const;
export type OpenAiModel = (typeof OPENAI_MODELS)[number];

export interface IntegrationConfig {
  google: { clientId: string | null; clientSecret: string | null; fromEnv: boolean };
  whatsapp: {
    phoneNumberId: string | null;
    token: string | null;
    appSecret: string | null;
    verifyToken: string | null;
    templateNotify: string | null;
    templateDigest: string | null;
    templateLang: string;
  };
  anthropic: { apiKey: string | null; model: string; fromEnv: boolean };
  openai: { apiKey: string | null; model: OpenAiModel; fromEnv: boolean };
}

export function integrations(): IntegrationConfig {
  const wa = json<Record<string, string | null>>(getSecret('whatsapp'), {});
  return {
    google: {
      clientId: config.google.clientId ?? getSecret('google.clientId'),
      clientSecret: config.google.clientSecret ?? getSecret('google.clientSecret'),
      fromEnv: !!config.google.clientId,
    },
    whatsapp: {
      phoneNumberId: wa.phoneNumberId ?? (process.env.WHATSAPP_PHONE_NUMBER_ID || null),
      token: wa.token ?? (process.env.WHATSAPP_TOKEN || null),
      appSecret: wa.appSecret ?? (process.env.WHATSAPP_APP_SECRET || null),
      verifyToken: wa.verifyToken ?? null,
      templateNotify: wa.templateNotify ?? 'zweisam_hinweis',
      templateDigest: wa.templateDigest ?? 'zweisam_tagesuebersicht',
      templateLang: wa.templateLang ?? 'de',
    },
    anthropic: {
      apiKey: config.anthropic.apiKey ?? getSecret('anthropic.apiKey'),
      model: getMeta('anthropic.model') || process.env.ANTHROPIC_MODEL || 'claude-opus-5-5',
      fromEnv: !!config.anthropic.apiKey,
    },
    openai: {
      apiKey: config.openai.apiKey ?? (getSecret('openai.apiKey') || null),
      model: OPENAI_MODELS.find((m) => m === getMeta('openai.model')) ?? OPENAI_MODELS[0],
      fromEnv: !!config.openai.apiKey,
    },
  };
}
