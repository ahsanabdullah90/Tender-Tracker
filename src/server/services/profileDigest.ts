import { runWithProfile } from '../db/profileContext.js';
import { getAlertsDigest, getDesktopAlertSummary, getNewMatchIdsLast24h } from '../db/index.js';
import { listProfiles } from '../db/repositories/profilesRepo.js';
import type { DesktopAlertSummary, DigestAlertItem, DigestSummary } from '../../shared/types.js';

/**
 * What the tray shows is the union of every profile (P-2b, decision 2 of the design): its closing-soon list, new
 * matches and toasts cover all profiles, and once two or more profiles exist each item names the profile(s) that
 * have it, so a toast says whose tender it is. With one profile nothing changes: the answers are exactly the single
 * profile's.
 */

/** "Title (Profile A, Profile B)": the profile name is added to the title only once there are two or more profiles. */
function named(title: string, names: string[]): string {
  return names.length > 0 ? `${title} (${names.join(', ')})` : title;
}

/** Adds each profile's items once per tender, collecting the names of the profiles that have it. */
function mergeById<T extends { id: string }>(
  perProfile: { name: string; items: T[] }[],
  better?: (a: T, b: T) => T
): { item: T; names: string[] }[] {
  const merged = new Map<string, { item: T; names: string[] }>();
  for (const { name, items } of perProfile) {
    for (const item of items) {
      const seen = merged.get(item.id);
      if (!seen) {
        merged.set(item.id, { item, names: [name] });
      } else {
        seen.names.push(name);
        if (better) seen.item = better(seen.item, item);
      }
    }
  }
  return [...merged.values()];
}

export function getAlertsDigestAllProfiles(withinHours: number): DigestSummary {
  const profiles = listProfiles();
  if (profiles.length <= 1) return getAlertsDigest(withinHours);
  const parts = profiles.map(p => ({
    name: p.name,
    digest: runWithProfile(p.id, () => getAlertsDigest(withinHours)),
    newIds: runWithProfile(p.id, () => getNewMatchIdsLast24h())
  }));
  const closing = mergeById<DigestAlertItem>(parts.map(p => ({ name: p.name, items: p.digest.closingSoon })));
  closing.sort((a, b) => a.item.hours_remaining - b.item.hours_remaining);
  return {
    ...parts[0].digest,
    closingSoonCount: closing.length,
    closingSoon: closing.map(({ item, names }) => ({ ...item, title: named(item.title, names) })),
    // Corrigenda are shared by every profile, so the count is the same in each.
    unacknowledgedCorrigendaCount: Math.max(...parts.map(p => p.digest.unacknowledgedCorrigendaCount)),
    // A tender two profiles both got counts once (P2B-3).
    newMatchesLast24hCount: new Set(parts.flatMap(p => p.newIds)).size
  };
}

export function getDesktopAlertSummaryAllProfiles(): DesktopAlertSummary {
  const profiles = listProfiles();
  if (profiles.length <= 1) return getDesktopAlertSummary();
  const parts = profiles.map(p => ({ name: p.name, summary: runWithProfile(p.id, () => getDesktopAlertSummary()) }));
  const high = mergeById(
    parts.map(p => ({ name: p.name, items: p.summary.highMatch })),
    (a, b) => (b.matchScore > a.matchScore ? b : a)
  ).sort((a, b) => b.item.matchScore - a.item.matchScore);
  const urgent = mergeById(parts.map(p => ({ name: p.name, items: p.summary.urgent24h })));
  const duplicatesIn = (lists: { names: string[] }[]): number => lists.reduce((sum, e) => sum + e.names.length - 1, 0);
  return {
    ...parts[0].summary,
    highMatchNewCount: parts.reduce((s, p) => s + p.summary.highMatchNewCount, 0) - duplicatesIn(high),
    urgent24hCount: parts.reduce((s, p) => s + p.summary.urgent24hCount, 0) - duplicatesIn(urgent),
    unacknowledgedCorrigendaCount: Math.max(...parts.map(p => p.summary.unacknowledgedCorrigendaCount)),
    highMatch: high.map(({ item, names }) => ({ ...item, title: named(item.title, names) })).slice(0, 10),
    urgent24h: urgent.map(({ item, names }) => ({ ...item, title: named(item.title, names) })).slice(0, 10)
  };
}
