import type { BidPrepStepsSummary } from '../../shared/aiUsageTypes.js';
import type { GapReport, ProposalDraft, RfpPrescribedForm, Tender } from '../../shared/types.js';
import {
  getTenderBidTeam,
  getTenderById,
  listCompanies,
  listProposalDrafts,
  listRfpForms,
  setTenderBidTeam
} from '../db/index.js';
import { analyzeTenderComplianceGaps } from './gapAnalyzer.js';
import { generateProposalPack } from './proposalGenerator.js';
import { detectRfpPrescribedFormsWithAi } from './rfpFormsDetector.js';
import { seedTenderChecklist } from './bidChecklistService.js';
import { seedTenderMilestones } from './bidMilestonesService.js';
import { recordLocalDbChange } from '../db/repositories/machineSecretsRepo.js';

export interface PrepareBidWorkspaceResult {
  tender: Tender;
  forms: RfpPrescribedForm[];
  drafts: ProposalDraft[];
  gapReport: GapReport | null;
  steps: BidPrepStepsSummary;
}

const inFlightPrep = new Map<string, Promise<PrepareBidWorkspaceResult | null>>();

/**
 * One-click Bid Preparation workflow for tracked tenders:
 * 1. Assigns first Firm Vault company as Lead Bidder if Bid Team is empty
 * 2. Runs Compliance Gap Analysis (if missing or `force`)
 * 3. Runs Hybrid AI RFP Prescribed Forms Detection (if none or `force`)
 * 4. Generates Pack 1 Go/No-Go dossier (and optionally Pack 3 Technical Proposal)
 *
 * Concurrent calls for the same `tenderId` share the in-flight promise.
 */
export async function prepareBidWorkspace(
  tenderId: string,
  opts?: { force?: boolean; includeTechnicalPack?: boolean }
): Promise<PrepareBidWorkspaceResult | null> {
  const existing = inFlightPrep.get(tenderId);
  if (existing) return existing;
  const promise = runPrepareBidWorkspace(tenderId, opts).finally(() => {
    if (inFlightPrep.get(tenderId) === promise) {
      inFlightPrep.delete(tenderId);
    }
    recordLocalDbChange(); // may finish after its request, e.g. prepare on Track (UP-9b, U-3)
  });
  inFlightPrep.set(tenderId, promise);
  return promise;
}

async function runPrepareBidWorkspace(
  tenderId: string,
  opts?: { force?: boolean; includeTechnicalPack?: boolean }
): Promise<PrepareBidWorkspaceResult | null> {
  const initialTender = getTenderById(tenderId);
  if (!initialTender) return null;

  const force = Boolean(opts?.force);
  const steps: BidPrepStepsSummary = {
    leadAssigned: false,
    gapAnalysisRan: false,
    formsDetected: false,
    pack1Generated: false,
    technicalPackGenerated: false
  };

  if (getTenderBidTeam(tenderId).length === 0) {
    // Only auto-assign an explicit primary company; never guess companies[0] or a JV partner (G-13).
    const primary = listCompanies().find(c => c.firm_role === 'own_primary');
    if (primary) {
      setTenderBidTeam(tenderId, [{ company_id: primary.id, role: 'lead' }]);
      steps.leadAssigned = true;
    }
  }

  let gapReport: GapReport | null =
    initialTender.gap_report && typeof initialTender.gap_report === 'object'
      ? (initialTender.gap_report as GapReport)
      : null;

  if (force || !gapReport) {
    gapReport = await analyzeTenderComplianceGaps(tenderId);
    steps.gapAnalysisRan = Boolean(gapReport);
  }

  let forms = listRfpForms(tenderId);
  if (force || forms.length === 0) {
    const detected = await detectRfpPrescribedFormsWithAi(tenderId);
    forms = detected.forms;
    steps.formsDetected = true;
  }

  const existingDrafts = listProposalDrafts(tenderId);
  if (force || !existingDrafts.some(d => d.pack_type === 'pack1_gonogo')) {
    const draft = await generateProposalPack({ tenderId, packType: 'pack1_gonogo' });
    steps.pack1Generated = Boolean(draft);
  }

  if (opts?.includeTechnicalPack) {
    const latestDrafts = listProposalDrafts(tenderId);
    if (force || !latestDrafts.some(d => d.pack_type === 'pack3_technical')) {
      const techDraft = await generateProposalPack({ tenderId, packType: 'pack3_technical' });
      steps.technicalPackGenerated = Boolean(techDraft);
    }
  }

  seedTenderChecklist(tenderId);
  seedTenderMilestones(tenderId);

  const refreshedTender = getTenderById(tenderId) || initialTender;
  const finalGapReport =
    refreshedTender.gap_report && typeof refreshedTender.gap_report === 'object'
      ? (refreshedTender.gap_report as GapReport)
      : gapReport;

  return {
    tender: refreshedTender,
    forms: listRfpForms(tenderId),
    drafts: listProposalDrafts(tenderId),
    gapReport: finalGapReport,
    steps
  };
}
