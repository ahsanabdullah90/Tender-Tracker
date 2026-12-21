import {
  FIT_INBOX_MIN,
  FIT_REVIEW_MIN,
  type FitDisagreementDecision,
  type FitDisagreementItem,
  type FitDisagreementKind,
  type FitDisagreementSectorStat,
  type FitDisagreementSummary
} from '../../shared/tenderFit.js';
import { isOperationalPassReason } from '../../shared/triageTypes.js';

export interface EvaluatedFitDecision {
  tenderId: string;
  title: string;
  organization: string | null;
  portalName: string | null;
  decision: string;
  decidedAt: string;
  fitScore: number;
  fitReason: string | null;
  fitSector: string | null;
  fitWorkType: string | null;
  /** The tender's fit score now, to spot an AI that changed its view since the snapshot (null when none). */
  currentFitScore?: number | null;
  /** Optional operator pass reason when decision === 'pass'. */
  passReason?: string | null;
}

/** Low (below the Review line), high (at or above the Inbox line) or middle: the verdict a score gives. */
function fitBand(score: number): 'low' | 'middle' | 'high' {
  if (score < FIT_REVIEW_MIN) return 'low';
  return score >= FIT_INBOX_MIN ? 'high' : 'middle';
}

const POSITIVE_DECISIONS = new Set<string>(['track', 'watch', 'keep']);

/** Classifies whether an operator decision disagreed with the AI tender fit score. */
export function classifyFitDisagreement(
  decision: string,
  fitScore: number,
  passReason?: string | null
): FitDisagreementKind | 'agreed' | 'ignored' {
  if (POSITIVE_DECISIONS.has(decision)) {
    return fitScore < FIT_INBOX_MIN ? 'false_negative' : 'agreed';
  }
  if (decision === 'pass') {
    if (isOperationalPassReason(passReason)) return 'ignored';
    return fitScore >= FIT_INBOX_MIN ? 'false_positive' : 'agreed';
  }
  return 'ignored';
}

/**
 * Summarizes agreements and disagreements across evaluated triage decisions.
 * Keeps the latest non-restore decision per tender when multiple exist.
 */
export function summarizeFitDisagreements(
  rows: EvaluatedFitDecision[],
  opts: { kind?: FitDisagreementKind; limit?: number } = {}
): FitDisagreementSummary {
  const latestByTender = new Map<string, EvaluatedFitDecision>();
  for (const row of rows) {
    if (classifyFitDisagreement(row.decision, row.fitScore, row.passReason) === 'ignored') continue;
    const prev = latestByTender.get(row.tenderId);
    if (!prev || row.decidedAt > prev.decidedAt) {
      latestByTender.set(row.tenderId, row);
    }
  }

  let totalEvaluated = 0;
  let agreed = 0;
  let falseNegatives = 0;
  let falsePositives = 0;
  const sectorMap = new Map<string, FitDisagreementSectorStat>();
  const allItems: FitDisagreementItem[] = [];

  for (const row of latestByTender.values()) {
    const verdict = classifyFitDisagreement(row.decision, row.fitScore, row.passReason);
    if (verdict === 'ignored') continue;
    totalEvaluated += 1;
    if (verdict === 'agreed') {
      agreed += 1;
      continue;
    }

    if (verdict === 'false_negative') falseNegatives += 1;
    else falsePositives += 1;

    const sector = row.fitSector?.trim() || 'Other';
    const stat = sectorMap.get(sector) ?? { sector, falseNegatives: 0, falsePositives: 0 };
    if (verdict === 'false_negative') stat.falseNegatives += 1;
    else stat.falsePositives += 1;
    sectorMap.set(sector, stat);

    allItems.push({
      tenderId: row.tenderId,
      title: row.title,
      organization: row.organization,
      portalName: row.portalName,
      decision: row.decision as FitDisagreementDecision,
      decidedAt: row.decidedAt,
      fitScore: row.fitScore,
      fitReason: row.fitReason,
      fitSector: row.fitSector,
      fitWorkType: row.fitWorkType,
      fitChanged: typeof row.currentFitScore === 'number' && fitBand(row.currentFitScore) !== fitBand(row.fitScore),
      kind: verdict,
      passReason: row.passReason ?? null
    });
  }

  allItems.sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));

  const topSectors = Array.from(sectorMap.values())
    .sort((a, b) => b.falseNegatives + b.falsePositives - (a.falseNegatives + a.falsePositives))
    .slice(0, 6);

  const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50)));
  const filtered = opts.kind ? allItems.filter(item => item.kind === opts.kind) : allItems;

  return {
    totalEvaluated,
    agreed,
    agreementRate: totalEvaluated > 0 ? Math.round((agreed / totalEvaluated) * 1000) / 1000 : null,
    falseNegatives,
    falsePositives,
    topSectors,
    items: filtered.slice(0, limit)
  };
}
