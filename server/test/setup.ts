/** Jede Testdatei bekommt ein eigenes, leeres Datenverzeichnis. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zweisam-test-'));
process.env.DATA_DIR = dir;
process.env.NODE_ENV = 'test';
process.env.DISABLE_SCHEDULER = 'true';
process.env.SETUP_TOKEN = 'TEST-SETUP-CODE';
process.env.PUBLIC_URL = 'http://zweisam.example';
process.env.APP_SECRET = 'test-geheimnis-nur-fuer-tests-0123456789abcdef';
process.env.LOG_LEVEL = 'silent';
process.env.ZWEISAM_OFFLINE ??= 'true';
