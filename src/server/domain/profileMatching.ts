import { matchTracks, type ActiveTrackInput, type MatchableItem } from './trackMatcher.js';

/**
 * Matching a listing against every profile's keyword groups (P-2b, R-0 section 4). A listing is stored when any
 * profile matches it, and only the profiles that matched get a state row for it. Pure logic: the groups come in
 * already grouped by profile.
 */

/**
 * SQL for "the active profile has a state row for this tender" on a `tenders_ps AS tenders` row. A profile sees only
 * the tenders it has a state row for (R-0 section 4), so every listing, count, digest and expiry query adds it.
 */
export const IN_ACTIVE_PROFILE_SQL =
  'EXISTS (SELECT 1 FROM tender_profile_state ps WHERE ps.tender_id = tenders.id AND ps.profile_id = active_profile())';

/** What one profile's groups made of a listing. */
export interface ProfileMatch {
  profileId: string;
  matchedTracks: string[];
  matchedKeywords: string[];
  matchScore: number;
  semanticScore?: number;
}

/**
 * Groups keyword groups by the profile they belong to. A group with no profile (made before Profiles, or by code that
 * does not name one yet) belongs to the default profile.
 */
export function groupTracksByProfile<T extends object>(tracks: T[], defaultProfileId: string): Map<string, T[]> {
  const byProfile = new Map<string, T[]>();
  for (const track of tracks) {
    const profileId = (track as { profile_id?: string | null }).profile_id || defaultProfileId;
    const list = byProfile.get(profileId);
    if (list) list.push(track);
    else byProfile.set(profileId, [track]);
  }
  return byProfile;
}

/**
 * The profiles whose groups match the listing, in the order the profiles were given (the default profile first when
 * the caller built the map that way). A profile with no matching group is left out.
 */
export function matchEveryProfile(
  item: MatchableItem,
  byProfile: Map<string, ActiveTrackInput[]>,
  options?: Parameters<typeof matchTracks>[2]
): ProfileMatch[] {
  const matches: ProfileMatch[] = [];
  for (const [profileId, tracks] of byProfile) {
    const result = matchTracks(item, tracks, options);
    if (result.matchedTracks.length > 0) matches.push({ profileId, ...result });
  }
  return matches;
}
