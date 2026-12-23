import type { RankedProject } from '../../../shared/firmProjects.js';
import type { CompanyProfile } from '../../../shared/types.js';

/**
 * TECH-2 "similar experience" rows from the confirmed projects register (V1). Only projects the operator confirmed
 * and that meet the RFP's own minimums are listed, best first, so the form never claims a project the RFP would
 * not accept. Returns null when nothing qualifies, so the caller can fall back to the verified project cards.
 */

export const SIMILAR_EXPERIENCE_COLUMNS = [
  'Sr.',
  'Assignment / Project',
  'Client',
  'Contract Value',
  'Reference No.',
  'Firm',
  'Description'
];

type Member = { company: CompanyProfile; role: 'lead' | 'jv_partner' };

const missing = (field: string) => `[ACTION REQUIRED: ${field}]`;
const orMissing = (value: string | null | undefined, field: string) => (value?.trim() ? value.trim() : missing(field));

function firm(member: Member | undefined, companyId: string): string {
  if (!member) return companyId;
  const name = member.company.short_name || member.company.legal_name;
  return `${name} (${member.role === 'jv_partner' ? 'JV Partner' : 'Lead Bidder'})`;
}

export function similarExperienceRowsFromProjects(ranked: RankedProject[], members: Member[]): string[][] | null {
  const byId = new Map(members.map(m => [m.company.id, m]));
  const usable = ranked.filter(r => r.qualifies && r.similar && byId.has(r.project.company_id));
  if (usable.length === 0) return null;
  return usable.map(({ project }, idx) => [
    String(idx + 1),
    project.title,
    orMissing(project.client, 'client'),
    project.value_pkr ? `PKR ${project.value_pkr.toLocaleString('en-US')}` : missing('contract value'),
    orMissing(project.reference_no, 'reference no.'),
    firm(byId.get(project.company_id), project.company_id),
    orMissing(project.description, 'description')
  ]);
}
