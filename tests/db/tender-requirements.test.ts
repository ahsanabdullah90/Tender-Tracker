import { beforeEach, describe, expect, it } from 'vitest';
import {
  addTenderRequirement,
  db,
  getTenderRequirementRun,
  initDatabase,
  listTenderRequirements,
  mergeDuplicateTenders,
  replaceTenderRequirements,
  updateTenderRequirement
} from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

const TENDER = 'tender-req-db-1';
const DUP = 'tender-req-db-2';
const FULL = { complete: true, parts_read: 1, parts_total: 1, pages_read: 3, pages_total: 9 };

function insertTender(id: string, ref: string) {
  db.prepare('DELETE FROM tenders WHERE id = ?').run(id);
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status)
     VALUES (?, ?, ?, 'Req tender', 'Agency', 'kppra', 'KPPRA', ?, 'Planned')`
  ).run(id, id, ref, `https://example.com/${id}`);
}

describe('tender requirements (S1)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tender_requirements').run();
    db.prepare('DELETE FROM tender_requirement_runs').run();
    db.prepare("DELETE FROM profiles WHERE id = 'profile-2'").run();
    insertTender(TENDER, 'REF-RQ-1');
    insertTender(DUP, 'REF-RQ-2');
  });

  it('saves a reading with its fingerprint, size and order', () => {
    const saved = replaceTenderRequirements(
      TENDER,
      [
        { text: 'First', source: 'RFP p.1' },
        { text: 'Second', kind: 'criterion', points: 30, source: 'RFP p.2' }
      ],
      { fingerprint: 'fp', model: 'm', ...FULL }
    );
    expect(saved.map(r => r.text)).toEqual(['First', 'Second']);
    expect(saved[1]).toMatchObject({ kind: 'criterion', points: 30, mandatory: true, from_earlier: false });
    expect(getTenderRequirementRun(TENDER)).toMatchObject({
      fingerprint: 'fp',
      model: 'm',
      complete: true,
      pages_read: 3,
      pages_total: 9
    });
  });

  it('does not record the fingerprint of an incomplete reading, and keeps the older lines', () => {
    replaceTenderRequirements(TENDER, [{ text: 'Old line', source: 'RFP p.1' }], {
      fingerprint: 'fp1',
      model: 'm',
      ...FULL
    });
    const partial = replaceTenderRequirements(TENDER, [{ text: 'New line', source: 'RFP p.2' }], {
      fingerprint: 'fp2',
      model: 'm',
      complete: false,
      parts_read: 1,
      parts_total: 3,
      pages_read: 2,
      pages_total: 9
    });
    expect(getTenderRequirementRun(TENDER)).toMatchObject({ fingerprint: '', complete: false, parts_total: 3 });
    expect(partial.map(r => [r.text, r.from_earlier])).toEqual([
      ['New line', false],
      ['Old line', true]
    ]);
  });

  it('keeps a line you marked when a re-read no longer lists it, and drops unmarked ones', () => {
    const [kept, plain] = replaceTenderRequirements(
      TENDER,
      [
        { text: 'Keep this', source: 'RFP p.1' },
        { text: 'Unmarked line', source: 'RFP p.2' }
      ],
      { fingerprint: 'fp1', model: 'm', ...FULL }
    );
    updateTenderRequirement(kept.id, { status_override: 'partial', note: 'Waiting on certificate' });
    addTenderRequirement(TENDER, { text: 'Typed by hand' });

    const again = replaceTenderRequirements(TENDER, [{ text: 'A reworded line', source: 'RFP p.5' }], {
      fingerprint: 'fp2',
      model: 'm2',
      ...FULL
    });
    expect(again.map(r => r.text)).toEqual(['A reworded line', 'Keep this', 'Typed by hand']);
    expect(again[1]).toMatchObject({ from_earlier: true, status_override: 'partial', note: 'Waiting on certificate' });
    expect(again[2].from_earlier).toBe(false);
    expect(again.some(r => r.id === plain.id)).toBe(false);
  });

  it('keeps the same line id (and so every profile mark) when the line is read again', () => {
    const [first] = replaceTenderRequirements(TENDER, [{ text: 'Valid NTN', source: 'RFP p.1' }], {
      fingerprint: 'fp1',
      model: 'm',
      ...FULL
    });
    updateTenderRequirement(first.id, { note: 'Posted' });
    const [again] = replaceTenderRequirements(TENDER, [{ text: 'valid ntn.', source: 'RFP p.8' }], {
      fingerprint: 'fp2',
      model: 'm',
      ...FULL
    });
    expect(again).toMatchObject({ id: first.id, note: 'Posted', source: 'RFP p.8' });
  });

  it('stores status and note per profile while the lines stay shared', () => {
    db.prepare("INSERT INTO profiles (id, name) VALUES ('profile-2', 'Profile 2')").run();
    const line = runWithProfile(DEFAULT_PROFILE_ID, () => addTenderRequirement(TENDER, { text: 'Site visit' }))!;
    runWithProfile(DEFAULT_PROFILE_ID, () =>
      updateTenderRequirement(line.id, { status_override: 'covered', note: 'Done by P1' })
    );
    updateTenderRequirement(line.id, { status_override: 'missing', note: 'P2 not yet' }, 'profile-2');
    expect(runWithProfile(DEFAULT_PROFILE_ID, () => listTenderRequirements(TENDER))[0]).toMatchObject({
      status_override: 'covered',
      note: 'Done by P1'
    });
    expect(listTenderRequirements(TENDER, 'profile-2')[0]).toMatchObject({
      status_override: 'missing',
      note: 'P2 not yet'
    });
    expect(listTenderRequirements(TENDER, 'profile-2')).toHaveLength(1);
  });

  it('merges a duplicate tender: marks follow matching lines, marked and typed lines move over', () => {
    const [winnerLine] = replaceTenderRequirements(TENDER, [{ text: 'Valid NTN', source: 'RFP p.1' }], {
      fingerprint: 'a',
      model: 'm',
      ...FULL
    });
    const [dupLine, dupOther] = replaceTenderRequirements(
      DUP,
      [
        { text: 'valid ntn', source: 'RFP p.4' },
        { text: 'Only in the duplicate', source: 'RFP p.5' }
      ],
      { fingerprint: 'b', model: 'm', ...FULL }
    );
    updateTenderRequirement(dupLine.id, { status_override: 'partial', note: 'From duplicate' });
    updateTenderRequirement(dupOther.id, { note: 'Marked' });
    addTenderRequirement(DUP, { text: 'Typed on the duplicate' });

    expect(mergeDuplicateTenders(TENDER, DUP)).toBe(true);
    const merged = listTenderRequirements(TENDER);
    expect(merged.map(r => r.text)).toEqual(['Valid NTN', 'Only in the duplicate', 'Typed on the duplicate']);
    expect(merged[0]).toMatchObject({ id: winnerLine.id, status_override: 'partial', note: 'From duplicate' });
    expect(getTenderRequirementRun(TENDER)?.fingerprint).toBe('a');
  });

  it('ignores blank hand-added lines and removes everything with the tender', () => {
    expect(addTenderRequirement(TENDER, { text: '   ' })).toBeNull();
    addTenderRequirement(TENDER, { text: 'A line' });
    expect(listTenderRequirements(TENDER)).toHaveLength(1);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    expect(listTenderRequirements(TENDER)).toHaveLength(0);
  });
});
