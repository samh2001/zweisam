import path from 'node:path';

const env = process.env;
const port = Number(env.PORT || 8090);
const dataDir = path.resolve(env.DATA_DIR || 'var');

function trustProxy(): boolean | number | string {
  const v = env.TRUST_PROXY;
  if (!v || v === 'false') return false;
  if (v === 'true') return true;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

export const config = {
  port,
  host: env.HOST || '0.0.0.0',
  dataDir,
  filesDir: path.join(dataDir, 'files'),
  backupDir: path.resolve(env.BACKUP_DIR || path.join(dataDir, 'backups')),
  webDist: path.resolve(env.WEB_DIST || 'dist/web'),
  publicUrl: (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  get cookieSecure() {
    return env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : this.publicUrl.startsWith('https://');
  },
  trustProxy: trustProxy(),
  appSecret: env.APP_SECRET || null,
  setupToken: env.SETUP_TOKEN || null,
  version: env.APP_VERSION || '1.0.0',
  isTest: env.NODE_ENV === 'test' || env.VITEST === 'true',
  disableScheduler: env.DISABLE_SCHEDULER === 'true',
  logLevel: env.LOG_LEVEL || (env.NODE_ENV === 'production' ? 'info' : 'warn'),
  backupKeepDays: Number(env.BACKUP_KEEP_DAYS || 14),
  /** Anruf-Vermittler (TURN/STUN) – leer = Anrufe nur direkt (gleiches WLAN); siehe deploy/server */
  turn: {
    host: env.TURN_HOST || null,
    port: Number(env.TURN_PORT || 3478),
    /** zusätzlicher Weg nur über UDP (443), leer = aus */
    altPort: Number(env.TURN_ALT_PORT || 0),
    /** Ordner, in den die Einstellungen für den Vermittler geschrieben werden */
    confDir: env.TURN_CONF_DIR || null,
  },
  // Externe Dienste (Basisadressen überschreibbar für Tests/Attrappen)
  google: {
    clientId: env.GOOGLE_CLIENT_ID || null,
    clientSecret: env.GOOGLE_CLIENT_SECRET || null,
    apiBase: env.GOOGLE_API_BASE || 'https://www.googleapis.com',
    authUrl: env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    revokeUrl: env.GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke',
    userinfoUrl: env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo',
  },
  whatsapp: {
    apiBase: env.WHATSAPP_API_BASE || 'https://graph.facebook.com/v21.0',
  },
  anthropic: {
    apiKey: env.ANTHROPIC_API_KEY || null,
    baseUrl: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
  },
  openai: {
    apiKey: env.OPENAI_API_KEY || null,
    baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com',
  },
  productDb: {
    bases: (env.PRODUCT_DB_BASES ||
      'https://de.openfoodfacts.org,https://world.openfoodfacts.org,https://de.openbeautyfacts.org,https://world.openbeautyfacts.org,https://world.openproductsfacts.org,https://world.openpetfoodfacts.org')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  weather: {
    base: env.WEATHER_BASE || 'https://api.open-meteo.com',
    geoBase: env.GEOCODING_BASE || 'https://geocoding-api.open-meteo.com',
  },
  /** Für Tests: externe Abrufe abschalten */
  offline: env.ZWEISAM_OFFLINE === 'true',
  /** Tesseract-Sprachdaten (lokale Belegerkennung) */
  ocrLangPath: env.OCR_LANG_PATH || null,
};

export type Config = typeof config;
