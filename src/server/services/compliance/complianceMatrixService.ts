import {
  getTenderRequirementRun,
  listFirmPersonnel,
  listKnowledgeCards,
  listProposalDrafts,
  listTenderRequirements
} from '../../db/index.js';
import {
  buildMatrixRows,
  splitDraftSections,
  summarizeMatrix,
  type CoverageCard,
  type CoveragePerson,
  type DraftSection
} from '../../domain/requirementCoverage.js';
import { highestDegreeLevel } from '../../domain/personnelMatcher.js';
import type { ProposalDraft } from '../../../shared/types.js';
import { DEGREE_LEVEL_LABELS } from '../../../shared/personnelTypes.js';
import type { ComplianceMatrix } from '../../../shared/requirementTypes.js';
import { candidateCompanyIds } from '../personnel/personnelService.js';

/** The newest version of each document the tender's proposal consists of. */
export function latestDrafts(tenderId: string): ProposalDraft[] {
  const seen = new Set<string>();
  const out: ProposalDraft[] = [];
  // Ordered by pack, newest version first, so the first one seen per pack and title is the current one.
  for (const draft of listProposalDrafts(tenderId)) {
    const key = `${draft.pack_type}|${draft.pack_type === 'custom_document' ? draft.title : ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(draft);
  }
  return out;
}

function draftSections(tenderId: string): DraftSection[] {
  return latestDrafts(tenderId).flatMap(d => splitDraftSections(d.content_markdown || ''));
}

/**
 * The compliance matrix for a tender: every saved requirement with how well the draft proposal and the bid team's
 * verified Vault records answer it. Everything is matched on this PC; no firm data goes to an AI.
 */
export function buildComplianceMatrix(tenderId: string): ComplianceMatrix {
  const requirements = listTenderRequirements(tenderId);
  const sections = draftSections(tenderId);
  const companyIds = candidateCompanyIds(tenderId);
  const cards: CoverageCard[] =
    companyIds.length > 0
      ? listKnowledgeCards({ companyIds, verifiedOnly: true }).map(c => ({
          id: c.id,
          card_type: c.card_type,
          title: c.title,
          fields: (c.fields ?? {}) as Record<string, unknown>
        }))
      : [];
  const people: CoveragePerson[] =
    companyIds.length > 0
      ? listFirmPersonnel({ companyIds, confirmedOnly: true }).map(p => ({
          id: p.id,
          full_name: p.full_name,
          role_titles: p.roles.map(r => r.title),
          degree_titles: [...p.degrees.map(d => d.title), DEGREE_LEVEL_LABELS[highestDegreeLevel(p)]]
        }))
      : [];
  const rows = buildMatrixRows({ requirements, sections, cards, people });
  const run = getTenderRequirementRun(tenderId);
  return {
    tender_id: tenderId,
    rows,
    summary: summarizeMatrix(rows),
    extracted_at: run?.extracted_at ?? null,
    model: run?.model ?? null,
    reading: run
      ? {
          complete: run.complete,
          parts_read: run.parts_read,
          parts_total: run.parts_total,
          pages_read: run.pages_read,
          pages_total: run.pages_total
        }
      : null,
    has_draft: sections.length > 0
  };
}
