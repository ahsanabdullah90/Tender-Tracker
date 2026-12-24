import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewerDatabaseError, runMigrations, setSchemaVersion } from '../../src/server/db/migrations.js';
import { createNewerDatabaseApp } from '../../src/server/routes/newerDatabaseScreen.js';

describe('Database newer than this app (UP-9)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is refused with a typed error, leaving the database as it was', () => {
    const database = new Database(':memory:');
    setSchemaVersion(database, 7);
    let thrown: unknown;
    try {
      runMigrations(database, []);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(NewerDatabaseError);
    expect(thrown).toMatchObject({ current: 7, latest: 0 });
    expect(database.pragma('user_version', { simple: true })).toBe(7);
    database.close();
  });

  const app = (onShutdown = () => {}) => createNewerDatabaseApp({ current: 45, latest: 40 }, onShutdown);

  it('shows the fix steps on every page and answers the tray', async () => {
    const page = await request(app()).get('/').expect(200);
    expect(page.text).toContain('The database is newer than this app');
    expect(page.text).toContain('version 45');
    expect(page.text).toContain('Quit Tender Tracker');
    expect(page.text).toContain('Ask for the latest version to be pushed first');
    await request(app()).get('/settings').expect(200);
    const probe = await request(app()).get('/api/scan/status').expect(200);
    expect(probe.body).toMatchObject({ blocked: 'newer_database', isScanning: false });
    const other = await request(app()).get('/api/tenders').expect(503);
    expect(other.body.message).toContain('newer than this app');
  });

  it("closes only for the tray's token", async () => {
    const onShutdown = vi.fn();
    vi.stubEnv('TENDER_SHUTDOWN_TOKEN', 'tray-token');
    await request(app(onShutdown)).post('/api/system/shutdown').set('x-shutdown-token', 'wrong').expect(403);
    await request(app(onShutdown)).post('/api/system/shutdown').set('x-shutdown-token', 'tray-token').expect(200);
    await vi.waitFor(() => expect(onShutdown).toHaveBeenCalledTimes(1));
  });
});
