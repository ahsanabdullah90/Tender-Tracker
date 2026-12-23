import { beforeEach, describe, expect, it } from 'vitest';
import { createManualTender, db, getAllTenders, initDatabase } from '../../src/server/db/index.js';
import { SEMANTIC_FALLBACK_MAX_ROWS } from '../../src/server/db/repositories/tenderQueriesRepo.js';

describe('Inbox list speed (D4-1, D4-4)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM corrigendum_logs').run();
    db.prepare('DELETE FROM pipeline_audit_logs').run();
    db.prepare('DELETE FROM tenders').run();
  });

  it('leaves the brief, Summary and gap report out of a summary list but keeps them in the full one', () => {
    const created = createManualTender({ title: 'Solar park supply', organization: 'PEC', reference_no: 'S-1' });
    db.prepare('UPDATE tenders_ps SET bid_brief = ?, structured_summary = ?, gap_report = ? WHERE id = ?').run(
      JSON.stringify({ bidSecurityAmount: '2%' }),
      JSON.stringify({ source: 'notice', bidSecurity: '2%' }),
      JSON.stringify({ overall_readiness: 'ready' }),
      created.id
    );
    const inbox = { status: 'New Opportunity,Watching' };
    const [slim] = getAllTenders({ ...inbox, fields: 'summary' });
    expect(slim.id).toBe(created.id);
    expect(slim.bid_brief).toBeNull();
    expect(slim.structured_summary).toBeNull();
    expect(slim.gap_report).toBeNull();
    const [full] = getAllTenders(inbox);
    expect(full.bid_brief).toMatchObject({ bidSecurityAmount: '2%' });
    expect(full.structured_summary).toMatchObject({ bidSecurity: '2%' });
  });

  it('scores only the most recently updated rows in the semantic fallback', () => {
    const pv = createManualTender({
      title: 'Installation of 100kW Rooftop Photovoltaic Array & Net Metering',
      organization: 'Pakistan Engineering Council',
      reference_no: 'PEC-PV-2026'
    });
    const query = { search: 'solar panels clean energy' };
    expect(getAllTenders(query).map(t => t.id)).toEqual([pv.id]);

    // The solar tender is now older than the newest SEMANTIC_FALLBACK_MAX_ROWS other rows.
    db.prepare("UPDATE tenders SET updated_at = '2020-01-01 00:00:00' WHERE id = ?").run(pv.id);
    db.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${SEMANTIC_FALLBACK_MAX_ROWS})
      INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status, reference_no, description, updated_at)
      SELECT 'fill-' || i, 'fill-' || i, 'Supply of office stationery lot ' || i, 'Some Department', 'sppra', 'PPRA',
             'https://example.pk/' || i, 'New Opportunity', 'REF-' || i, 'Office stationery', '2026-12-01 00:00:00'
      FROM n`);
    expect(getAllTenders(query)).toEqual([]);
    // A plain word match is not affected by the cap.
    expect(getAllTenders({ search: 'Photovoltaic' }).map(t => t.id)).toEqual([pv.id]);
  });

  it('finds tenders with an empty reference or description, by word and by meaning', () => {
    const pv = createManualTender({
      title: 'Installation of 100kW Rooftop Photovoltaic Array & Net Metering',
      organization: 'Pakistan Engineering Council',
      reference_no: 'PEC-PV-2026'
    });
    db.prepare('UPDATE tenders SET reference_no = NULL, description = NULL WHERE id = ?').run(pv.id);
    expect(getAllTenders({ search: 'Photovoltaic' }).map(t => t.id)).toEqual([pv.id]);
    // Meaning-based match: no shared word, so it can only come from the semantic fallback.
    expect(getAllTenders({ search: 'solar panels clean energy' }).map(t => t.id)).toEqual([pv.id]);
  });
});
