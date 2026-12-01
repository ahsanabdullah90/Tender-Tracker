import fs from 'fs';
import os from 'os';
import path from 'path';
import { assertSafeTestDataDir } from './test-env.js';

if (!process.env.TENDER_DATA_DIR) {
  const globalTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-suite-temp-'));
  process.env.TENDER_DATA_DIR = globalTemp;
}

assertSafeTestDataDir();

// Deterministic at-rest secret key so suites never spawn DPAPI or write data/secret.key.
if (!process.env.TT_SECRET_KEY) {
  process.env.TT_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
}
