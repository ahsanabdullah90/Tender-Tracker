import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db, initDatabase } from '../../src/server/db/index.js';
import { saveDomainTrack } from '../../src/server/db/repositories/tracksRepo.js';
import { applyKeywordChanges } from '../../src/server/db/repositories/trackChangesRepo.js';
import { getKeywordHealth } from '../../src/server/db/repositories/keywordHealthRepo.js';
import { countFilteredTenders, recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';

const PREFIX = 't-kwhealth-';

function insertInboxTender(n: number, keywords: string[], tracks: string[], createdAt = new Date().toISOString()) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords, created_at)
     VALUES (?, ?, 'punjab_eproc', 'Punjab e-Procurement', ?, 'Works', 'https://example.com/t', '2099-01-01T00:00:00Z',
       'New Opportunity', 'ready', '[]', ?, ?, ?)`
  ).run(`${PREFIX}${n}`, `${PREFIX}${n}`, `Tender ${n}`, JSON.stringify(tracks), JSON.stringify(keywords), createdAt);
}

describe('Keyword health signals (MATCH-11)', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    db.prepare('DELETE FROM keyword_changes').run();
    db.prepare('DELETE FROM filtered_tenders').run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('flags old groups with no new match, words that flood the Inbox, and filtered rows with a wanted word', async () => {
    saveDomainTrack({ name: 'Works', positive_keywords: ['maintenance'], negative_keywords: [] }, { rescore: false });
    saveDomainTrack({ name: 'Quiet', positive_keywords: ['lms'], negative_keywords: [] }, { rescore: false });
    await applyKeywordChanges([
      { type: 'save', track: { name: 'Brand new', positive_keywords: ['ai'], negative_keywords: [] } }
    ]);
    for (let i = 0; i < 24; i++) insertInboxTender(i, i < 15 ? ['maintenance'] : ['repair'], ['Works']);
    recordFilteredTender({
      id: `${PREFIX}f`,
      title: 'Solar geyser',
      portal_id: 'punjab_eproc',
      reason: 'ignore_word',
      had_wanted_word: true
    });

    const health = getKeywordHealth();

    expect(health.quietGroups).toEqual(['Quiet']);
    expect(health.dominantWords).toEqual([{ word: 'maintenance', count: 15 }]);
    expect(health.unreviewedInbox).toBe(24);
    expect(health.filteredHadWantedWord).toBe(1);
    expect(countFilteredTenders().today).toBe(1);
  });

  it('says nothing about a small Inbox', () => {
    saveDomainTrack({ name: 'Works', positive_keywords: ['maintenance'], negative_keywords: [] }, { rescore: false });
    for (let i = 0; i < 5; i++) insertInboxTender(i, ['maintenance'], ['Works']);
    expect(getKeywordHealth().dominantWords).toEqual([]);
  });
});
