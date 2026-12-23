import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  db,
  initDatabase,
  saveDomainTrack,
  createManualTender,
  reScoreTendersAgainstTracks,
  reScoreTendersAgainstTracksAsync
} from '../../src/server/db/index.js';
import { EMBEDDING_DIM, __setExtractorPipelineForTests } from '../../src/server/domain/embeddingService.js';
import { backfillModelEmbeddings } from '../../src/server/services/embeddingBackfill.js';

const PREFIX = 't-startup-rescore-';
const FUTURE = '2099-03-01T09:00:00.000Z';

const fakeMiniLm = async (text: string) => {
  const v = new Float32Array(EMBEDDING_DIM);
  for (let i = 0; i < text.length; i++) v[(text.charCodeAt(i) * 7 + i) % EMBEDDING_DIM] += 1;
  return { data: v };
};

function resetTables() {
  db.prepare('DELETE FROM corrigendum_logs').run();
  db.prepare('DELETE FROM pipeline_audit_logs').run();
  db.prepare('DELETE FROM filtered_tenders').run();
  db.prepare('DELETE FROM deleted_tenders').run();
  db.prepare('DELETE FROM tenders').run();
  db.prepare('DELETE FROM domain_tracks').run();
  db.prepare("DELETE FROM app_settings WHERE key = 'domain_tracks_user_cleared'").run();
}

function seedRescoreScenario() {
  resetTables();

  saveDomainTrack({
    name: 'Solar',
    positive_keywords: ['solar', 'inverter'],
    negative_keywords: [],
    is_active: 1
  });
  saveDomainTrack({
    name: 'IT',
    positive_keywords: ['cloud', 'servers'],
    negative_keywords: [],
    is_active: 1
  });

  const insert = db.prepare(
    `INSERT INTO tenders (
       id, canonical_id, portal_id, portal_name, reference_no, title, organization,
       description, extracted_text, direct_url, closing_date, pipeline_status,
       is_bookmarked, viewed, ingestion_status, domain_tracks, matched_keywords, match_score
     ) VALUES (?, ?, 'punjab_eproc', 'Punjab PPRA', ?, ?, 'Works Dept', '', ?, 'https://example.com', ?, 'New Opportunity', 0, ?, ?, ?, '[]', 0)`
  );

  // 1: awaiting_scope that now matches Solar -> promoted to ready
  insert.run(
    `${PREFIX}promote`,
    `${PREFIX}promote`,
    'REF-1',
    'Solar inverter supply',
    '',
    FUTURE,
    0,
    'awaiting_scope',
    '[]'
  );
  // 2: ready, unmatched, unengaged -> demoted to awaiting_scope + recorded in filtered_tenders
  insert.run(
    `${PREFIX}demote`,
    `${PREFIX}demote`,
    'REF-2',
    'Office stationery pens',
    '',
    FUTURE,
    0,
    'ready',
    '["Solar"]'
  );
  // 3: ready, unmatched, viewed -> kept visible + increments keptEngaged
  insert.run(
    `${PREFIX}engaged`,
    `${PREFIX}engaged`,
    'REF-3',
    'Unrelated office chairs',
    '',
    FUTURE,
    1,
    'ready',
    '["Solar"]'
  );
  // 4: ready, matches both tracks -> updated with both tracks
  insert.run(`${PREFIX}both`, `${PREFIX}both`, 'REF-4', 'Cloud servers for solar grid', '', FUTURE, 0, 'ready', '[]');
  // 5: staging -> must never be touched by rescoring
  insert.run(`${PREFIX}staging`, `${PREFIX}staging`, 'REF-5', 'Solar staging draft', '', FUTURE, 0, 'staging', '[]');
  // 6: awaiting_scope with match in extracted_text -> promoted to ready
  insert.run(
    `${PREFIX}doc`,
    `${PREFIX}doc`,
    'REF-6',
    'Notice inviting bids',
    'Supply and installation of solar inverters',
    FUTURE,
    0,
    'awaiting_scope',
    '[]'
  );

  // Purged filtered listing with no row in tenders that matches IT keywords -> restored by returnMatchingFilteredTenders
  db.prepare(
    `INSERT INTO filtered_tenders (
       id, canonical_id, portal_id, portal_name, reference_no, title, organization,
       description, direct_url, closing_date, reason, reason_detail, had_wanted_word, attachment_urls
     ) VALUES (?, ?, 'punjab_eproc', 'Punjab PPRA', 'REF-FILT', 'Cloud servers deployment', 'IT Board', '', 'https://example.com/f', ?, 'no_keyword_match', 'none', 0, '[]')`
  ).run(`${PREFIX}filtered-restore`, `${PREFIX}filtered-restore`, FUTURE);
}

