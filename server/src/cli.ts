/**
 * Kommandozeile für den Betrieb (im Container: docker compose exec zweisam node dist/server/cli.js …)
 *
 *   status                         Überblick (Version, Personen, Sicherungen)
 *   setup-code                     Einrichtungscode anzeigen (nur solange nicht eingerichtet)
 *   backup                         Sicherung jetzt anlegen
 *   restore <datei>                Sicherung einspielen (.db, .db.gz oder .zip) – Server vorher stoppen
 *   reset-password <benutzername>  Neues Passwort setzen (wird abgefragt bzw. aus NEW_PASSWORD gelesen)
 *   reset-2fa <benutzername>       Zwei-Faktor-Anmeldung ausschalten (Handy verloren)
 *   reset-pin <benutzername>       PIN entfernen und Sperre aufheben
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { closeDb, db, nowIso, schemaVersion } from './db/db';
import { hashPassword, passwordProblem } from './lib/crypto';
import { setupToken, isSetUp } from './routes/auth';
import { createBackup, listBackups, restoreFrom } from './services/backup';
import { config } from './config';

function ask(q: string, hidden = false): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    out._writeToOutput = (s: string) => {
      if (s.includes(q)) out.output.write(s);
      else out.output.write('*');
    };
  }
  return new Promise((res) => rl.question(q, (a) => (rl.close(), process.stdout.write('\n'), res(a))));
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  switch (cmd) {
    case 'status': {
      const users = db().prepare('SELECT username, name, disabled FROM users ORDER BY created_at').all() as Array<{ username: string; name: string; disabled: number }>;
      console.log(`Version ${config.version}, Datenbank-Schema ${schemaVersion()}, Daten: ${config.dataDir}`);
      console.log(`Eingerichtet: ${isSetUp() ? 'ja' : 'nein'}`);
      for (const u of users) console.log(`  Person: ${u.name} (${u.username})${u.disabled ? ' – gelöscht' : ''}`);
      const b = listBackups();
      console.log(`Sicherungen: ${b.length}${b[0] ? `, neueste: ${b[0].name}` : ''}`);
      break;
    }
    case 'setup-code':
      if (isSetUp()) console.log('Bereits eingerichtet – weitere Person bitte über „Person einladen“ in der App hinzufügen.');
      else console.log(setupToken());
      break;
    case 'backup': {
      const b = await createBackup('manuell');
      console.log(`Sicherung angelegt: ${config.backupDir}/${b.name} (${Math.round(b.size / 1024)} KB)`);
      break;
    }
    case 'restore': {
      if (!arg || !fs.existsSync(arg)) throw new Error('Bitte Pfad zur Sicherungsdatei angeben');
      const r = await restoreFrom(fs.readFileSync(arg), arg);
      console.log(`Wiederhergestellt${r.files ? ` (+${r.files} Dateien)` : ''}. Vorheriger Stand liegt als „…-vorher.db.gz“ in ${config.backupDir}.`);
      break;
    }
    case 'reset-password': {
      if (!arg) throw new Error('Benutzername fehlt');
      const u = db().prepare('SELECT id, username, name FROM users WHERE username = ? AND disabled = 0').get(arg) as
        | { id: string; username: string; name: string }
        | undefined;
      if (!u) throw new Error('Person nicht gefunden');
      const pw = process.env.NEW_PASSWORD || (await ask('Neues Passwort: ', true));
      const problem = passwordProblem(pw, u.username);
      if (problem) throw new Error(problem);
      db().prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(await hashPassword(pw), nowIso(), u.id);
      db().prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'user'").run(u.id);
      console.log(`Passwort für ${u.name} geändert. Alle Anmeldungen dieser Person wurden beendet.`);
      break;
    }
    case 'reset-2fa': {
      if (!arg) throw new Error('Benutzername fehlt');
      const r = db().prepare('UPDATE users SET totp_secret = NULL, totp_step = 0, totp_recovery = NULL WHERE username = ?').run(arg);
      console.log(r.changes ? 'Zwei-Faktor-Anmeldung ausgeschaltet.' : 'Person nicht gefunden');
      break;
    }
    case 'reset-pin': {
      if (!arg) throw new Error('Benutzername fehlt');
      const r = db().prepare('UPDATE users SET pin_hash = NULL, pin_fails = 0, pin_locked_until = NULL WHERE username = ?').run(arg);
      console.log(r.changes ? 'PIN entfernt.' : 'Person nicht gefunden');
      break;
    }
    default:
      console.log('Befehle: status | setup-code | backup | restore <datei> | reset-password <benutzername> | reset-2fa <benutzername> | reset-pin <benutzername>');
  }
}

main()
  .catch((e) => {
    console.error(`Fehler: ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
