import type { AlertFieldChange } from '../../shared/alerts.js';
import type { MilestoneKind, TenderMilestone } from '../../shared/bidControlTypes.js';
import {
  getProfileIdsForTender,
  getTenderById,
  getTenderExtractedText,
  listMilestones,
  upsertAutoMilestone
} from '../db/index.js';
import { currentProfileId, runWithProfile } from '../db/profileContext.js';
import { parseMilestoneDatesFromText, sortMilestonesByDue } from '../domain/bidChecklistDomain.js';
import { normalizeExtractedDate } from '../domain/dateParser.js';

/**
 * Extracts intermediate bid milestones (pre-bid meeting, clarification deadline, bid security due,
 * bid opening) from the tender's structured summary, description, and extracted RFP text.
 */
export function seedTenderMilestones(tenderId: string): TenderMilestone[] {
  const tender = getTenderById(tenderId);
  if (!tender) return [];

  const summary = tender.structured_summary;
  const parts: string[] = [];
  if (summary) {
    if (Array.isArray(summary.keyDates) && summary.keyDates.length > 0) {
      parts.push(summary.keyDates.join('\n'));
    }
    if (Array.isArray(summary.howToBid) && summary.howToBid.length > 0) {
      parts.push(summary.howToBid.join('\n'));
    }
    if (summary.bidSecurity) parts.push(`Bid security: ${summary.bidSecurity}`);
  }
  if (tender.description) parts.push(tender.description);
  const extracted = getTenderExtractedText(tenderId);
  if (extracted) parts.push(extracted.slice(0, 12_000));

  const candidates = parseMilestoneDatesFromText(parts.join('\n'));
  for (const c of candidates) {
    upsertAutoMilestone({
      tender_id: tenderId,
      kind: c.kind,
      title: c.title,
      due_at: c.due_at,
      location_or_note: c.location_or_note ?? null,
      source: 'auto'
    });
  }

  return sortMilestonesByDue(listMilestones(tenderId));
}

function classifyCorrigendumLineKind(change: AlertFieldChange): { kind: MilestoneKind; title: string } | null {
  const label = `${change.label ?? ''} ${change.new_value}`.toLowerCase();
  if (/pre[\s-]*bid/.test(label)) return { kind: 'pre_bid_meeting', title: 'Pre-bid meeting (revised)' };
  if (/clarification|quer(?:y|ies)/.test(label)) {
    return { kind: 'clarification_deadline', title: 'Clarification deadline (revised)' };
  }
  if (/bid\s*security|cdr|earnest/.test(label)) {
    return { kind: 'bid_security_due', title: 'Bid security / CDR due (revised)' };
  }
  if (/bid\s*opening|tender\s*opening/.test(label)) {
    return { kind: 'bid_opening', title: 'Bid opening (revised)' };
  }
  return null;
}

/**
 * Updates intermediate milestones whenever an Alert corrigendum containing milestone changes
 * is accepted by the operator.
 */
export function syncMilestonesFromAcceptedAlert(
  tenderId: string,
  changes: readonly AlertFieldChange[]
): TenderMilestone[] {
  for (const change of changes) {
    if (!change.applied) continue;
    const classified = classifyCorrigendumLineKind(change);
    if (classified) {
      const iso = change.new_iso ?? normalizeExtractedDate(change.accepted_value ?? change.new_value);
      if (iso) {
        upsertAutoMilestone({
          tender_id: tenderId,
          kind: classified.kind,
          title: classified.title,
          due_at: iso,
          location_or_note: change.new_value.slice(0, 140),
          source: 'corrigendum'
        });
      }
      continue;
    }

    const parsed = parseMilestoneDatesFromText(`${change.label ?? ''}: ${change.new_value}`);
    for (const c of parsed) {
      upsertAutoMilestone({
        tender_id: tenderId,
        kind: c.kind,
        title: `${c.title} (revised)`,
        due_at: c.due_at,
        location_or_note: change.new_value.slice(0, 140),
        source: 'corrigendum'
      });
    }
  }
  return sortMilestonesByDue(listMilestones(tenderId));
}

/**
 * An accepted corrigendum changes the tender for everyone, so every profile that holds the tender gets the revised
 * dates in its own milestones, not only the profile that accepted it (CI-A-2). Returns the active profile's list.
 */
export function syncMilestonesForEveryProfile(
  tenderId: string,
  changes: readonly AlertFieldChange[]
): TenderMilestone[] {
  const active = currentProfileId();
  const profiles = new Set<string>(getProfileIdsForTender(tenderId));
  profiles.add(active);
  let result: TenderMilestone[] = [];
  for (const profileId of profiles) {
    const list = runWithProfile(profileId, () => syncMilestonesFromAcceptedAlert(tenderId, changes));
    if (profileId === active) result = list;
  }
  return result;
}
