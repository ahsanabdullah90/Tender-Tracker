import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { db, initDatabase } from '../../src/server/db/index.js';
import { getExcludedTenderIds } from '../../src/server/db/repositories/exclusionSweepRepo.js';
import { getFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import { runRetentionCycle } from '../../src/server/services/retention.js';
import { LOGS_DIR } from '../../src/server/domain/paths.js';
import { REMOVAL_LOG_FILE } from '../../src/server/domain/tenderRemoval.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { computeTenderId } from '../../src/server/scrapers/ingest/ingestShared.js';
import { processAndSaveTender } from '../../src/server/scrapers/ingestPipeline.js';

const PREFIX = 't-excl-';
const FUTURE = '2099-01-15T09:00:00.000Z';

function insertTender(
  id: string,
  title: string,
  value: string | null,
  extra: { pipeline?: string; viewed?: 0 | 1; bookmarked?: 0 | 1 } = {}
) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       estimated_value, pipeline_status, ingestion_status, viewed, is_bookmarked, attachment_urls, domain_tracks, matched_keywords)
     VALUES (?, ?, 'sppra', 'SPPRA', ?, 'Works Department', 'https://example.com/t', ?, ?, ?, 'ready', ?, ?, '[]', '["Solar"]', '[]')`
  ).run(id, id, title, FUTURE, value, extra.pipeline ?? 'New Opportunity', extra.viewed ?? 0, extra.bookmarked ?? 0);
}

describe('exclusion sweep (MATCH-12)', () => {
  const cleanup = () => {
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM deleted_tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM filtered_tenders WHERE id LIKE '${PREFIX}%'`).run();
    fs.rmSync(path.join(LOGS_DIR, REMOVAL_LOG_FILE), { force: true });
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('moves untouched M&R and low-value tenders to the Filtered out list and keeps engaged ones', () => {
    insertTender(`${PREFIX}repair`, 'Repair of Govt Girls High School', 'PKR 60 million', { viewed: 1 });
    insertTender(`${PREFIX}small`, 'Solar panels at GGHS Khanpur', 'PKR 3.91M (3,913,000)');
    insertTender(`${PREFIX}big`, 'Solar park 5 MW', 'PKR 300 Million');
    insertTender(`${PREFIX}unknown`, 'Solar consultancy', null);
    insertTender(`${PREFIX}tracked`, 'Repair of hostel', null, { pipeline: 'Preparing Bid' });
    insertTender(`${PREFIX}starred`, 'Solar lights', 'PKR 2 million', { bookmarked: 1 });

    const found = getExcludedTenderIds();
    expect(found.repair_maintenance.filter(id => id.startsWith(PREFIX))).toEqual([`${PREFIX}repair`]);
    expect(found.under_value.filter(id => id.startsWith(PREFIX))).toEqual([`${PREFIX}small`]);

    const report = runRetentionCycle({ forceAll: true });
    expect(report.excludedMovedCount).toBeGreaterThanOrEqual(2);

    const remaining = (
      db.prepare(`SELECT id FROM tenders WHERE id LIKE '${PREFIX}%' ORDER BY id`).all() as {
        id: string;
      }[]
    ).map(r => r.id);
    expect(remaining).toEqual([`${PREFIX}big`, `${PREFIX}starred`, `${PREFIX}tracked`, `${PREFIX}unknown`]);
    expect(getFilteredTender(`${PREFIX}repair`)?.reason).toBe('repair_maintenance');
    expect(getFilteredTender(`${PREFIX}small`)?.reason).toBe('under_value');
  });

  it('puts a new M&R or low-value listing straight on the Filtered out list without saving a tender', async () => {
    const portal = PORTAL_DEFINITIONS.find(p => p.id === 'sppra')!;
    const tracks = [{ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [], is_active: 1 }];
    const base = { organization: 'Works Department', closingDate: FUTURE, attachmentUrls: [] as string[] };
    const items = [
      {
        ...base,
        title: 'Repair of solar system at GBPS',
        directUrl: 'https://example.com/excl-1',
        referenceNo: 'EX-1'
      },
      {
        ...base,
        title: 'Solar panels at GGHS',
        estimatedValue: 'PKR 3.91M',
        directUrl: 'https://example.com/excl-2',
        referenceNo: 'EX-2'
      }
    ];
    const ids: string[] = [];
    for (const item of items) {
      const result = await processAndSaveTender(item, portal, tracks as never);
      expect(result.isNew).toBe(false);
      ids.push(computeTenderId(portal.id, item));
    }
    for (const id of ids) expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(id)).toBeUndefined();
    expect(getFilteredTender(ids[0])?.reason).toBe('repair_maintenance');
    expect(getFilteredTender(ids[1])?.reason).toBe('under_value');
    db.prepare(`DELETE FROM filtered_tenders WHERE id IN (?, ?)`).run(...ids);
  });
});
