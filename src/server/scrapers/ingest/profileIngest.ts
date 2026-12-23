import { groupTracksByProfile, matchEveryProfile, type ProfileMatch } from '../../domain/profileMatching.js';
import { applyDocumentScopeToTracks, type ActiveTrackInput, type MatchableItem } from '../../domain/trackMatcher.js';
import { getDefaultProfileId } from '../../db/repositories/profilesRepo.js';

/**
 * The scan matches a listing against EVERY profile's keyword groups (P-2b): `activeTracks` is the flat list of all
 * active groups, each carrying its `profile_id` (none means the default profile). With one profile this is the one
 * match the scan always made.
 */

/** Which profiles' groups match the listing from its text, each with its own tracks, words and score. */
export function matchListingForProfiles(item: MatchableItem, activeTracks: ActiveTrackInput[]): ProfileMatch[] {
  return matchEveryProfile(item, groupTracksByProfile(activeTracks, getDefaultProfileId()));
}

/** Re-scores each matched profile's tracks with the documents' scope of work (Phase 2.5), using that profile's own groups. */
export function rescoreProfileMatches(
  matches: ProfileMatch[],
  item: MatchableItem,
  scopeText: string,
  activeTracks: ActiveTrackInput[]
): ProfileMatch[] {
  if (!scopeText) return matches;
  const byProfile = groupTracksByProfile(activeTracks, getDefaultProfileId());
  return matches.map(m => {
    const rescored = applyDocumentScopeToTracks(
      { matchedTracks: m.matchedTracks, matchedKeywords: m.matchedKeywords },
      item,
      scopeText,
      byProfile.get(m.profileId) ?? []
    );
    return { ...m, matchedTracks: rescored.tracks, matchedKeywords: rescored.keywords };
  });
}

/**
 * The profiles a held listing (no match from its text) matches once its documents' scope of work is read. A profile
 * with no match is left out; used when releasing a tender held as 'awaiting_scope'.
 */
export function matchScopeForProfiles(
  item: MatchableItem,
  scopeText: string,
  activeTracks: ActiveTrackInput[]
): ProfileMatch[] {
  const byProfile = groupTracksByProfile(activeTracks, getDefaultProfileId());
  const matches: ProfileMatch[] = [];
  for (const [profileId, tracks] of byProfile) {
    const rescored = applyDocumentScopeToTracks({ matchedTracks: [], matchedKeywords: [] }, item, scopeText, tracks);
    if (rescored.tracks.length > 0) {
      matches.push({
        profileId,
        matchedTracks: rescored.tracks,
        matchedKeywords: rescored.keywords,
        matchScore: rescored.matchScore ?? 0
      });
    }
  }
  return matches;
}
