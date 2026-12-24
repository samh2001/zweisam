import { buildApp } from './app';
import { config } from './config';
import { closeDb, db } from './db/db';
import { setupToken, isSetUp } from './routes/auth';
import { startScheduler, stopScheduler } from './services/scheduler';
import { writeTurnConf } from './services/turn';
import { shutdownOcr } from './services/ocr';
import { flushPartner, flushShopping } from './services/activity';

async function main() {
  db(); // Datenbank öffnen + Migrationen
  try {
    writeTurnConf();
  } catch (e) {
    console.error(`Anruf-Vermittler: Einstellungen nicht geschrieben (${(e as Error).message})`);
  }
  const app = await buildApp();
  await app.listen({ port: config.port, host: config.host });
  if (!isSetUp()) {
    // Einrichtungscode nur im Serverprotokoll – wer den Server bedient, richtet ein
    console.log('');
    console.log('  Zweisam ist noch nicht eingerichtet.');
    console.log(`  Öffne ${config.publicUrl}/einrichtung und gib diesen Einrichtungscode ein:`);
    console.log(`  ${setupToken()}`);
    console.log('');
  }
  startScheduler();

  let closing = false;
  const shutdown = async (sig: string) => {
    if (closing) return;
    closing = true;
    app.log.info(`${sig}: wird beendet`);
    stopScheduler();
    // Gesammelte Einkaufs-Hinweise nicht verlieren (werden nach dem Neustart zugestellt)
    try {
      flushShopping();
      flushPartner();
    } catch {
      /* egal */
    }
    // Notbremse: spätestens nach 8 s beenden
    setTimeout(() => {
      closeDb();
      process.exit(0);
    }, 8000).unref();
    try {
      await app.close();
    } catch {
      /* egal */
    }
    await shutdownOcr();
    closeDb();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  console.error('Start fehlgeschlagen:', e);
  process.exit(1);
});
