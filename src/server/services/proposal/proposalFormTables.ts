import type { CompanyProfile, KnowledgeCard, ProposalPackType, RfpPrescribedForm } from '../../../shared/types.js';
import type { TeamCvRow } from '../../../shared/personnelTypes.js';
import { FORM_TEMPLATE_PACK, classifyFormTemplate, type PrescribedFormTemplate } from '../rfpFormsDetector.js';
import { isCardExpired } from './proposalShared.js';
import type { RankedProject } from '../../../shared/firmProjects.js';
import { SIMILAR_EXPERIENCE_COLUMNS, similarExperienceRowsFromProjects } from './similarExperienceTable.js';
import { factType, type FactKey, type FirmFact } from '../../../shared/factTypes.js';
import { factStatement, pointsElsewhere } from '../../domain/factRegister.js';

/**
 * Auto-filled RFP prescribed form tables (Upgrade 5.1). Builds plain table models from the bid
 * team's company profiles and **verified, unexpired** Firm Vault cards only (Fact-Lock / SEC-4).
 * Every gap becomes an explicit `[ACTION REQUIRED: <field>]` cell, which the Word renderer
 * highlights so operators spot it immediately. A cell states the fact itself, from the fact register
 * where it has one (EX-1c): never a pointer such as "see annex" (L18).
 */

export interface PrescribedFormTable {
  formId: string;
  formCode: string;
  formTitle: string;
  template: PrescribedFormTemplate;
  columns: string[];
  rows: string[][];
}

export type TeamMember = { company: CompanyProfile; role: 'lead' | 'jv_partner' };

