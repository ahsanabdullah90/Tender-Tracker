import { describe, expect, it } from 'vitest';
import {
  backupTime,
  classifyRotation,
  isPlainBackupFileName,
  safetyFileName,
  selectOffsiteToDelete,
  selectSafetyToDelete
} from '../../src/server/domain/backupPolicy.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 13, 12, 0, 0); // Sunday 13 Dec 2026

/** One daily backup named for `daysAgo` before NOW. */
function daily(daysAgo: number): { name: string; time: number } {
  const t = NOW - daysAgo * DAY;
  const d = new Date(t);
  const stamp = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  const name = `tender_tracker_${stamp}_bundle.zip`;
  return { name, time: backupTime({ name, mtimeMs: t }) };
}

describe('backup rotation (daily 7 / weekly 4 / monthly 6)', () => {
  const labelsFor = (items: { name: string; time: number }[]) => classifyRotation(items, NOW);

  it('keeps every backup of the last 7 days', () => {
    const items = [0, 1, 2, 3, 4, 5, 6].map(daily);
    expect([...labelsFor(items).values()].every(l => l === 'daily')).toBe(true);
  });

  it('keeps the newest backup of each of the last 4 ISO weeks and expires the rest of those weeks', () => {
    // Daily backups for 60 days.
    const items = Array.from({ length: 60 }, (_, i) => daily(i));
    const labels = labelsFor(items);
    const weekly = items.filter(i => labels.get(i.name) === 'weekly');
    // Weeks (Mon-Sun): 14-20 Dec... NOW is Sun 13 Dec (W50). W49 (30 Nov-6 Dec), W48, W47 are older weeks.
    // Newest backup of W49 is Sun 6 Dec: 7 days ago is outside the 7-day window.
    expect(weekly.map(w => w.name)).toEqual([
      'tender_tracker_20261206_bundle.zip',
      'tender_tracker_20261129_bundle.zip',
      'tender_tracker_20261122_bundle.zip'
    ]);
    // 8 Dec (inside W50? no: W50 is 7-13 Dec) is older than 7 days only from 6 Dec back.
    expect(labels.get('tender_tracker_20261205_bundle.zip')).toBe('expired');
  });

  it('keeps the newest backup of each of the last 6 months', () => {
    const items = Array.from({ length: 220 }, (_, i) => daily(i));
    const labels = labelsFor(items);
    const monthly = items.filter(i => labels.get(i.name) === 'monthly').map(i => i.name);
    // 30 Nov, 31 Oct, 30 Sep, 31 Aug, 31 Jul are the newest of their months; December is covered by daily/weekly.
    expect(monthly).toEqual([
      'tender_tracker_20261130_bundle.zip',
      'tender_tracker_20261031_bundle.zip',
      'tender_tracker_20260930_bundle.zip',
      'tender_tracker_20260831_bundle.zip',
      'tender_tracker_20260731_bundle.zip'
    ]);
    // June is the 7th month back: nothing older than 6 months survives.
    expect(labels.get('tender_tracker_20260630_bundle.zip')).toBe('expired');
  });

  it('treats a loose legacy .db and a bundle of the same day alike, newest first', () => {
    const items = [
      { name: 'tender_tracker_20261001.db', time: backupTime({ name: 'tender_tracker_20261001.db', mtimeMs: 0 }) },
      {
        name: 'tender_tracker_20261001_bundle.zip',
        time: backupTime({ name: 'tender_tracker_20261001_bundle.zip', mtimeMs: Date.UTC(2026, 9, 1, 18) })
      }
    ];
    const labels = labelsFor(items);
    expect(labels.get('tender_tracker_20261001_bundle.zip')).toBe('monthly');
    expect(labels.get('tender_tracker_20261001.db')).toBe('expired');
  });

  it('reads times from manual stamps and falls back to the file time', () => {
    expect(backupTime({ name: 'tender_tracker_20261213_101530_manual_bundle.zip', mtimeMs: 0 })).toBe(
      Date.UTC(2026, 11, 13, 10, 15, 30)
    );
    expect(backupTime({ name: 'tender_tracker_upload_5_bundle.zip', mtimeMs: 123 })).toBe(123);
  });
});

describe('safety retention (90 days, at most 10)', () => {
  it('drops copies older than 90 days', () => {
    const items = [
      { name: 'a.zip', time: NOW - 91 * DAY },
      { name: 'b.zip', time: NOW - 89 * DAY }
    ];
    expect(selectSafetyToDelete(items, NOW)).toEqual(['a.zip']);
  });

  it('drops the oldest beyond the newest 10', () => {
    const items = Array.from({ length: 13 }, (_, i) => ({ name: `s${i}.zip`, time: NOW - i * DAY }));
    expect(selectSafetyToDelete(items, NOW).sort()).toEqual(['s10.zip', 's11.zip', 's12.zip']);
  });
});

describe('off-PC copies and names', () => {
  it('keeps the newest 4 off-PC copies', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ name: `c${i}.zip`, time: NOW - i * DAY }));
    expect(selectOffsiteToDelete(items).sort()).toEqual(['c4.zip', 'c5.zip']);
  });

  it('accepts only plain file names', () => {
    for (const bad of [
      '../x.zip',
      'a/b.zip',
      'a\\b.zip',
      'C:x.zip',
      '.hidden.zip',
      'x.txt',
      '',
      'x\0.zip',
      'a..b.zip'
    ]) {
      expect(isPlainBackupFileName(bad)).toBe(false);
    }
    expect(isPlainBackupFileName('before-fix-20261213_101530.zip')).toBe(true);
  });

  it('builds safety file names from a short label', () => {
    expect(safetyFileName('Before Fix: Solar!', new Date(Date.UTC(2026, 11, 13, 10, 15, 30)))).toBe(
      'before-fix-solar-20261213_101530.zip'
    );
    expect(safetyFileName('???', new Date(Date.UTC(2026, 11, 13)))).toMatch(/^safety-/);
  });
});
