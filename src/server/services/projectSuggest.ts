import { getTenderById } from '../db/repositories/tenderQueriesRepo.js';
import { listKnowledgeCards, getTenderBidTeam } from '../db/repositories/firmVaultRepo.js';
import { listConfirmedSourceCardIds, listFirmProjects } from '../db/repositories/firmProjectsRepo.js';
import { parseAmountPkr } from '../domain/eligibilityParsing.js';
import { buildProjectCriteria, detectFunder, detectProvince, rankProjects } from '../domain/projectRanking.js';
import type { RfpEligibilityClause } from '../../shared/eligibility.js';
import type {
  FirmProjectInput,
  FirmProjectRole,
  FirmProjectSuggestion,
  ProjectRankResult
} from '../../shared/firmProjects.js';
import type { KnowledgeCard } from '../../shared/types.js';

/**
 * "Suggest from cards" (V1): turns the Vault's `project_credential` cards into draft project records. Nothing is
 * saved here and nothing is invented: a fact the card does not hold is left empty and named in `missing`, so the
 * operator fills it in and confirms each record by hand.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function field(card: KnowledgeCard, keys: string[]): string {
  for (const key of keys) {
    const value = card.fields?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function roleOf(text: string): FirmProjectRole {
  if (/\bjv\b|joint venture|consortium|partner/i.test(text)) return 'jv_partner';
  if (/sub[- ]?consult|sub[- ]?contract/i.test(text)) return 'subconsultant';
  return 'lead';
}

function dateOf(card: KnowledgeCard, keys: string[]): string | null {
  const value = field(card, keys).slice(0, 10);
  return DATE.test(value) ? value : null;
}

/** One card as a draft record plus the facts the operator still has to add. */
export function draftProjectFromCard(card: KnowledgeCard): FirmProjectSuggestion {
  const summary = field(card, ['summary', 'description']);
  const text = `${card.title} ${summary} ${field(card, ['funder', 'donor', 'client', 'employer'])}`;
  const client = field(card, ['client', 'employer', 'procuring_agency']);
  const value = parseAmountPkr(field(card, ['value_pkr', 'contract_value_pkr', 'contract_value', 'value']));
  const endDate = dateOf(card, ['end_date', 'completion_date', 'completed_on']);
  const sector = field(card, ['sector']);
  const funder = field(card, ['funder', 'donor']) || detectFunder(text) || '';
  const province = field(card, ['province']) || detectProvince(text) || '';

  const draft: FirmProjectInput = {
    company_id: card.company_id,
    title: card.title,
    client: client || null,
    funder: funder || null,
    sector: sector || null,
    province: province || null,
    value_pkr: value,
    start_date: dateOf(card, ['start_date', 'commencement_date']),
    end_date: endDate,
    role: roleOf(field(card, ['role'])),
    jv_share_pct:
      Number.isFinite(Number(field(card, ['jv_share_pct']))) && field(card, ['jv_share_pct'])
        ? Number(field(card, ['jv_share_pct']))
        : null,
    reference_no: field(card, ['reference_no', 'contract_no']) || null,
    description: summary || null,
    source_card_id: card.id
  };
  const missing = [
    !client && 'client',
    !value && 'contract value',
    !endDate && 'completion date',
    !sector && 'sector'
  ].filter((m): m is string => Boolean(m));
  return { source_card_id: card.id, card_title: card.title, draft, missing };
}

/** Draft records for every project card that has no confirmed record yet, newest card first. */
export function suggestProjectsFromCards(companyId?: string): FirmProjectSuggestion[] {
  const done = listConfirmedSourceCardIds();
  return listKnowledgeCards({ companyId, cardType: 'project_credential' })
    .filter(card => !done.has(card.id))
    .map(draftProjectFromCard);
}

/**
 * The best confirmed projects for one tender (V1): the RFP's similar-assignment clause from the eligibility report
 * (when the tender has one) and the tender's title set the criteria; the bid team's companies are searched, or all
 * companies when no team is set yet.
 */
export function rankProjectsForTender(tenderId: string, today: string): ProjectRankResult | null {
  const tender = getTenderById(tenderId);
  if (!tender) return null;
  const clause: RfpEligibilityClause | undefined = tender.eligibility_report?.rules?.clauses?.find(
    c => c.kind === 'similar_projects'
  );
  const team = getTenderBidTeam(tenderId).map(m => m.company_id);
  const projects = listFirmProjects().filter(p => team.length === 0 || team.includes(p.company_id));
  const criteria = buildProjectCriteria({ clause, tenderTitle: tender.title, organization: tender.organization });
  return rankProjects(projects, criteria, today);
}
