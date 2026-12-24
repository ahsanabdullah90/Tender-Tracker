import type { FactCompletion, FactUnit, FirmFact, FirmFactInput } from '../../../../../shared/factTypes';

export interface FactFormState {
  id: string | null;
  company_id: string;
  fact_key: string;
  label: string;
  value: string;
  unit: FactUnit;
  period_start: string;
  period_end: string;
  completion: FactCompletion;
  proof_item_id: string;
  proof_page: string;
}

export const emptyFactForm = (companyId: string): FactFormState => ({
  id: null,
  company_id: companyId,
  fact_key: '',
  label: '',
  value: '',
  unit: 'none',
  period_start: '',
  period_end: '',
  completion: 'not_applicable',
  proof_item_id: '',
  proof_page: ''
});

export const formFromFact = (f: FirmFact): FactFormState => ({
  id: f.id,
  company_id: f.company_id,
  fact_key: f.fact_key,
  label: f.label,
  value: f.value_number != null ? String(f.value_number) : (f.value_text ?? ''),
  unit: f.unit,
  period_start: f.period_start ?? '',
  period_end: f.period_end ?? '',
  completion: f.completion,
  proof_item_id: f.proof_item_id ?? '',
  proof_page: f.proof_page ?? ''
});

/** A plain number (commas allowed) is saved as a number so it can be counted; anything else as words. */
export function bodyFromForm(form: FactFormState): Omit<FirmFactInput, 'company_id'> {
  const raw = form.value.trim();
  const isNumber = /^-?\d[\d,]*(\.\d+)?$/.test(raw);
  return {
    fact_key: form.fact_key || form.label,
    label: form.label,
    value_number: isNumber ? Number(raw.replace(/,/g, '')) : null,
    value_text: isNumber ? null : raw || null,
    unit: form.unit,
    period_start: form.period_start || null,
    period_end: form.period_end || null,
    completion: form.completion,
    proof_item_id: form.proof_item_id || null,
    proof_page: form.proof_page || null
  };
}

export function factValueLabel(fact: FirmFact): string {
  if (fact.value_number == null) return fact.value_text ?? '';
  const n = fact.value_number.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (fact.unit === 'PKR' || fact.unit === 'USD') return `${fact.unit} ${n}`;
  if (fact.unit === 'percent') return `${n}%`;
  return fact.unit === 'none' ? n : `${n} ${fact.unit}`;
}
