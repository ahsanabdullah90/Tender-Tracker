import {
  factByStatus,
  factType,
  FACT_TYPES,
  type FactCompletion,
  type FactKey,
  type FirmFact,
  type FirmFactInput
} from '../../../../../shared/factTypes';

export interface FactFormState {
  id: string | null;
  company_id: string;
  fact_key: FactKey;
  value: string;
  period_year: string;
  period_start: string;
  completion: FactCompletion;
  proof_item_id: string;
  proof_page: string;
}

export const emptyFactForm = (companyId: string): FactFormState => ({
  id: null,
  company_id: companyId,
  fact_key: FACT_TYPES[0].key,
  value: '',
  period_year: '',
  period_start: '',
  completion: 'not_applicable',
  proof_item_id: '',
  proof_page: ''
});

export const formFromFact = (f: FirmFact): FactFormState => ({
  id: f.id,
  company_id: f.company_id,
  fact_key: f.fact_key,
  value: f.value_number != null ? String(f.value_number) : (f.value_text ?? ''),
  period_year: f.period_year != null ? String(f.period_year) : '',
  period_start: f.period_start ?? '',
  completion: f.completion,
  proof_item_id: f.proof_item_id ?? '',
  proof_page: f.proof_page ?? ''
});

/** The server reads "60 million" for a number fact, so the value is sent as typed. */
export function bodyFromForm(form: FactFormState): Omit<FirmFactInput, 'company_id'> {
  const yearly = factType(form.fact_key)?.kind === 'yearly';
  return {
    fact_key: form.fact_key,
    value_text: form.value.trim() || null,
    period_year: yearly && form.period_year ? Number(form.period_year) : null,
    period_start: yearly ? form.period_start || null : null,
    completion: factByStatus(form.fact_key) ? form.completion : 'not_applicable',
    proof_item_id: form.proof_item_id || null,
    proof_page: form.proof_page || null
  };
}

export function factValueLabel(fact: FirmFact): string {
  if (fact.value_number == null) return fact.value_text ?? '';
  const n = fact.value_number.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return fact.unit === 'none' ? n : `${n} ${fact.unit}`;
}
