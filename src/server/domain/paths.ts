import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function findProjectRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir, '..', '..', '..');
}

export const PROJECT_ROOT = findProjectRoot(__dirname);

// Ensure required data directories exist relative to project root
export const DATA_DIR = process.env.TENDER_DATA_DIR
  ? path.resolve(process.env.TENDER_DATA_DIR)
  : path.resolve(PROJECT_ROOT, 'data');
export const BACKUPS_DIR = path.resolve(DATA_DIR, 'backups');
export const DOSSIERS_DIR = path.resolve(DATA_DIR, 'dossiers');
export const FIRM_VAULT_DIR = path.resolve(DATA_DIR, 'firm-vault');
export const PROPOSALS_DIR = path.resolve(DATA_DIR, 'proposals');
export const SESSIONS_DIR = path.resolve(DATA_DIR, 'sessions');
export const MODELS_DIR = path.resolve(DATA_DIR, 'models');
export const LOGS_DIR = path.resolve(DATA_DIR, 'logs');
export const TESSDATA_DIR = path.resolve(DATA_DIR, 'tessdata');

export const ALL_DATA_DIRECTORIES = [
  DATA_DIR,
  BACKUPS_DIR,
  DOSSIERS_DIR,
  FIRM_VAULT_DIR,
  PROPOSALS_DIR,
  SESSIONS_DIR,
  MODELS_DIR,
  LOGS_DIR,
  TESSDATA_DIR
] as const;

export function ensureDataDirectories(): void {
  for (const dir of ALL_DATA_DIRECTORIES) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export const DB_PATH = path.resolve(DATA_DIR, 'tender_tracker.db');

/**
 * Where an alert's portal screenshot is kept: inside the tender's own documents folder, so every
 * purge of the tender's files (delete, slimming, orphan clean-up) removes it too. Null for an id
 * that is not a plain file name.
 */
export function alertScreenshotPath(tenderId: string, alertId: string): string | null {
  const safe = /^[A-Za-z0-9_.-]+$/;
  if (!safe.test(tenderId) || !safe.test(alertId) || tenderId.startsWith('.') || alertId.startsWith('.')) return null;
  return path.join(DOSSIERS_DIR, tenderId, 'alert-screenshots', `${alertId}.png`);
}
