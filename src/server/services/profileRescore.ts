import { currentProfileId, runWithProfile } from '../db/profileContext.js';
import { getProfileIdsForTender } from '../db/repositories/profileStateRepo.js';
import { getTenderById, updateTenderTracks } from '../db/repositories/tendersRepo.js';
import { getMatchTracks } from '../db/repositories/trackRulesRepo.js';
import { applyDocumentScopeToTracks, type MatchableItem } from '../domain/trackMatcher.js';

/**
 * Re-scores a tender's tracks with a document's scope of work (Phase 2.5), once for each profile that has the tender
 * and has not triaged it yet (P-2b). Each profile uses its own keyword groups and keeps its own result; a profile
 * that already moved the tender past New Opportunity is left alone.
 */
export function rescoreTenderForEveryProfile(tenderId: string, item: MatchableItem, scopeText: string): void {
  const holders = getProfileIdsForTender(tenderId);
  for (const profileId of holders.length > 0 ? holders : [currentProfileId()]) {
    runWithProfile(profileId, () => {
      const tender = getTenderById(tenderId);
      if (!tender || tender.pipeline_status !== 'New Opportunity') return;
      const rescored = applyDocumentScopeToTracks(
        { matchedTracks: tender.domain_tracks || [], matchedKeywords: tender.matched_keywords || [] },
        item,
        scopeText,
        getMatchTracks(profileId)
      );
      if (rescored.changed) updateTenderTracks(tenderId, rescored.tracks, rescored.keywords);
    });
  }
}
