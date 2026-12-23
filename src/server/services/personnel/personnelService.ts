import {
  getTenderBidTeam,
  getTenderKeyPositions,
  listCompanies,
  listFirmPersonnel,
  listKnowledgeCards
} from '../../db/index.js';
import {
  DEGREE_LEVEL_LABELS,
  type PersonnelDraft,
  type PersonnelMatchResult,
  type TeamCvRow
} from '../../../shared/personnelTypes.js';
import { highestDegreeLevel, matchPersonnelToPositions } from '../../domain/personnelMatcher.js';
import { suggestPersonnelDrafts } from '../../domain/personnelDrafts.js';

/** Draft person records from the company's CV cards that are not yet people. Nothing is saved. */
export function suggestPersonnelFromCards(companyId: string): PersonnelDraft[] {
  const cards = listKnowledgeCards({ companyId, cardType: 'personnel_cv' });
  return suggestPersonnelDrafts(cards, listFirmPersonnel({ companyIds: [companyId] }));
}

/**
 * The bid team's company ids. With no bid team yet, only the Primary company's people are considered,
 * never a sister firm's or a JV partner's.
 */
export function candidateCompanyIds(tenderId: string): string[] {
  const ids = getTenderBidTeam(tenderId).map(m => m.company_id);
  if (ids.length > 0) return ids;
  return listCompanies()
    .filter(c => c.firm_role === 'own_primary')
    .map(c => c.id);
}

/** Matches the confirmed people of the bid team to the tender's saved key positions. */
export function matchTenderPersonnel(tenderId: string): PersonnelMatchResult {
  const positions = getTenderKeyPositions(tenderId)?.positions ?? [];
  const people = listFirmPersonnel({ companyIds: candidateCompanyIds(tenderId), confirmedOnly: true });
  return matchPersonnelToPositions(tenderId, positions, people);
}

/**
 * Rows for the TECH-5/TECH-6 team form: one per key position, filled from the confirmed person assigned to it.
 * A position nobody fits stays in the list with an empty name, so the form shows an explicit gap.
 */
export function buildTeamCvRows(tenderId: string): TeamCvRow[] {
  const result = matchTenderPersonnel(tenderId);
  if (result.matches.length === 0) return [];
  const people = new Map(listFirmPersonnel({ confirmedOnly: true }).map(p => [p.id, p]));
  const companyNames = new Map(listCompanies().map(c => [c.id, c.short_name || c.legal_name]));
  return result.matches.map(m => {
    const person = m.assigned ? people.get(m.assigned.person_id) : undefined;
    const topDegree = person
      ? (person.degrees.find(d => d.level === highestDegreeLevel(person))?.title ??
        DEGREE_LEVEL_LABELS[highestDegreeLevel(person)])
      : '';
    return {
      position: m.position.title,
      full_name: person?.full_name ?? '',
      qualification: topDegree,
      experience: person?.total_years != null ? `${person.total_years} years` : '',
      company_id: person?.company_id ?? '',
      company_name: person ? (companyNames.get(person.company_id) ?? '') : '',
      flags: m.gaps
    };
  });
}
