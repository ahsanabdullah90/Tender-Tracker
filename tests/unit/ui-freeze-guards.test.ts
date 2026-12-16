import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOSSIERS_DIR, db, initDatabase } from '../../src/server/db/index.js';
import { AutoPushQueue } from '../../src/server/runtime/autoPushQueue.js';
import { reconcileDossiers } from '../../src/server/services/dossierMaintenance.js';

/** C1: the scan-finished push is queued (F-7) and the 5-minute file check runs hourly (D4-3). */
describe('AutoPushQueue (F-7)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('does not push at once, and merges several scan-finished requests into one push', () => {
    const push = vi.fn();
    const queue = new AutoPushQueue({ isBusy: () => false, push, delayMs: 20_000 });
    queue.request();
    queue.request();
    expect(push).not.toHaveBeenCalled();
    vi.advanceTimersByTime(19_000);
    queue.request(); // a second scan finishing meanwhile
    expect(push).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(push).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(120_000);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('waits while busy, then pushes once it is quiet', () => {
    let busy = true;
    const push = vi.fn();
    const queue = new AutoPushQueue({ isBusy: () => busy, push, delayMs: 1_000, retryMs: 5_000 });
    queue.request();
    vi.advanceTimersByTime(1_000);
    vi.advanceTimersByTime(10_000);
    expect(push).not.toHaveBeenCalled();
    busy = false;
    vi.advanceTimersByTime(5_000);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('pushes anyway after the busy limit so the snapshot does not go stale', () => {
    const push = vi.fn();
    const queue = new AutoPushQueue({
      isBusy: () => true,
      push,
      delayMs: 1_000,
      retryMs: 1_000,
      maxDeferrals: 3
    });
    queue.request();
    vi.advanceTimersByTime(10_000);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('stop() cancels a waiting push', () => {
    const push = vi.fn();
    const queue = new AutoPushQueue({ isBusy: () => false, push, delayMs: 1_000 });
    queue.request();
    queue.stop();
    vi.advanceTimersByTime(60_000);
    expect(push).not.toHaveBeenCalled();
  });
});

describe('reconcileDossiers hourly file check (D4-3)', () => {
  const HOUR = 60 * 60 * 1000;
  const tenderDir = () => path.resolve(DOSSIERS_DIR, 't-c1');
  const docFile = () => path.resolve(tenderDir(), 'a.pdf');
  const setDossiers = (withEntry: boolean) =>
    db
      .prepare('UPDATE tenders SET cached_dossiers = ? WHERE id = ?')
      .run(withEntry ? JSON.stringify([{ localPath: 'a.pdf', sha256: 'x' }]) : '[]', 't-c1');
  const listed = () =>
    (
      JSON.parse(
        (db.prepare('SELECT cached_dossiers FROM tenders WHERE id = ?').get('t-c1') as { cached_dossiers: string })
          .cached_dossiers
      ) as unknown[]
    ).length;

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    fs.rmSync(DOSSIERS_DIR, { recursive: true, force: true });
    fs.mkdirSync(tenderDir(), { recursive: true });
    fs.writeFileSync(docFile(), 'x');
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, ingestion_status, cached_dossiers)
       VALUES ('t-c1', 't-c1', 'sppra', 'SPPRA', 'Tender', 'Org', 'https://example.com/x', 'ready', '[]')`
    ).run();
    setDossiers(true);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(DOSSIERS_DIR, { recursive: true, force: true });
  });

  it('checks files at most hourly on the scheduled cycle, always on a manual run, and again after an hour', () => {
    reconcileDossiers({ fileCheckEveryMs: HOUR }); // first run always checks
    expect(listed()).toBe(1);

    fs.rmSync(docFile());
    vi.setSystemTime(new Date('2026-12-16T10:05:00Z'));
    reconcileDossiers({ fileCheckEveryMs: HOUR }); // 5 minutes later: skipped
    expect(listed()).toBe(1);

    vi.setSystemTime(new Date('2026-12-16T11:01:00Z'));
    reconcileDossiers({ fileCheckEveryMs: HOUR }); // an hour later: checked, the missing file is dropped
    expect(listed()).toBe(0);

    setDossiers(true);
    expect(reconcileDossiers().missingFilesRemovedFromTenders).toBe(1); // a manual run always checks
    expect(listed()).toBe(0);
  });
});
