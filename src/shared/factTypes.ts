/**
 * Vault fact register (EX-1a): one recorded figure or statement about one company, with the proof behind it. Each fact
 * has an owner, a unit, the period it covers and whether the work is finished, so a tender's own definition can be
 * tested against it. One company has one value for one fact and period, so a figure can never appear as two numbers.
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

/** What a new fact is usually about. The key keeps one figure from being recorded twice under two names. */
export const FACT_KEY_SUGGESTIONS = [
  { key: 'legal_name', label: 'Legal name', unit: 'none' },
  { key: 'legal_form', label: 'Legal form', unit: 'none' },
  { key: 'registration_date', label: 'Registration date', unit: 'none' },
  { key: 'authorised_signatory', label: 'Authorised signatory', unit: 'none' },
  { key: 'years_in_business', label: 'Years in business', unit: 'years' },
  { key: 'annual_turnover', label: 'Annual turnover', unit: 'PKR' },
  { key: 'similar_contracts', label: 'Similar contracts', unit: 'contracts' },
  { key: 'professional_staff', label: 'Professional staff', unit: 'staff' },
  { key: 'students_assessed', label: 'Students assessed', unit: 'students' }
] as const satisfies readonly { key: string; label: string; unit: FactUnit }[];

export interface FirmFact {
  id: string;
  /** The owner: a claim counts only if this company is a member of the bid. */
  company_id: string;
  fact_key: string;
  label: string;
  value_number: number | null;
  value_text: string | null;
  unit: FactUnit;
  period_start: string | null;
  period_end: string | null;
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
  label: string;
  value_number?: number | null;
  value_text?: string | null;
  unit?: FactUnit;
  period_start?: string | null;
  period_end?: string | null;
  completion?: FactCompletion;
  proof_item_id?: string | null;
  proof_page?: string | null;
}
