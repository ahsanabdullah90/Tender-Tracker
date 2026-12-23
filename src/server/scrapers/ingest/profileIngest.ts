import { groupTracksByProfile, matchEveryProfile, type ProfileMatch } from '../../domain/profileMatching.js';
import { applyDocumentScopeToTracks, type ActiveTrackInput, type MatchableItem } from '../../domain/trackMatcher.js';
import { getDefaultProfileId } from '../../db/repositories/profilesRepo.js';
import { getRulesForEveryProfile } from '../../db/repositories/profileRulesRepo.js';
import { checkTenderExclusion } from '../../domain/tenderExclusions.js';

/**
 * The scan matches a listing against EVERY profile's keyword groups (P-2b): `activeTracks` is the flat list of all
 * active groups, each carrying its `profile_id` (none means the default profile). With one profile this is the one
 * match the scan always made.
 */

/** A listing with its estimated value, which a profile's own exclusion rules read (P-4a). */
export type ExcludableItem = MatchableItem & { estimatedValue?: string | null };

/**
 * Leaves out the profiles whose own rules exclude the listing (M&R work, or at or below that profile's value floor):
 * such a profile does not get the tender even when its groups match, while another profile that wants it still does.
 */
function dropProfilesThatExclude(item: ExcludableItem, matches: ProfileMatch[]): ProfileMatch[] {
  if (matches.length === 0) return matches;
  const rules = getRulesForEveryProfile();
  return matches.filter(m => {
    const profileRules = rules.get(m.profileId);
    return (
      !profileRules || !checkTenderExclusion({ title: item.title, estimatedValue: item.estimatedValue }, profileRules)
    );
  });
}

/** Which profiles' groups match the listing from its text, each with its own tracks, words and score. */
export function matchListingForProfiles(item: ExcludableItem, activeTracks: ActiveTrackInput[]): ProfileMatch[] {
  return dropProfilesThatExclude(
    item,
    matchEveryProfile(item, groupTracksByProfile(activeTracks, getDefaultProfileId()))
  );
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
  item: ExcludableItem,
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
  return dropProfilesThatExclude(item, matches);
}
