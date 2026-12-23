import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  db,
  initDatabase,
  getAllTenders,
  getAgencyHistorySummary,
  getStorageStats,
  pruneDossiersForPassed,
  tenderExists,
  updateTenderFields
} from '../../src/server/db/index.js';
import { syncAgencyNames } from '../../src/server/db/repositories/agencyHistoryRepo.js';
import { findDedupCandidates, findTendersByReferenceNorm } from '../../src/server/db/repositories/tenderDedupRepo.js';
import { DOSSIERS_DIR } from '../../src/server/domain/paths.js';

const PREFIX = 't-speed-';

function insertTender(
  id: string,
  fields: { title?: string; org?: string; closing?: string | null; ref?: string | null; status?: string } = {}
) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       reference_no, pipeline_status, ingestion_status, bid_brief, gap_report)
     VALUES (?, ?, 'epads', 'PPRA', ?, ?, 'https://example.com/t', ?, ?, ?, 'ready', '{"tenderFee":"PKR 1,000"}', '{"gaps":[]}')`
  ).run(
    id,
    id,
    fields.title ?? 'Supply of solar inverters',
    fields.org ?? 'Water and Power Development Authority',
    fields.closing === undefined ? '2099-01-15T09:00:00.000Z' : fields.closing,
    fields.ref ?? null,
    fields.status ?? 'New Opportunity'
  );
}

describe('Search and list speed (audit batch 2)', () => {
  const cleanup = () => {
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare('DELETE FROM agency_names').run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('searches in SQL and honours limit and the summary projection (DA-1, DA-4, CL-7)', () => {
    for (let i = 0; i < 4; i++) insertTender(`${PREFIX}inv-${i}`, { title: `Solar inverter lot ${i}` });
    insertTender(`${PREFIX}other`, { title: 'Road resurfacing works' });

    expect(getAllTenders({ search: 'inverter' }).filter(t => t.id.startsWith(PREFIX))).toHaveLength(4);
    const limited = getAllTenders({ search: 'inverter', limit: 2, fields: 'summary' });
    expect(limited).toHaveLength(2);
    expect(limited[0].bid_brief).toBeNull();
    expect(limited[0].gap_report).toBeNull();
    // A substring inside a word still matches through LIKE, and LIKE wildcards are literal.
    expect(getAllTenders({ search: 'surfac' }).map(t => t.id)).toContain(`${PREFIX}other`);
    expect(getAllTenders({ search: '%' }).some(t => t.id.startsWith(PREFIX))).toBe(false);
    // The full projection keeps the heavy JSON.
    expect(getAllTenders({ search: 'resurfacing' })[0].bid_brief).toEqual({ tenderFee: 'PKR 1,000' });
  });

  it('checks existence cheaply and edits fields in one transaction (DA-5)', () => {
    insertTender(`${PREFIX}edit`, { ref: 'OLD-1' });
    expect(tenderExists(`${PREFIX}edit`)).toBe(true);
    expect(tenderExists(`${PREFIX}missing`)).toBe(false);
    const updated = updateTenderFields(`${PREFIX}edit`, { reference_no: 'NEW/2026-7' });
    expect(updated?.reference_no).toBe('NEW/2026-7');
    const row = db.prepare('SELECT reference_norm FROM tenders WHERE id = ?').get(`${PREFIX}edit`) as {
      reference_norm: string;
    };
    expect(row.reference_norm).toBeTruthy();
  });

  it('groups agency history through the agency_names lookup and picks up new names (DA-9)', () => {
    insertTender(`${PREFIX}a`, { org: 'The Higher Education Commission (HEC)' });
    insertTender(`${PREFIX}b`, { org: 'Higher Education Commission' });
    expect(getAgencyHistorySummary('Higher Education Commission', `${PREFIX}b`).totalTenders).toBe(1);
    expect(syncAgencyNames()).toBe(0);

    insertTender(`${PREFIX}c`, { org: 'higher education commission' });
    expect(getAgencyHistorySummary('Higher Education Commission', `${PREFIX}b`).totalTenders).toBe(2);
  });

  it('finds dedup candidates through the indexes (DA-6)', () => {
    insertTender(`${PREFIX}near`, { closing: '2099-01-16T09:00:00.000Z' });
    insertTender(`${PREFIX}far`, { closing: '2099-01-19T09:00:00.000Z' });
    const ids = findDedupCandidates('2099-01-15T12:00:00.000Z', 'kppra').map(c => c.id);
    expect(ids).toContain(`${PREFIX}near`);
    expect(ids).not.toContain(`${PREFIX}far`);

    insertTender(`${PREFIX}legacy`, { ref: 'NHA/2026-01' });
    db.prepare('UPDATE tenders SET reference_norm = NULL WHERE id = ?').run(`${PREFIX}legacy`);
    expect(findTendersByReferenceNorm('nha202601').map(c => c.id)).toContain(`${PREFIX}legacy`);
  });

  it('reports storage sizes from one async walk, refreshed after a prune (DA-8)', async () => {
    const dir = path.join(DOSSIERS_DIR, `${PREFIX}passed`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rfp.pdf'), 'x'.repeat(64));
    insertTender(`${PREFIX}passed`, { status: 'Passed' });
    pruneDossiersForPassed(); // clears any cached sizes from earlier suites
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rfp.pdf'), 'x'.repeat(64));
    db.prepare(`UPDATE tenders_ps SET pipeline_status = 'Passed' WHERE id = ?`).run(`${PREFIX}passed`);

    const stats = await getStorageStats();
    expect(stats.passed_bytes).toBeGreaterThanOrEqual(64);
    expect(stats.total_bytes).toBeGreaterThanOrEqual(stats.passed_bytes);
    expect(pruneDossiersForPassed().freed_bytes).toBeGreaterThanOrEqual(64);
    expect((await getStorageStats()).passed_bytes).toBe(0);
  });
});
