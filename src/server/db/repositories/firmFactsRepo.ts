import { db, generateRecordId } from '../connection.js';
import { factKey, factValueText } from '../../domain/factRegister.js';
import {
  FACT_COMPLETIONS,
  FACT_UNITS,
  type FirmFact,
  type FirmFactInput,
  type FactCompletion,
  type FactUnit
} from '../../../shared/factTypes.js';
import { VISIBLE_COMPANY_IDS_SQL, isCompanyVisible } from './profileCompaniesRepo.js';

/**
 * The fact register (EX-1a). A profile sees only the facts of its own firms and linked JV partners. One company has one
 * value per fact, unit and period: a second value for the same one is refused, so a figure cannot be two numbers.
 */

const OWN = `f.company_id IN (${VISIBLE_COMPANY_IDS_SQL})`;
const SELECT_FACTS = `SELECT f.*, i.title AS proof_title FROM firm_facts f
  LEFT JOIN knowledge_base_items i ON i.id = f.proof_item_id`;

/** Raised for an invalid fact (400), a fact that already has another value (409) or one that is not visible (404). */
export class FirmFactError extends Error {
  constructor(
    message: string,
    readonly status: number = 400
  ) {
    super(message);
    this.name = 'FirmFactError';
  }
}

type FactRow = FirmFact;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const clean = (value: string | null | undefined, max = 500): string | null => {
  const text = (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  return text ? text : null;
};

interface FactValues {
  company_id: string;
  fact_key: string;
  label: string;
  value_number: number | null;
  value_text: string | null;
  unit: FactUnit;
  period_start: string | null;
  period_end: string | null;
  completion: FactCompletion;
  proof_item_id: string | null;
  proof_page: string | null;
}

function values(input: FirmFactInput): FactValues {
  if (!isCompanyVisible(input.company_id)) throw new FirmFactError('Company not found', 404);
  const key = factKey(input.fact_key || input.label || '');
  const label = clean(input.label, 160);
  if (!key || !label) throw new FirmFactError('Name the fact.');
  const value_number = input.value_number ?? null;
  const value_text = clean(input.value_text);
  if (value_number == null && value_text == null) throw new FirmFactError('Give the fact a value.');
  if (value_number != null && value_text != null)
    throw new FirmFactError('Give a number or words, not both, so the value cannot disagree with itself.');
  if (value_number != null && !Number.isFinite(value_number)) throw new FirmFactError('The value must be a number.');
  const period_start = clean(input.period_start, 10);
  const period_end = clean(input.period_end, 10);
  for (const date of [period_start, period_end]) {
    if (date && !DATE.test(date)) throw new FirmFactError('Dates must be written as YYYY-MM-DD.');
  }
  if (period_start && period_end && period_end < period_start)
    throw new FirmFactError('The period ends before it starts.');
  const unit = FACT_UNITS.find(u => u === (input.unit ?? 'none'));
  if (!unit) throw new FirmFactError('Unknown unit.');
  const completion = FACT_COMPLETIONS.find(c => c === (input.completion ?? 'not_applicable'));
  if (!completion) throw new FirmFactError('Unknown completion status.');
  const proof_item_id = clean(input.proof_item_id, 80);
  if (proof_item_id) {
    // The proof must be a file of the same company: a claim counts only with its owner's own proof (L3).
    const item = db.prepare('SELECT company_id FROM knowledge_base_items WHERE id = ?').get(proof_item_id) as
      { company_id: string } | undefined;
    if (!item || item.company_id !== input.company_id)
      throw new FirmFactError("The proof file must be one of this company's own Vault files.");
  }
  return {
    company_id: input.company_id,
    fact_key: key,
    label,
    value_number,
    value_text,
    unit,
    period_start,
    period_end,
    completion,
    proof_item_id,
    proof_page: proof_item_id ? clean(input.proof_page, 40) : null
  };
}

function conflictFor(v: FactValues, ownId: string | null): void {
  const other = db
    .prepare(
      `${SELECT_FACTS} WHERE f.company_id = ? AND f.fact_key = ? AND f.unit = ?
         AND COALESCE(f.period_start, '') = ? AND COALESCE(f.period_end, '') = ? AND f.id IS NOT ?`
    )
    .get(v.company_id, v.fact_key, v.unit, v.period_start ?? '', v.period_end ?? '', ownId) as FactRow | undefined;
  if (other) {
    throw new FirmFactError(
      `"${other.label}" is already recorded for this company and period as ${factValueText(other)}. Edit that fact instead.`,
      409
    );
  }
}

export function listFirmFacts(companyId?: string): FirmFact[] {
  const order = 'ORDER BY f.fact_key, f.period_end DESC, f.period_start DESC';
  const rows = companyId
    ? db.prepare(`${SELECT_FACTS} WHERE ${OWN} AND f.company_id = ? ${order}`).all(companyId)
    : db.prepare(`${SELECT_FACTS} WHERE ${OWN} ${order}`).all();
  return rows as FactRow[];
}

export function getFirmFact(id: string): FirmFact | null {
  const row = db.prepare(`${SELECT_FACTS} WHERE ${OWN} AND f.id = ?`).get(id) as FactRow | undefined;
  return row ?? null;
}

export function createFirmFact(input: FirmFactInput): FirmFact {
  const v = values(input);
  conflictFor(v, null);
  const id = generateRecordId('fact');
  db.prepare(
    `INSERT INTO firm_facts (id, company_id, fact_key, label, value_number, value_text, unit, period_start, period_end,
       completion, proof_item_id, proof_page)
     VALUES (@id, @company_id, @fact_key, @label, @value_number, @value_text, @unit, @period_start, @period_end,
       @completion, @proof_item_id, @proof_page)`
  ).run({ id, ...v });
  return getFirmFact(id) as FirmFact;
}

/** Replaces the fact's fields. The owner company never changes: record a new fact for another company. */
export function updateFirmFact(id: string, input: Omit<FirmFactInput, 'company_id'>): FirmFact {
  const current = getFirmFact(id);
  if (!current) throw new FirmFactError('Fact not found', 404);
  const v = values({ ...input, company_id: current.company_id });
  conflictFor(v, id);
  db.prepare(
    `UPDATE firm_facts SET fact_key = @fact_key, label = @label, value_number = @value_number, value_text = @value_text,
       unit = @unit, period_start = @period_start, period_end = @period_end, completion = @completion,
       proof_item_id = @proof_item_id, proof_page = @proof_page, confirmed_at = CURRENT_TIMESTAMP,
       updated_at = CURRENT_TIMESTAMP WHERE id = @id`
  ).run({ id, ...v });
  return getFirmFact(id) as FirmFact;
}

export function deleteFirmFact(id: string): boolean {
  if (!getFirmFact(id)) return false;
  db.prepare('DELETE FROM firm_facts WHERE id = ?').run(id);
  return true;
}
