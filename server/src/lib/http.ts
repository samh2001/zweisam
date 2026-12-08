import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { WallSettings } from '@shared/settings';

export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, code = 'bad_request', details?: unknown) => new AppError(400, code, msg, details);
export const unauthorized = (msg = 'Bitte anmelden') => new AppError(401, 'unauthorized', msg);
export const forbidden = (msg = 'Keine Berechtigung', code = 'forbidden') => new AppError(403, code, msg);
export const notFound = (msg = 'Nicht gefunden') => new AppError(404, 'not_found', msg);
export const conflict = (msg = 'Wurde inzwischen geändert', current?: unknown) =>
  new AppError(409, 'conflict', msg, { current });
export const tooMany = (msg = 'Zu viele Versuche – bitte kurz warten') => new AppError(429, 'rate_limited', msg);
export const unavailable = (msg: string, code = 'unavailable') => new AppError(503, code, msg);

export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const first = r.error.issues[0];
    const where = first?.path?.length ? ` (${first.path.join('.')})` : '';
    throw badRequest(`Ungültige Eingabe${where}: ${first?.message ?? ''}`.trim(), 'validation', r.error.issues);
  }
  return r.data;
}

// ---------------------------------------------------------------- Zod-Bausteine

export const zId = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/, 'ungültige ID');
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Datum JJJJ-MM-TT');
export const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Uhrzeit HH:MM');
export const zColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Farbe #RRGGBB');
export const zText = (max = 200) => z.string().trim().max(max);
export const zName = (max = 120) => z.string().trim().min(1, 'darf nicht leer sein').max(max);
export const zIcon = z.string().regex(/^[a-z0-9-]{1,40}$/);
export const zCents = z.number().int().min(-100_000_000).max(100_000_000);
export const idParam = z.object({ id: zId });
export const zRule = z.object({
  freq: z.enum(['day', 'week', 'month', 'year']),
  interval: z.number().int().min(1).max(365),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
  monthMode: z.enum(['day', 'nth']).optional(),
  nth: z.number().int().min(-1).max(5).optional(),
  nthWeekday: z.number().int().min(1).max(7).optional(),
  start: zDate,
  until: zDate.nullable().optional(),
  count: z.number().int().min(1).max(1000).nullable().optional(),
});

// ---------------------------------------------------------------- Anmeldekontext

export interface AuthContext {
  sessionId: string;
  kind: 'user' | 'wall';
  /** Inhaber einer persönlichen Sitzung */
  userId: string | null;
  deviceId: string | null;
  /** handelnde Person (persönlich: = userId; Wand: per Profilauswahl, sonst null = „Haushalt“) */
  acting: string | null;
  wall: WallSettings | null;
  /** am Wandtablet per PIN bestätigte Personen */
  elevated: Set<string>;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
    idemKey?: string;
  }
}

export function auth(req: FastifyRequest): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

/** Person, der eine Aktion zugeordnet wird (kann am Wandtablet null sein). */
export function actor(req: FastifyRequest): string | null {
  return auth(req).acting;
}

/** Nur persönliche Sitzung (z. B. Passwort, Google verbinden, Push abonnieren). */
export function requireUser(req: FastifyRequest): string {
  const a = auth(req);
  if (a.kind !== 'user' || !a.userId) throw forbidden('Nur in der persönlichen App möglich', 'personal_only');
  return a.userId;
}

export type SensitiveScope = 'finance' | 'settings' | 'private' | 'delete';

/**
 * Sensible Aktion: persönlich immer erlaubt; am Wandtablet je nach Geräteeinstellung
 * nur mit ausgewählter Person, die ihre PIN bestätigt hat.
 */
export function requireSensitive(req: FastifyRequest, scope: SensitiveScope): string | null {
  const a = auth(req);
  if (a.kind === 'user') return a.userId;
  if (!a.wall?.pinFor[scope]) return a.acting;
  if (!a.acting) throw forbidden('Bitte zuerst eine Person auswählen', 'person_required');
  if (!a.elevated.has(a.acting)) throw forbidden('PIN-Bestätigung erforderlich', 'pin_required');
  return a.acting;
}

/** Am Wandtablet eine Person verlangen (z. B. Stern vergeben). */
export function requireActing(req: FastifyRequest, msg = 'Bitte auswählen, wer das ist'): string {
  const a = auth(req);
  if (!a.acting) throw forbidden(msg, 'person_required');
  return a.acting;
}

/** Darf der Betrachter private Inhalte dieser Person sehen? */
export function canSeePrivate(req: FastifyRequest, ownerId: string | null): boolean {
  const a = auth(req);
  if (!ownerId) return true;
  if (a.kind === 'user') return a.userId === ownerId;
  if (a.elevated.has(ownerId)) return true;
  return a.wall?.privateVisibility === 'show';
}

/** Finanzbeträge sichtbar? (Wandtablet: Einstellung oder PIN-Bestätigung) */
export function financeVisible(req: FastifyRequest): boolean {
  const a = auth(req);
  if (a.kind === 'user') return true;
  if (a.wall?.financeAmounts) return true;
  return !!(a.acting && a.elevated.has(a.acting));
}

export const optStr = (v: string | null | undefined) => {
  const s = (v ?? '').trim();
  return s ? s : null;
};
