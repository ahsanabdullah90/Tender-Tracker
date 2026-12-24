/**
 * Vault fact register (EX-1a): one recorded figure or statement about one company, with the proof behind it. Each fact
 * has one home: the legal name, turnover and signatory stay on the company record, past projects stay in the projects
 * register, and everything else is one of the fixed facts below, one value per company, year and completion status.
 */

export const FACT_UNITS = [
  'years',
  'PKR',
  'USD',
  'contracts',
  'projects',
  'staff',
  'students',
  'sittings',
  'certificates',
  'percent',
  'none'
] as const;
export type FactUnit = (typeof FACT_UNITS)[number];

export const FACT_COMPLETIONS = ['completed', 'ongoing', 'not_applicable'] as const;
export type FactCompletion = (typeof FACT_COMPLETIONS)[number];

export const FACT_COMPLETION_LABELS: Record<FactCompletion, string> = {
  completed: 'Completed',
  ongoing: 'Ongoing',
  not_applicable: 'Not a piece of work'
};

/**
 * The fixed list of facts. `identity` facts have one value per company; `yearly` ones one value per year, or per year
 * and completion status where `byStatus` is set. The unit comes from the list, so the same figure cannot be recorded
 * twice under two units.
 */
export const FACT_TYPES = [
  { key: 'legal_form', label: 'Legal form', unit: 'none', kind: 'identity', input: 'text' },
  { key: 'registration_date', label: 'Registration date', unit: 'none', kind: 'identity', input: 'date' },
  { key: 'years_in_business', label: 'Years in business', unit: 'years', kind: 'yearly', input: 'number' },
  { key: 'professional_staff', label: 'Professional staff', unit: 'staff', kind: 'yearly', input: 'number' },
  {
    key: 'students_assessed',
    label: 'Students assessed',
    unit: 'students',
    kind: 'yearly',
    input: 'number',
    byStatus: true
  },
  {
    key: 'assessment_sittings',
    label: 'Assessment sittings delivered',
    unit: 'sittings',
    kind: 'yearly',
    input: 'number',
    byStatus: true
  },
  { key: 'certifications_held', label: 'Certifications held', unit: 'certificates', kind: 'yearly', input: 'number' }
] as const satisfies readonly {
  key: string;
  label: string;
  unit: FactUnit;
  kind: 'identity' | 'yearly';
  input: 'text' | 'date' | 'number';
  /** Completed and ongoing work are two figures; every other fact has one figure a year. */
  byStatus?: boolean;
}[];

export type FactKey = (typeof FACT_TYPES)[number]['key'];
export const FACT_KEYS = FACT_TYPES.map(t => t.key) as [FactKey, ...FactKey[]];

export const factType = (key: string) => FACT_TYPES.find(t => t.key === key);

/** True for the facts recorded separately for completed and ongoing work. */
export const factByStatus = (key: string): boolean => {
  const type = factType(key);
  return type !== undefined && 'byStatus' in type;
};

export interface FirmFact {
  id: string;
  /** The owner: a claim counts only if this company is a member of the bid. */
  company_id: string;
  fact_key: FactKey;
  label: string;
  value_number: number | null;
  value_text: string | null;
  unit: FactUnit;
  /** The year the figure is for (the year a financial year ends); null for identity facts. */
  period_year: number | null;
  /** Optional start of the period, such as 2024-07-01 for a July financial year. */
  period_start: string | null;
  completion: FactCompletion;
  /** The Vault file that proves it, and the page in that file. */
  proof_item_id: string | null;
  proof_page: string | null;
  proof_title: string | null;
  confirmed_at: string;
  created_at: string;
  updated_at: string;
}

export interface FirmFactInput {
  company_id: string;
  fact_key: string;
  value_number?: number | null;
  value_text?: string | null;
  period_year?: number | null;
  period_start?: string | null;
  completion?: FactCompletion;
  proof_item_id?: string | null;
  proof_page?: string | null;
}

export interface ProvenProjectCount {
  company_id: string;
  /** Projects in the projects register with a completion certificate: the only count of similar contracts. */
  with_certificate: number;
  total: number;
}
