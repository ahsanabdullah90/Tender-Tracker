import { db } from '../db/connection.js';
import { getBackfillTenderRows, listBackfillCandidateIds } from '../db/repositories/profileAdminRepo.js';
import { runWithProfile } from '../db/profileContext.js';
import { isProfileBackfillPending, setProfileBackfillState } from '../db/repositories/appSettingsRepo.js';
import { getProfileById } from '../db/repositories/profilesRepo.js';
import { upsertProfileState } from '../db/repositories/profileStateRepo.js';
import { getMatchTracks } from '../db/repositories/trackRulesRepo.js';
import {
  buildTenderEmbeddingText,
  computeFastSemanticEmbedding,
  prepareSemanticVector,
  serializeEmbedding
} from '../domain/embeddingService.js';
import { applyDocumentScopeToTracks, matchTracks, prepareActiveTracks } from '../domain/trackMatcher.js';
import type { BackfillPreview, BackfillResult } from '../../shared/profileAdmin.js';

/**
 * Giving a new profile the old tenders its keyword groups match (P-3, PR-8). Adding a profile never does this by
 * itself, because every tender it takes up gets an AI fit check and that is a cost burst: the operator first sees how
 * many tenders and a rough cost, and only an explicit yes runs it. Shared columns are never touched; the profile just
 * gets a state row, with its own matched groups and words, for each tender it matches.
 */

/** Rough cost of one fit check with the small model (about a dollar for 4,000 checks, R-0 section 8). */
export const FIT_CHECK_COST_USD = 0.0003;

export class BackfillError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'NOT_PENDING',
    message: string
  ) {
    super(message);
  }
}

interface Hit {
  id: string;
  tracks: string[];
  keywords: string[];
  score: number;
}

const yieldToEventLoop = () => new Promise<void>(resolve => setImmediate(resolve));

/** Which of the profile's candidate tenders its keyword groups match, in chunks so the app stays responsive. */
async function findMatches(profileId: string): Promise<{ open: number; groups: number; hits: Hit[] }> {
  const tracks = prepareActiveTracks(runWithProfile(profileId, () => getMatchTracks(profileId)));
  const ids = listBackfillCandidateIds(profileId);
  if (tracks.length === 0) return { open: ids.length, groups: 0, hits: [] };
  const hits: Hit[] = [];
  const CHUNK = 100;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const rows = getBackfillTenderRows(part);
    for (const tender of rows) {
      const text = buildTenderEmbeddingText(tender);
      const embedding = tender.embedding || serializeEmbedding(computeFastSemanticEmbedding(text));
      const listing = {
        title: tender.title,
        organization: tender.organization ?? '',
        description: tender.description || '',
        referenceNo: tender.reference_no || ''
      };
      const base = matchTracks(listing, tracks, {
        tenderEmbedding: embedding,
        preparedTenderVector: prepareSemanticVector(text, embedding)
      });
      let matched = [...base.matchedTracks];
      let keywords = Array.from(new Set(base.matchedKeywords));
      if (tender.extracted_text?.trim()) {
        const scoped = applyDocumentScopeToTracks(
          { matchedTracks: matched, matchedKeywords: keywords },
          listing,
          tender.extracted_text,
          tracks
        );
        matched = scoped.tracks;
        keywords = scoped.keywords;
      }
      if (matched.length > 0) {
        hits.push({
          id: tender.id,
          tracks: matched,
          keywords,
          score: Math.max(base.matchScore, matched.length > 0 && base.matchScore === 0 ? 30 : 0)
        });
      }
    }
    if (i + CHUNK < ids.length) await yieldToEventLoop();
  }
  return { open: ids.length, groups: tracks.length, hits };
}

/** What a back-fill would add and roughly cost, without changing anything. */
export async function previewProfileBackfill(profileId: string): Promise<BackfillPreview> {
  if (!getProfileById(profileId)) throw new BackfillError('NOT_FOUND', 'Profile not found.');
  const { open, groups, hits } = await findMatches(profileId);
  return {
    profile_id: profileId,
    group_count: groups,
    open_listings: open,
    matching_listings: hits.length,
    fit_checks: hits.length,
    estimated_cost_usd: Math.round(hits.length * FIT_CHECK_COST_USD * 100) / 100
  };
}

/** Takes up the matching old tenders. Only for a profile still waiting on the question, and it closes the question. */
export async function applyProfileBackfill(profileId: string): Promise<BackfillResult> {
  if (!getProfileById(profileId)) throw new BackfillError('NOT_FOUND', 'Profile not found.');
  if (!isProfileBackfillPending(profileId)) {
    throw new BackfillError('NOT_PENDING', 'This profile has already taken up its old tenders.');
  }
  const { hits } = await findMatches(profileId);
  const write = db.transaction((part: Hit[]) => {
    for (const hit of part) {
      upsertProfileState(hit.id, profileId, {
        stage: 'New Opportunity',
        domain_tracks: JSON.stringify(hit.tracks),
        matched_keywords: JSON.stringify(hit.keywords),
        match_score: hit.score
      });
    }
  });
  for (let i = 0; i < hits.length; i += 200) {
    write(hits.slice(i, i + 200));
    await yieldToEventLoop();
  }
  setProfileBackfillState(profileId, 'done');
  return { profile_id: profileId, added: hits.length };
}

/** "No old tenders": the profile starts empty and fills from new listings only; nothing else changes. */
export function skipProfileBackfill(profileId: string): void {
  if (!getProfileById(profileId)) throw new BackfillError('NOT_FOUND', 'Profile not found.');
  if (isProfileBackfillPending(profileId)) setProfileBackfillState(profileId, 'skipped');
}