export const ACTION_REQUIRED_RX = /\[ACTION REQUIRED:/i;

function actionRequired(field: string): string {
  return `[ACTION REQUIRED: ${field}]`;
}

function readField(source: Record<string, unknown> | null | undefined, keys: string[]): string {
  if (!source) return '';
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.replace(/\s+/g, ' ').trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function orAction(value: string | null | undefined, field: string): string {
  const trimmed = (value ?? '').trim();
  return trimmed ? trimmed : actionRequired(field);
}

function memberLabel(member: TeamMember | undefined, companyId: string): string {
  if (!member) return companyId;
  const name = member.company.short_name || member.company.legal_name;
  return `${name} (${member.role === 'jv_partner' ? 'JV Partner' : 'Lead Bidder'})`;
}

/**
 * A register fact as a form cell: the figure with its year, only where a file proves it. Completed and ongoing work
 * are two figures, each shown for its latest proven year.
 */
function factCell(facts: FirmFact[], key: FactKey, companyId: string): string {
  const label = factType(key)!.label.toLowerCase();
  const recorded = facts.filter(f => f.company_id === companyId && f.fact_key === key);
  if (recorded.length === 0) return actionRequired(label);
  const proven = new Map<string, FirmFact>();
  for (const fact of recorded.filter(f => f.proof_item_id)) {
    const best = proven.get(fact.completion);
    if (!best || (fact.period_year ?? 0) > (best.period_year ?? 0)) proven.set(fact.completion, fact);
  }
  if (proven.size === 0) return actionRequired(`attach proof of ${label}`);
  const stated = [...proven.values()].map(f => factStatement(f)).join('; ');
  const newer = recorded.find(
    f => !f.proof_item_id && (f.period_year ?? 0) > (proven.get(f.completion)?.period_year ?? 0)
  );
  return newer ? `${stated} ${actionRequired(`attach proof of the ${newer.period_year} figure`)}` : stated;
}

/** Columns of free text, where words such as "attached" are part of a name or a description. */
const FREE_TEXT_COLUMNS = new Set(['Particular', 'Assignment / Project', 'Description', 'Credential']);

/** Flags a filled cell that says where the fact is instead of stating it (L18). */
function flagPointers(columns: string[], rows: string[][]): string[][] {
  return rows.map(row =>
    row.map((cell, i) =>
      !FREE_TEXT_COLUMNS.has(columns[i]) && !ACTION_REQUIRED_RX.test(cell) && pointsElsewhere(cell)
        ? `${cell} ${actionRequired('state the fact itself, not where to find it')}`
        : cell
    )
  );
}

function firmProfileTable(members: TeamMember[], facts: FirmFact[]): Pick<PrescribedFormTable, 'columns' | 'rows'> {
  const ordered = [...members].sort((a, b) => (a.role === b.role ? 0 : a.role === 'lead' ? -1 : 1));
  if (ordered.length === 0) {
    return {
      columns: ['Particular', 'Lead Bidder'],
      rows: [['Legal name', actionRequired('Assign Lead Bidder in Firm Vault')]]
    };
  }
  const particulars: Array<[string, (c: CompanyProfile) => string | null | undefined, string]> = [
    ['Legal name', c => c.legal_name, 'legal name'],
    ['NTN', c => c.ntn, 'NTN'],
    ['SECP registration', c => c.secp_no, 'SECP registration'],
    ['Sales tax registration', c => c.sales_tax_regs, 'sales tax registration'],
    ['PEC / PSEB registration', c => c.pec_pseb_regs, 'PEC / PSEB registration'],
    ['Annual turnover (PKR)', c => c.annual_turnover_pkr, 'annual turnover'],
    [
      'Authorised signatory',
      c =>
        c.authorized_signatory_name
          ? `${c.authorized_signatory_name}${c.authorized_signatory_designation ? `, ${c.authorized_signatory_designation}` : ''}`
          : '',
      'authorised signatory'
    ],
    ['Registered address', c => c.registered_address, 'registered address']
  ];
  const recordRows = particulars.map(([label, pick, field]) => [
    label,
    ...ordered.map(m => orAction(pick(m.company), field))
  ]);
  const factRow = (key: FactKey) => [factType(key)!.label, ...ordered.map(m => factCell(facts, key, m.company.id))];
  // These appear only when a bid-team company has recorded them: not every firm or RFP has them.
  const recorded = (['students_assessed', 'assessment_sittings', 'certifications_held'] as const).filter(key =>
    facts.some(f => f.fact_key === key && ordered.some(m => m.company.id === f.company_id))
  );
  return {
    columns: ['Particular', ...ordered.map(m => memberLabel(m, m.company.id))],
    rows: [
      recordRows[0],
      factRow('legal_form'),
      factRow('registration_date'),
      ...recordRows.slice(1),
      factRow('years_in_business'),
      factRow('professional_staff'),
      ...recorded.map(factRow)
    ]
  };
}

function similarExperienceFromRegister(projects: RankedProject[] | undefined, members: TeamMember[]) {
  const rows = projects ? similarExperienceRowsFromProjects(projects, members) : null;
  return rows ? { columns: SIMILAR_EXPERIENCE_COLUMNS, rows } : null;
}

function similarExperienceTable(
  cards: KnowledgeCard[],
  membersById: Map<string, TeamMember>
): Pick<PrescribedFormTable, 'columns' | 'rows'> {
  const columns = ['Sr.', 'Assignment / Project', 'Client', 'Contract Value', 'Reference No.', 'Firm', 'Description'];
  const credentials = cards.filter(c => c.card_type === 'project_credential');
  if (credentials.length === 0) {
    return { columns, rows: [['1', actionRequired('verified project_credential card'), '', '', '', '', '']] };
  }
  return {
    columns,
    rows: credentials.map((c, idx) => [
      String(idx + 1),
      c.title,
      orAction(readField(c.fields, ['client', 'employer', 'procuring_agency']), 'client'),
      orAction(readField(c.fields, ['contract_value_pkr', 'contract_value', 'value']), 'contract value'),
      orAction(readField(c.fields, ['reference_no', 'contract_no']), 'reference no.'),
      memberLabel(membersById.get(c.company_id), c.company_id),
      orAction(readField(c.fields, ['summary', 'description']), 'description')
    ])
  };
}

function teamCvTable(
  cards: KnowledgeCard[],
  membersById: Map<string, TeamMember>,
  teamRows: TeamCvRow[]
): Pick<PrescribedFormTable, 'columns' | 'rows'> {
  const columns = ['Sr.', 'Name', 'Proposed Position', 'Highest Qualification', 'Experience', 'Firm'];
  // V2: when the RFP's key positions are saved, TECH-5/6 fill from the confirmed person matched to each position.
  if (teamRows.length > 0) {
    return {
      columns,
      rows: teamRows.map((r, idx) => {
        // A person who does not fully meet the position stays visible with the shortfall spelled out.
        const check = r.full_name && r.flags.length > 0 ? ` [CHECK: ${r.flags.join('; ')}]` : '';
        const member = membersById.get(r.company_id);
        return [
          String(idx + 1),
          orAction(r.full_name, `person for ${r.position}`),
          r.position,
          r.full_name ? orAction(r.qualification, 'highest qualification') : '',
          r.full_name ? `${orAction(r.experience, 'experience')}${check}` : '',
          r.full_name ? (member ? memberLabel(member, r.company_id) : r.company_name) : ''
        ];
      })
    };
  }
  const cvs = cards.filter(c => c.card_type === 'personnel_cv');
  if (cvs.length === 0) {
    return { columns, rows: [['1', actionRequired('verified personnel_cv card'), '', '', '', '']] };
  }
  return {
    columns,
    rows: cvs.map((c, idx) => [
      String(idx + 1),
      orAction(readField(c.fields, ['full_name', 'name']) || c.title, 'full name'),
      orAction(readField(c.fields, ['proposed_role', 'designation', 'position']), 'proposed position'),
      orAction(readField(c.fields, ['highest_degree', 'qualification', 'education']), 'highest qualification'),
      orAction(readField(c.fields, ['experience', 'years_experience']), 'experience'),
      memberLabel(membersById.get(c.company_id), c.company_id)
    ])
  };
}

function statutoryTable(
  cards: KnowledgeCard[],
  membersById: Map<string, TeamMember>
): Pick<PrescribedFormTable, 'columns' | 'rows'> {
  const columns = ['Sr.', 'Credential', 'Reference No.', 'Valid Until', 'Firm'];
  const proofs = cards.filter(c => c.card_type === 'statutory_proof');
  if (proofs.length === 0) {
    return { columns, rows: [['1', actionRequired('verified statutory_proof card'), '', '', '']] };
  }
  return {
    columns,
    rows: proofs.map((c, idx) => [
      String(idx + 1),
      readField(c.fields, ['credential_type']) || c.title,
      orAction(readField(c.fields, ['reference_no', 'registration_no']), 'reference no.'),
      orAction(c.valid_until, 'valid until'),
      memberLabel(membersById.get(c.company_id), c.company_id)
    ])
  };
}

/**
 * Builds the pre-filled tables for every `status = 'include'` form whose template belongs to
 * `packType`. Cards are re-filtered here (verified = 1, unexpired, bid-team company) so a caller
 * can never leak an unverified card into a submission document.
 */
export function buildPrescribedFormTables(params: {
  packType: ProposalPackType;
  forms: RfpPrescribedForm[];
  members: TeamMember[];
  cards: KnowledgeCard[];
  /** Best confirmed projects from the register (V1); TECH-2 uses them before the verified project cards. */
  projects?: RankedProject[];
  /** Confirmed people matched to the RFP's key positions (V2); empty or missing falls back to CV cards. */
  teamCvRows?: TeamCvRow[];
  /** The fact register of this profile's firms (EX-1a); the firm profile states these facts. */
  facts?: FirmFact[];
}): PrescribedFormTable[] {
  const membersById = new Map(params.members.map(m => [m.company.id, m]));
  const teamIds = new Set(membersById.keys());
  const cards = params.cards.filter(c => c.verified === 1 && !isCardExpired(c) && teamIds.has(c.company_id));
  const tables: PrescribedFormTable[] = [];
  const seenTemplates = new Set<PrescribedFormTemplate>();

  for (const form of params.forms) {
    if (form.status !== 'include') continue;
    const template = classifyFormTemplate(form);
    if (!template || FORM_TEMPLATE_PACK[template] !== params.packType) continue;
    // TECH-5 and TECH-6 (or two declaration forms) share one data source; render it once per pack.
    if (seenTemplates.has(template)) continue;
    seenTemplates.add(template);

    const body =
      template === 'firm_profile'
        ? firmProfileTable(params.members, params.facts ?? [])
        : template === 'similar_experience'
          ? (similarExperienceFromRegister(params.projects, params.members) ??
            similarExperienceTable(cards, membersById))
          : template === 'team_cvs'
            ? teamCvTable(cards, membersById, params.teamCvRows ?? [])
            : statutoryTable(cards, membersById);
    const rows = flagPointers(body.columns, body.rows);
    tables.push({ formId: form.id, formCode: form.form_code, formTitle: form.title, template, ...body, rows });
  }
  return tables;
}
