import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db, initDatabase } from '../../src/server/db/index.js';
import { recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import { saveDomainTrack } from '../../src/server/db/repositories/tracksRepo.js';
import { decideValueRestore } from '../../src/server/domain/valueRestoreDecision.js';
import { runValueRestore } from '../../src/server/services/valueRestore.js';

// F2-14: listings held for a bid-security "value" go back only by Ahsan's rule (16 Dec 2026).
const NOW = Date.parse('2026-12-16T09:00:00Z'); // explicit-now: fixed clock for the deadline check
const OPEN = '2099-01-15T09:00:00.000Z'; // explicit-now: far-future deadline
const PAST = '2026-12-01T09:00:00.000Z'; // explicit-now: a deadline before the fixed clock
const base = { title: 'Supply of solar panels', closingDate: OPEN, matchedTracks: ['Solar'] };

describe('decideValueRestore', () => {
  it('shows a tender above PKR 25M, or one whose value cannot be read or is not stated', () => {
    expect(decideValueRestore({ ...base, documentValueLabel: 'PKR 80 million' }, NOW)).toEqual({
      action: 'restore',
      valueLabel: 'PKR 80 million'
    });
    expect(decideValueRestore({ ...base, documentValueLabel: null }, NOW)).toEqual({
      action: 'restore',
      valueLabel: null
    });
  });

  it('hides only a known value at or below PKR 25M', () => {
    const d = decideValueRestore({ ...base, documentValueLabel: 'PKR 12 million' }, NOW);
    expect(d).toMatchObject({ action: 'keep', reason: 'at_or_under_25m' });
  });

  it('keeps every other rule: repair work, expired deadline, no keyword group', () => {
    expect(
      decideValueRestore({ ...base, title: 'Repair of school building', documentValueLabel: null }, NOW)
    ).toMatchObject({ action: 'keep', reason: 'repair_maintenance' });
    expect(decideValueRestore({ ...base, closingDate: PAST, documentValueLabel: null }, NOW)).toMatchObject({
      action: 'keep',
      reason: 'expired'
    });
    expect(decideValueRestore({ ...base, matchedTracks: [], documentValueLabel: null }, NOW)).toMatchObject({
      action: 'keep',
      reason: 'no_keyword_match'
    });
  });
});

describe('runValueRestore', () => {
  const clean = () => {
    db.prepare('DELETE FROM tenders').run();
    db.prepare('DELETE FROM filtered_tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    db.prepare('DELETE FROM document_ingest_jobs').run();
  };
  const filtered = (id: string, title: string, value: string, closing: string = OPEN) =>
    recordFilteredTender({
      id,
      title,
      portal_id: 'punjab_eproc',
      organization: 'Energy Department',
      closing_date: closing,
      estimated_value: value,
      attachment_urls: [`https://example.com/${id}.pdf`],
      reason: 'under_value'
    });
  const value = (id: string) =>
    (
      db.prepare('SELECT estimated_value FROM tenders WHERE id = ?').get(id) as
        { estimated_value: string | null } | undefined
    )?.estimated_value;

  beforeEach(() => {
    initDatabase();
    clean();
    saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    filtered('big', 'Supply of solar panels, Phase 1', 'PKR 2,000,000');
    filtered('small', 'Supply of solar lights, Phase 2', 'PKR 1,500,000');
    filtered('blank', 'Supply of solar inverters, Phase 3', 'PKR 900,000');
    filtered('repair', 'Repair of solar plant', 'PKR 1,000,000');
    filtered('over3m', 'Supply of solar pumps', 'PKR 20 million');
  });
  afterEach(clean);

  const reader = async (urls: string[]) =>
    urls[0].includes('/big') ? 'PKR 120 million' : urls[0].includes('/small') ? 'PKR 8 million' : null;

  it('writes nothing in a dry run', async () => {
    const rows = await runValueRestore({ apply: false, nowMs: NOW, readValue: reader });
    expect(rows.map(r => r.id).sort()).toEqual(['big', 'blank', 'repair', 'small']);
    expect(db.prepare('SELECT COUNT(*) AS n FROM filtered_tenders').get()).toEqual({ n: 5 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM tenders').get()).toEqual({ n: 0 });
  });

  it('restores above-25M and unreadable listings with the re-read value, and leaves the rest filtered', async () => {
    await runValueRestore({ apply: true, nowMs: NOW, readValue: reader });
    expect(value('big')).toBe('PKR 120 million');
    expect(value('blank')).toBeNull();
    expect(value('small')).toBeUndefined();
    expect(value('repair')).toBeUndefined();
    const left = (db.prepare('SELECT id FROM filtered_tenders ORDER BY id').all() as { id: string }[]).map(r => r.id);
    expect(left).toEqual(['over3m', 'repair', 'small']);
  });
});
