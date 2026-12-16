import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { initDatabase } from '../../src/server/db/index.js';
import { seedPortalHealth } from '../../src/server/db/seeders.js';
import { PORTAL_DEFINITIONS, RETIRED_PORTAL_IDS } from '../../src/server/domain/portalList.js';

function freshDb(): Database.Database {
  const memDb = new Database(':memory:');
  memDb.pragma('foreign_keys = ON');
  initDatabase(memDb);
  return memDb;
}

describe('Retired portals and the GIZ address (D7-9, D7-10)', () => {
  it('keeps PID out of the canonical list', () => {
    expect(RETIRED_PORTAL_IDS).toContain('pid');
    expect(PORTAL_DEFINITIONS.some(p => p.id === 'pid')).toBe(false);
  });

  it('drops an existing PID row on start-up and does not seed it again', () => {
    const memDb = freshDb();
    // A database from before this version: PID still stored, not yet recorded as removed.
    memDb.prepare("DELETE FROM deleted_portals WHERE portal_id = 'pid'").run();
    memDb
      .prepare(
        'INSERT INTO portal_health (portal_id, portal_name, category, tier, base_url, tenders_url) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run('pid', 'PID', 'Aggregator', 'http', 'https://pid.gov.pk', 'https://pid.gov.pk');
    seedPortalHealth(memDb);
    expect(memDb.prepare("SELECT 1 FROM portal_health WHERE portal_id = 'pid'").get()).toBeUndefined();
    expect(memDb.prepare("SELECT 1 FROM deleted_portals WHERE portal_id = 'pid'").get()).toBeTruthy();
    seedPortalHealth(memDb);
    expect(memDb.prepare("SELECT 1 FROM portal_health WHERE portal_id = 'pid'").get()).toBeUndefined();
    memDb.close();
  });

  it('moves a stored GIZ row from the global site to the e-tender list, and leaves a custom address alone', () => {
    const memDb = freshDb();
    memDb
      .prepare('UPDATE portal_health SET base_url = ?, tenders_url = ? WHERE portal_id = ?')
      .run('https://www.giz.de', 'https://www.giz.de/en/procurement', 'giz');
    seedPortalHealth(memDb);
    const row = memDb.prepare("SELECT tenders_url FROM portal_health WHERE portal_id = 'giz'").get() as {
      tenders_url: string;
    };
    expect(row.tenders_url).toBe('https://ausschreibungen.giz.de/Satellite/company/welcome.do');

    memDb.prepare("UPDATE portal_health SET tenders_url = 'https://example.org/giz' WHERE portal_id = 'giz'").run();
    seedPortalHealth(memDb);
    const kept = memDb.prepare("SELECT tenders_url FROM portal_health WHERE portal_id = 'giz'").get() as {
      tenders_url: string;
    };
    expect(kept.tenders_url).toBe('https://example.org/giz');
    memDb.close();
  });
});
