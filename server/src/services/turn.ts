/**
 * Vermittler für Anrufe (coturn, eigener Container): hilft zwei Handys, sich zu finden (STUN), und reicht notfalls die
 * verschlüsselten Pakete durch (TURN) – entschlüsseln kann er sie nicht. Zugangsdaten gelten je Anruf nur kurz.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { turnSecret } from '../lib/crypto';

/** Netze, zu denen der Vermittler nie verbinden darf (interne Dienste des Servers) */
const DENIED = [
  '0.0.0.0-0.255.255.255',
  '10.0.0.0-10.255.255.255',
  '100.64.0.0-100.127.255.255',
  '127.0.0.0-127.255.255.255',
  '169.254.0.0-169.254.255.255',
  '172.16.0.0-172.31.255.255',
  '192.168.0.0-192.168.255.255',
  '::1',
  'fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  'fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
];

export function turnConf(): string {
  return [
    `listening-port=${config.turn.port}`,
    'min-port=49160',
    'max-port=49220',
    'fingerprint',
    'use-auth-secret',
    `static-auth-secret=${turnSecret()}`,
    `realm=${config.turn.host}`,
    'no-tls',
    'no-multicast-peers',
    'user-quota=12',
    'total-quota=40',
    'max-bps=1000000',
    'log-file=stdout',
    'simple-log',
    'pidfile=/tmp/turnserver.pid',
    ...DENIED.map((r) => `denied-peer-ip=${r}`),
    '',
  ].join('\n');
}

/** Beim Start: Einstellungen für den Vermittler ablegen (nur wenn eingerichtet) */
export function writeTurnConf(): boolean {
  if (!config.turn.host || !config.turn.confDir) return false;
  const file = path.join(config.turn.confDir, 'turnserver.conf');
  const tmp = `${file}.neu`;
  fs.writeFileSync(tmp, turnConf(), { mode: 0o644 });
  fs.renameSync(tmp, file);
  return true;
}

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export function iceServers(ttlSec = 6 * 3600): IceServer[] {
  const { host, port, altPort } = config.turn;
  if (!host) return [];
  const username = `${Math.floor(Date.now() / 1000) + ttlSec}:zweisam`;
  const credential = crypto.createHmac('sha1', turnSecret()).update(username).digest('base64');
  // Zweiter Weg über 443/UDP: der ist in fast jeder Firewall und jedem Netz offen
  const alt = altPort ? [`turn:${host}:${altPort}?transport=udp`] : [];
  return [{ urls: [`stun:${host}:${altPort || port}`] }, { urls: [...alt, `turn:${host}:${port}?transport=udp`, `turn:${host}:${port}?transport=tcp`], username, credential }];
}
