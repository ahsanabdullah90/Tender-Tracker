import { db, upsertScrapedTender, type UpsertScrapedTenderInput } from '../../src/server/db/index.js';
import { buildFitSpendReport } from '../../src/server/services/fitSpendReport.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

export const PREFIX = 't-p4a-';
export const P1 = DEFAULT_PROFILE_ID;
export const P2 = 'profile-2-p4a';

export const buildFitSpendReportForTests = buildFitSpendReport;

export function cleanupP4a(): void {
  db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
  db.prepare(`DELETE FROM domain_tracks WHERE id LIKE '${PREFIX}%' OR name LIKE 'P4A %'`).run();
  db.prepare(
    "DELETE FROM keyword_changes WHERE summary LIKE 'P4A %' OR summary LIKE '%P4A %' OR summary LIKE '%P4A'"
  ).run();
  db.prepare(`DELETE FROM triage_decisions WHERE id LIKE '${PREFIX}%'`).run();
  db.prepare(`DELETE FROM app_settings WHERE key LIKE '%:${P2}'`).run();
  db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
}

/** An untouched listing held by the given profiles (state rows only for them). */
export function seedTender(id: string, title: string, profiles: string[], estimatedValue: string | null = null): void {
  const input: UpsertScrapedTenderInput = {
    id: `${PREFIX}${id}`,
    canonical_id: `${PREFIX}${id}`,
    reference_no: null,
    title,
    organization: 'Works Dept',
    portal_id: 'sppra',
    portal_name: 'SPPRA',
    direct_url: `https://example.com/${id}`,
    domain_tracks: ['Solar'],
    matched_keywords: ['solar'],
    match_score: 70,
    semantic_score: 0,
    embedding: null,
    publish_date: null,
    closing_date: '2099-01-15T09:00:00.000Z',
    closing_date_formatted: '15 Jan 2099',
    estimated_value: estimatedValue,
    location: 'Pakistan',
    description: '',
    cached_dossiers: [],
    attachment_urls: [],
    has_corrigendum: 0,
    ingestion_status: 'ready',
    deadline_source: null,
    deadline_confidence: null,
    doc_fetch_status: 'none',
    needs_review: 0,
    review_reason: null,
    profile_matches: profiles.map(profileId => ({
      profileId,
      matchedTracks: ['Solar'],
      matchedKeywords: ['solar'],
      matchScore: 70
    }))
  };
  upsertScrapedTender(input);
}
