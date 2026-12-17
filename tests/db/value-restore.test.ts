import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db, initDatabase } from '../../src/server/db/index.js';
import { recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import { saveDomainTrack } from '../../src/server/db/repositories/tracksRepo.js';
import { decideValueRestore, isDepositWorded } from '../../src/server/domain/valueRestoreDecision.js';
import { runValueRestore } from '../../src/server/services/valueRestore.js';

// F2-14: listings held for a bid-security "value" go back only by Ahsan's rule (16 Dec 2026).
const NOW = Date.parse('2026-12-16T09:00:00Z'); // explicit-now: fixed clock for the deadline check
const OPEN = '2099-01-15T09:00:00.000Z'; // explicit-now: far-future deadline
const PAST = '2026-12-01T09:00:00.000Z'; // explicit-now: a deadline before the fixed clock
const base = {
  title: 'Supply of solar panels',
  closingDate: OPEN,
  matchedTracks: ['Solar'],
  storedValueLabel: 'PKR 46,000 (pay order amount)'
};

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

describe('stored values that are real figures stand', () => {
  it('does not read a bill-of-quantities total as a deposit just because the note mentions bid security', () => {
    expect(
      isDepositWorded('Rs. 2,361,293 (Total P-A per Bill of Quantities; bid security 5% call deposit/pay order)')
    ).toBe(false);
    expect(isDepositWorded('PKR 46,000 (pay order amount)')).toBe(true);
    expect(isDepositWorded('PKR 25 million (security services contract)')).toBe(false);
  });

  it('keeps a bill-of-quantities total or approved cost filtered, and only reopens a deposit-worded value', () => {
    const real = { ...base, storedValueLabel: 'Rs. 1,497,000 (BoQ total)', documentValueLabel: null };
    expect(decideValueRestore(real, NOW)).toMatchObject({ action: 'keep', reason: 'stored_value_stands' });
    expect(decideValueRestore({ ...real, storedValueLabel: 'Rs. 450,000 Approved' }, NOW)).toMatchObject({
      action: 'keep'
    });
    expect(decideValueRestore({ ...real, storedValueLabel: 'PKR 46,000 (pay order amount)' }, NOW)).toMatchObject({
      action: 'restore'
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
    filtered('big', 'Supply of solar panels, Phase 1', 'PKR 2,000,000 (bid security 2%)');
    filtered('small', 'Supply of solar lights, Phase 2', 'PKR 1,500,000 (pay order)');
    filtered('blank', 'Supply of solar inverters, Phase 3', 'PKR 900,000 (earnest money)');
    filtered('repair', 'Repair of solar plant', 'PKR 1,000,000 (bid security)');
    filtered('over3m', 'Supply of solar pumps', 'PKR 20 million');
    filtered('real', 'Supply of solar lights, Phase 9', 'Rs. 1,497,000 (BoQ total)');
  });
  afterEach(clean);

  const reader = async (urls: string[]) =>
    urls[0].includes('/big') ? 'PKR 120 million' : urls[0].includes('/small') ? 'PKR 8 million' : null;

  it('writes nothing in a dry run', async () => {
    const rows = await runValueRestore({ apply: false, nowMs: NOW, readValue: reader });
    expect(rows.map(r => r.id).sort()).toEqual(['big', 'blank', 'repair', 'small']);
    expect(db.prepare('SELECT COUNT(*) AS n FROM filtered_tenders').get()).toEqual({ n: 6 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM tenders').get()).toEqual({ n: 0 });
  });

  it('restores above-25M and unreadable listings with the re-read value, and leaves the rest filtered', async () => {
    await runValueRestore({ apply: true, nowMs: NOW, readValue: reader });
    expect(value('big')).toBe('PKR 120 million');
    expect(value('blank')).toBeNull();
    expect(value('small')).toBeUndefined();
    expect(value('repair')).toBeUndefined();
    const left = (db.prepare('SELECT id FROM filtered_tenders ORDER BY id').all() as { id: string }[]).map(r => r.id);
    expect(left).toEqual(['over3m', 'real', 'repair', 'small']);
  });

  it('restores for good (the sweep leaves it), and can be limited to one listing', async () => {
    await runValueRestore({ apply: true, nowMs: NOW, readValue: reader, onlyId: 'big' });
    const row = db.prepare('SELECT restored_at FROM tenders WHERE id = ?').get('big') as { restored_at: string | null };
    expect(row.restored_at).not.toBeNull();
    expect(value('blank')).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM filtered_tenders').get()).toEqual({ n: 5 });
  });

  it('under_3m scope is a dry run that asks what the documents say, whatever the stored wording', async () => {
    const rows = await runValueRestore({ apply: false, scope: 'under_3m', nowMs: NOW, readValue: reader });
    expect(rows.map(r => r.id).sort()).toEqual(['big', 'blank', 'real', 'repair', 'small']);
    expect(rows.find(r => r.id === 'real')?.decision).toMatchObject({ action: 'restore', valueLabel: null });
    expect(rows.find(r => r.id === 'big')?.documentValue).toBe('PKR 120 million');
    await expect(runValueRestore({ apply: true, scope: 'under_3m', nowMs: NOW, readValue: reader })).rejects.toThrow();
  });

  it('a listing named with onlyId is restored whatever its stored figure, with the value cleared', async () => {
    const rows = await runValueRestore({ apply: true, nowMs: NOW, readValue: reader, onlyId: 'real' });
    expect(rows.map(r => r.id)).toEqual(['real']);
    expect(value('real')).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM filtered_tenders').get()).toEqual({ n: 5 });
  });

  it('onlyId: an id that is not on the value-filtered list is an error, and nothing is written', async () => {
    await expect(runValueRestore({ apply: true, nowMs: NOW, readValue: reader, onlyId: 'nope' })).rejects.toThrow(
      /not on the value-filtered list/
    );
    expect(db.prepare('SELECT COUNT(*) AS n FROM tenders').get()).toEqual({ n: 0 });
  });

  it('onlyId: repair work and a document value of PKR 25M or less still keep the listing hidden', async () => {
    const repair = await runValueRestore({ apply: true, nowMs: NOW, readValue: reader, onlyId: 'repair' });
    expect(repair[0].decision).toMatchObject({ action: 'keep', reason: 'repair_maintenance' });
    const small = await runValueRestore({ apply: true, nowMs: NOW, readValue: reader, onlyId: 'small' });
    expect(small[0].decision).toMatchObject({ action: 'keep', reason: 'at_or_under_25m' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM tenders').get()).toEqual({ n: 0 });
  });

  it('onlyId: an expired listing stays hidden', async () => {
    filtered('old', 'Supply of solar lights, Phase 7', 'PKR 700,000', PAST);
    const rows = await runValueRestore({ apply: true, nowMs: NOW, readValue: reader, onlyId: 'old' });
    expect(rows[0].decision).toMatchObject({ action: 'keep', reason: 'expired' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM tenders').get()).toEqual({ n: 0 });
  });
});
