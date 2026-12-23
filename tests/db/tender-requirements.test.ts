import { beforeEach, describe, expect, it } from 'vitest';
import {
  addTenderRequirement,
  db,
  getTenderRequirementRun,
  initDatabase,
  listTenderRequirements,
  replaceTenderRequirements,
  updateTenderRequirement
} from '../../src/server/db/index.js';

const TENDER = 'tender-req-db-1';

describe('tender requirements (S1)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tender_requirements').run();
    db.prepare('DELETE FROM tender_requirement_runs').run();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url, pipeline_status)
       VALUES (?, ?, 'REF-RQ-1', 'Req tender', 'Agency', 'kppra', 'KPPRA', 'https://example.com/rq', 'Planned')`
    ).run(TENDER, TENDER);
  });

  it('saves a reading with its fingerprint and keeps the order', () => {
    const saved = replaceTenderRequirements(
      TENDER,
      [
        { text: 'First', source: 'RFP p.1' },
        { text: 'Second', kind: 'criterion', points: 30, source: 'RFP p.2' }
      ],
      { fingerprint: 'fp', model: 'm' }
    );
    expect(saved.map(r => r.text)).toEqual(['First', 'Second']);
    expect(saved[1]).toMatchObject({ kind: 'criterion', points: 30, mandatory: true });
    expect(getTenderRequirementRun(TENDER)).toMatchObject({ fingerprint: 'fp', model: 'm' });
  });

  it('keeps the operator status and note on a re-read, plus hand-added lines, and drops the rest', () => {
    const [a, b] = replaceTenderRequirements(
      TENDER,
      [
        { text: 'Keep this', source: 'RFP p.1' },
        { text: 'Gone later', source: 'RFP p.2' }
      ],
      { fingerprint: 'fp1', model: 'm' }
    );
    updateTenderRequirement(a.id, { status_override: 'partial', note: 'Waiting on certificate' });
    updateTenderRequirement(b.id, { note: '' });
    addTenderRequirement(TENDER, { text: 'Typed by hand' });

    const again = replaceTenderRequirements(TENDER, [{ text: 'keep this.', source: 'RFP p.5' }], {
      fingerprint: 'fp2',
      model: 'm2'
    });
    expect(again.map(r => r.text)).toEqual(['keep this.', 'Typed by hand']);
    expect(again[0]).toMatchObject({ status_override: 'partial', note: 'Waiting on certificate', source: 'RFP p.5' });
    expect(getTenderRequirementRun(TENDER)?.fingerprint).toBe('fp2');
  });

  it('ignores blank hand-added lines and removes everything with the tender', () => {
    expect(addTenderRequirement(TENDER, { text: '   ' })).toBeNull();
    addTenderRequirement(TENDER, { text: 'A line' });
    expect(listTenderRequirements(TENDER)).toHaveLength(1);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(TENDER);
    expect(listTenderRequirements(TENDER)).toHaveLength(0);
  });
});
