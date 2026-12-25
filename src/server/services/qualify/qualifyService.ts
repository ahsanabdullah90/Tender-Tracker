import { getKnowledgeItemById, getTenderById, listCompanies, listFirmFacts, listFirmProjects } from '../../db/index.js';
import { buildQualifyReport } from '../../domain/qualifyReport.js';
import { getPktDateKey } from '../../../shared/pktDate.js';
import type { QualifyReport } from '../../../shared/qualify.js';
import { buildComplianceMatrix } from '../compliance/complianceMatrixService.js';
import { candidateCompanyIds } from '../personnel/personnelService.js';

/**
 * The qualify page of one tender (EX-1b): the bid team's facts and projects against the matrix lines. Nothing is
 * sent anywhere; null when the tender is not found.
 */
export function buildQualifyPage(tenderId: string, nowMs: number = Date.now()): QualifyReport | null {
  const tender = getTenderById(tenderId);
  if (!tender) return null;
  const team = new Set(candidateCompanyIds(tenderId));
  const companies = listCompanies()
    .filter(c => team.has(c.id))
    .map(c => ({ id: c.id, name: c.short_name || c.legal_name, turnover: c.annual_turnover_pkr ?? null }));
  return buildQualifyReport({
    tenderId,
    tenderTitle: tender.title,
    rows: buildComplianceMatrix(tenderId).rows,
    ctx: {
      companies,
      facts: listFirmFacts().filter(f => team.has(f.company_id)),
      projects: listFirmProjects().filter(p => team.has(p.company_id)),
      proofTitle: id => getKnowledgeItemById(id)?.title ?? null,
      today: getPktDateKey(nowMs)
    },
    eligibility: tender.eligibility_report ?? null
  });
}
