/**
 * Operator exclusions (decided by Ahsan 2026-12-11, docs/13 MATCH-12): repair and maintenance
 * (M&R) works and tenders worth PKR 25 million or less are not of interest. Such listings go to the
 * Filtered out list with their own reason, so the operator can still bring one back.
 */

import { DEFAULT_PROFILE_RULES, type ProfileRules } from '../../shared/profileAdmin.js';

/** Fixed conversion for USD estimates (World Bank, UNDP), rounded down on purpose. */
const USD_TO_PKR = 280;

export type TenderExclusionReason = 'repair_maintenance' | 'under_value';

export interface TenderExclusion {
  reason: TenderExclusionReason;
  detail: string;
}

const UNIT_MULTIPLIERS: Array<[RegExp, number]> = [
  [/^(?:billion|bn|arab)$/i, 1_000_000_000],
  [/^(?:crores?|cr)$/i, 10_000_000],
  [/^(?:millions?|mn|m)$/i, 1_000_000],
  [/^(?:lacs?|lakhs?|lakh?s?)$/i, 100_000],
  [/^(?:thousands?|k)$/i, 1_000]
];

// A number (with Western or South Asian digit grouping) and an optional unit word right after it.
const AMOUNT_RE =
  /(\d[\d,]*(?:\.\d+)?)\s*(?:\([a-z\s-]*\)\s*)?(billion|bn|arab|crores?|cr|millions?|mn|m|lacs?|lakhs?|thousands?|k)?(?![a-z])/gi;
const PKR_MARKER_RE = /\b(?:pkr|rs\.?|rupees?)\b|\/-/i;
const USD_MARKER_RE = /\b(?:usd|us\s*\$)|\$/i;

/**
 * Reads an estimated value written in any of the portals' formats ("PKR 40.00 million",
 * "Rs. 1,47,87,161", "7,459,606/- Rupees", "approx 80M+", "Rs. 5 crore", "USD 1,800,000") and
 * returns it in PKR. Several figures (lots, ranges) give the highest one. A bare number with no
 * currency or unit is not trusted (it may be a lot or item count), so null is returned.
 */
export function parseTenderValuePkr(text: string | null | undefined): number | null {
  const raw = (text || '').trim();
  if (!raw) return null;
  const isUsd = USD_MARKER_RE.test(raw) && !PKR_MARKER_RE.test(raw);
  const hasCurrency = isUsd || PKR_MARKER_RE.test(raw);
  let best: number | null = null;
  for (const match of raw.matchAll(AMOUNT_RE)) {
    const digits = match[1].replace(/,/g, '');
    const base = Number(digits);
    if (!Number.isFinite(base) || base <= 0) continue;
    const unit = match[2];
    const multiplier = unit ? (UNIT_MULTIPLIERS.find(([re]) => re.test(unit))?.[1] ?? 1) : 1;
    if (!unit && !hasCurrency) continue;
    // Without a unit a real tender value has at least 5 digits; smaller figures are counts or years.
    if (!unit && base < 10_000) continue;
    const value = base * multiplier * (isUsd ? USD_TO_PKR : 1);
    if (best === null || value > best) best = value;
  }
  return best;
}

// Repair, renovation and rehabilitation works, and the M&R abbreviations. "Operation and
// maintenance" service contracts and supply jobs that include maintenance are not M&R.
const REPAIR_MAINTENANCE_RE =
  /\bM\s*[&/]\s*R\b|\brepair(?:s|ing|ed)?\b|\brenovat(?:e|es|ed|ing|ion|ions)\b|\brehabilitat(?:e|ed|ing|ion)\b/i;

// Work that only mentions repair or rehabilitation is not M&R: consultancy, monitoring, study, training and
// similar services are never excluded (D3-3), and neither is a job that starts with new work
// ("Construction and rehabilitation of roads"); only repair-led works are.
const NOT_WORKS_RE =
  /\b(?:consultanc(?:y|ies)|consultants?|monitoring|supervision|studies|study|survey|surveys|design|training|trainings|capacity building|audit|evaluation|assessment|third[- ]party|validation|advisory|feasibility|research|workshop)\b/i;
const NEW_WORK_RE =
  /\b(?:construction|constructing|establishment|installation|supply|purchase|procurement|development|upgradation|extension)\b/i;

/** Repair or maintenance work (M&R): repair, renovation or rehabilitation is the main work of the title. */
export function isRepairMaintenanceTitle(title: string | null | undefined): boolean {
  const text = title || '';
  const match = REPAIR_MAINTENANCE_RE.exec(text);
  if (!match) return false;
  if (NOT_WORKS_RE.test(text)) return false;
  const newWork = NEW_WORK_RE.exec(text);
  return !(newWork && newWork.index < match.index);
}

/** Formats a PKR amount for the Filtered out list ("PKR 3.9M"). */
function formatPkrMillions(value: number): string {
  const millions = value / 1_000_000;
  return `PKR ${millions >= 10 ? Math.round(millions) : Math.round(millions * 10) / 10}M`;
}

/**
 * Whether a listing falls under one profile's exclusions (P-4a: each profile has its own rules); null when it does
 * not. Without `rules` the defaults apply (M&R on, PKR 25M), which is what Profile 1 has always had.
 */
export function checkTenderExclusion(
  item: { title: string; estimatedValue?: string | null },
  rules: ProfileRules = DEFAULT_PROFILE_RULES
): TenderExclusion | null {
  if (rules.excludeRepairMaintenance && isRepairMaintenanceTitle(item.title)) {
    return { reason: 'repair_maintenance', detail: 'Repair or maintenance work (M&R)' };
  }
  const floor = rules.minTenderValuePkr;
  const value = parseTenderValuePkr(item.estimatedValue);
  if (floor > 0 && value !== null && value <= floor) {
    return {
      reason: 'under_value',
      detail: `Estimated ${formatPkrMillions(value)}, at or below ${formatPkrMillions(floor)}`
    };
  }
  return null;
}

/**
 * The shared listing is excluded only when EVERY profile in `rulesList` excludes it (R-0 section 4: a listing one
 * profile still wants is kept, and the profiles that exclude it simply do not get it). Returns the first profile's
 * reason; null when at least one profile keeps it or there are no rules.
 */
export function checkExclusionForAllProfiles(
  item: { title: string; estimatedValue?: string | null },
  rulesList: readonly ProfileRules[]
): TenderExclusion | null {
  if (rulesList.length === 0) return checkTenderExclusion(item);
  let first: TenderExclusion | null = null;
  for (const rules of rulesList) {
    const hit = checkTenderExclusion(item, rules);
    if (!hit) return null;
    first ??= hit;
  }
  return first;
}