function snapshotDatabaseState() {
  const tenders = db
    .prepare(
      `SELECT id, ingestion_status, domain_tracks, matched_keywords, match_score, semantic_score,
              length(embedding) AS embedding_len
       FROM tenders_ps AS tenders
       ORDER BY id ASC`
    )
    .all();
  const filtered = db
    .prepare('SELECT id, reason, reason_detail, had_wanted_word FROM filtered_tenders ORDER BY id ASC')
    .all();
  return { tenders, filtered };
}

describe('Startup rescoring and embedding backfill yielding', () => {
  beforeEach(() => {
    initDatabase();
    resetTables();
  });

  afterEach(() => {
    __setExtractorPipelineForTests(null);
    vi.restoreAllMocks();
    resetTables();
  });

  it('reScoreTendersAgainstTracksAsync produces identical results to sync across multiple batches and yields between chunks', async () => {
    seedRescoreScenario();
    const syncResult = reScoreTendersAgainstTracks();
    const syncState = snapshotDatabaseState();

    seedRescoreScenario();
    const setImmediateSpy = vi.spyOn(globalThis, 'setImmediate');
    const asyncResult = await reScoreTendersAgainstTracksAsync(2);
    const asyncState = snapshotDatabaseState();

    expect(asyncResult).toEqual(syncResult);
    expect(asyncState).toEqual(syncState);

    // 6 non-staging tenders in batches of 2 => 3 chunks => 2 yields between chunks
    expect(setImmediateSpy).toHaveBeenCalledTimes(2);

    // Confirm staging row remained untouched
    const stagingRow = db
      .prepare('SELECT ingestion_status, domain_tracks FROM tenders_ps AS tenders WHERE id = ?')
      .get(`${PREFIX}staging`) as { ingestion_status: string; domain_tracks: string };
    expect(stagingRow).toEqual({ ingestion_status: 'staging', domain_tracks: '[]' });

    // Confirm promoted, demoted, keptEngaged, and filtered-restore outcomes
    expect(asyncResult.hidden).toBe(1);
    expect(asyncResult.keptEngaged).toBe(1);
    expect(asyncResult.returned).toBe(3);
  });

  it('backfillModelEmbeddings yields to the event loop after tracks backfill and every 10 tenders', async () => {
    saveDomainTrack({
      name: 'Solar',
      positive_keywords: ['solar'],
      negative_keywords: [],
      is_active: 1
    });
    for (let i = 0; i < 22; i++) {
      createManualTender({ title: `Solar Tender ${i}`, organization: 'Works Dept' });
    }

    __setExtractorPipelineForTests(fakeMiniLm);
    const setImmediateSpy = vi.spyOn(globalThis, 'setImmediate');

    const report = await backfillModelEmbeddings(100);
    expect(report.skipped).toBe(false);
    expect(report.tracksUpdated).toBe(1);
    expect(report.tendersUpdated).toBe(22);

    // 1 yield after tracks loop + 2 yields in tender loop (after 10th and 20th tender)
    expect(setImmediateSpy).toHaveBeenCalledTimes(3);
  });
});
