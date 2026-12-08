/**
 * WhatsApp über die offizielle WhatsApp Business Cloud API (Meta).
 * Nachrichten außerhalb eines Kundengesprächs gehen nur als freigegebene Vorlage (Template).
 * Zustellstatus kommt per Webhook – erst dann gilt eine Nachricht als „zugestellt“.
 */
import crypto from 'node:crypto';
import { config } from '../config';
import { integrations } from '../lib/settings';

export class WhatsAppError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
  ) {
    super(message);
  }
}

export function whatsappConfigured(): boolean {
  const w = integrations().whatsapp;
  return !!(w.phoneNumberId && w.token);
}

/** Vorlagen-Parameter dürfen keine Zeilenumbrüche, Tabs oder mehr als 4 Leerzeichen enthalten. */
export function cleanParam(s: string, max = 900): string {
  return s
    .replace(/[\r\n\t]+/g, ' · ')
    .replace(/ {4,}/g, '   ')
    .trim()
    .slice(0, max) || '–';
}

export function normalizePhone(p: string): string | null {
  let s = p.replace(/[\s()/.-]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('0')) s = '+49' + s.slice(1);
  if (!/^\+\d{8,15}$/.test(s)) return null;
  return s;
}

export async function sendTemplate(phone: string, template: string, params: string[]): Promise<{ id: string }> {
  const w = integrations().whatsapp;
  if (!w.phoneNumberId || !w.token) throw new WhatsAppError('WhatsApp ist nicht eingerichtet', false);
  const to = phone.replace(/^\+/, '');
  const body = {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: {
      name: template,
      language: { code: w.templateLang || 'de' },
      components: params.length ? [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: cleanParam(p) })) }] : [],
    },
  };
  let r: Response;
  try {
    r = await fetch(`${config.whatsapp.apiBase}/${encodeURIComponent(w.phoneNumberId)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${w.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new WhatsAppError('WhatsApp-Dienst nicht erreichbar', true);
  }
  const j = (await r.json().catch(() => ({}))) as {
    messages?: Array<{ id: string }>;
    error?: { message?: string; code?: number; error_data?: { details?: string } };
  };
  if (!r.ok || !j.messages?.[0]?.id) {
    const code = j.error?.code;
    const detail = j.error?.error_data?.details || j.error?.message || `HTTP ${r.status}`;
    let msg = `WhatsApp: ${detail}`;
    if (code === 190 || r.status === 401) msg = 'WhatsApp: Zugriffstoken ungültig oder abgelaufen';
    if (code === 132001) msg = `WhatsApp: Vorlage „${template}“ nicht gefunden oder nicht freigegeben`;
    if (code === 131030) msg = 'WhatsApp: Empfängernummer ist (im Testmodus) nicht freigeschaltet';
    if (code === 131047) msg = 'WhatsApp: 24-Stunden-Fenster abgelaufen – nur freigegebene Vorlagen erlaubt';
    throw new WhatsAppError(msg, r.status >= 500 || r.status === 429);
  }
  return { id: j.messages[0].id };
}

export function verifySignature(raw: string, header: string | undefined): boolean {
  const secret = integrations().whatsapp.appSecret;
  if (!secret || !header?.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
