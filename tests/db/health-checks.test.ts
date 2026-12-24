import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  backupNow,
  db,
  getAppSetting,
  getOldestWaitingDocumentJobAt,
  initDatabase,
  restoreBackupBundle,
  runQuickCheck,
  setAppSetting
} from '../../src/server/db/index.js';
import { claimHealthNotice, getHealthNotice, runDailyQuickCheck } from '../../src/server/services/healthReport.js';
import type { HealthReport } from '../../src/shared/healthReport.js';

const HOUR = 3_600_000;
const NOON_PKT = Date.parse('2026-12-24T07:00:00.000Z');

function reportWith(tone: 'ok' | 'danger'): () => HealthReport {
  return () => ({
    generatedAt: '',
    overall: tone,
    sections: [{ id: 'disk', title: 'Free disk space', tone, line: '1.0 GB free of 400 GB.' }],
    portals: [],
    aiConnections: []
  });
}

beforeAll(() => initDatabase());

describe('UP-2: database quick_check', () => {
  it('passes the live database and reports a damaged file instead of throwing', () => {
    expect(runQuickCheck()).toEqual({ ok: true, detail: null });

    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tt-quick-check-')), 'damaged.db');
    const made = new Database(file);
    made.exec('CREATE TABLE t (v TEXT)');
    const insert = made.prepare('INSERT INTO t VALUES (?)');
    for (let i = 0; i < 400; i++) insert.run('x'.repeat(200));
    made.close();
    const bytes = fs.readFileSync(file);
    bytes.fill(0xff, 8192, 20480);
    fs.writeFileSync(file, bytes);
    const damaged = new Database(file);
    try {
      const result = runQuickCheck(damaged);
      expect(result.ok).toBe(false);
      expect(result.detail).toBeTruthy();
    } finally {
      damaged.close();
    }
  });

  it('runs once per Pakistan day and saves the result', () => {
    setAppSetting('health_quick_check', null);
    let runs = 0;
    const check = () => {
      runs++;
      return { ok: true, detail: null };
    };
    expect(runDailyQuickCheck({ nowMs: NOON_PKT, check })).toMatchObject({ ok: true });
    expect(runDailyQuickCheck({ nowMs: NOON_PKT + 11 * HOUR, check })).toBeNull();
    // Midnight in Pakistan is 19:00 UTC.
    expect(runDailyQuickCheck({ nowMs: NOON_PKT + 12 * HOUR, check })).toMatchObject({ ok: true });
    expect(runs).toBe(2);
    expect(JSON.parse(getAppSetting('health_quick_check')!)).toMatchObject({ ok: true, detail: null });
  });
});

describe('H-1: a failed check is confirmed and re-checked', () => {
  const bad = { ok: false, detail: 'bad page' };
  const good = { ok: true, detail: null };

  it('saves red only when the second run fails too, and checks again before the next day', () => {
    setAppSetting('health_quick_check', null);
    const once = vi.fn().mockReturnValueOnce(bad).mockReturnValue(good);
    expect(runDailyQuickCheck({ nowMs: NOON_PKT, check: once })).toMatchObject(good);
    expect(once).toHaveBeenCalledTimes(2);

    setAppSetting('health_quick_check', null);
    expect(runDailyQuickCheck({ nowMs: NOON_PKT, check: () => bad })).toMatchObject(bad);
    expect(runDailyQuickCheck({ nowMs: NOON_PKT + HOUR / 2, check: () => good })).toMatchObject(good);
    expect(runDailyQuickCheck({ nowMs: NOON_PKT + HOUR, check: () => bad })).toBeNull();
  });
});

describe('H-2: a restored database counts as unchecked', () => {
  it('clears the saved result, because it describes the replaced file', async () => {
    runDailyQuickCheck({ nowMs: NOON_PKT, check: () => ({ ok: true, detail: null }) });
    setAppSetting('health_quick_check', JSON.stringify({ at: new Date(NOON_PKT).toISOString(), ok: true }));
    const backup = await backupNow();
    await restoreBackupBundle(backup!.name, { postRestore: () => initDatabase() });
    expect(getAppSetting('health_quick_check')).toBeNull();
  });
});

describe('UP-2: the tray notice, at most once a day', () => {
  beforeEach(() => setAppSetting('health_notice_day', null));

  it('waits for the start-up jobs, then offers a red notice until the day is claimed', () => {
    const report = reportWith('danger');
    expect(getHealthNotice({ nowMs: NOON_PKT, uptimeSeconds: 60, report })).toBeNull();
    const notice = { day: '2026-12-24', line: 'Free disk space: 1.0 GB free of 400 GB.' };
    expect(getHealthNotice({ nowMs: NOON_PKT, uptimeSeconds: 900, report })).toEqual(notice);
    expect(claimHealthNotice(NOON_PKT)).toBe(true);
    expect(claimHealthNotice(NOON_PKT + HOUR)).toBe(false);
    expect(getHealthNotice({ nowMs: NOON_PKT + HOUR, uptimeSeconds: 900, report })).toBeNull();
    const nextDay = getHealthNotice({ nowMs: NOON_PKT + 24 * HOUR, uptimeSeconds: 900, report });
    expect(nextDay?.day).toBe('2026-12-25'); // explicit-now
  });

  it('offers nothing when no part is red', () => {
    const later = NOON_PKT + 72 * HOUR;
    expect(getHealthNotice({ nowMs: later, uptimeSeconds: 900, report: reportWith('ok') })).toBeNull();
  });
});

describe('UP-2: oldest waiting document job', () => {
  it('counts only due jobs that nothing is holding back', () => {
    const addTender = db.prepare(
      `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, ingestion_status) VALUES (?, ?, 'T', 'O', 'p', 'P', 'u', ?)`
    );
    addTender.run('hl-ready', 'hl-ready', 'ready');
    addTender.run('hl-scope', 'hl-scope', 'awaiting_scope');
    const addJob = db.prepare(
      `INSERT INTO document_ingest_jobs (id, tender_id, url, status, defer_reason, next_retry_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    addJob.run('hl-1', 'hl-scope', 'u1', 'pending', null, '2026-01-01 00:00:00');
    addJob.run('hl-2', 'hl-ready', 'u2', 'pending', 'vision', '2026-01-02 00:00:00');
    addJob.run('hl-3', 'hl-ready', 'u3', 'done', null, '2026-01-03 00:00:00');
    addJob.run('hl-4', 'hl-ready', 'u4', 'pending', null, '2999-01-01 00:00:00');
    expect(getOldestWaitingDocumentJobAt()).toBeNull();
    addJob.run('hl-5', 'hl-ready', 'u5', 'pending', null, '2026-02-01T00:00:00.000Z');
    db.prepare(`UPDATE document_ingest_jobs SET created_at = '2026-01-15 00:00:00' WHERE id = 'hl-5'`).run();
    // The time it was queued, not its next retry.
    expect(getOldestWaitingDocumentJobAt()).toBe('2026-01-15 00:00:00');
  });
});
