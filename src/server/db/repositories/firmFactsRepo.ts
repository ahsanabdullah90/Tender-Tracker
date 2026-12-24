import { db, generateRecordId } from '../connection.js';
import { factValueText, isCalendarDate, pointsElsewhere } from '../../domain/factRegister.js';
import { parseAmount, unitsIn } from '../../../shared/bandLines.js';
import {
  FACT_COMPLETIONS,
  factByStatus,
  factType,
  type FirmFact,
  type FirmFactInput,
  type FactCompletion,
  type FactKey,
  type FactUnit,
  type ProvenProjectCount
} from '../../../shared/factTypes.js';
import { VISIBLE_COMPANY_IDS_SQL, isCompanyVisible } from './profileCompaniesRepo.js';

/**
 * The fact register (EX-1a). A profile sees only the facts of its own firms and linked JV partners. One company has one
 * value per fact and year (completed and ongoing apart for work delivered): a second value is refused, so a figure
 * cannot be two numbers. The legal
 * name, turnover and signatory are not here: the company record is their only home.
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

type FactRow = Omit<FirmFact, 'label'>;

const mapRow = (row: FactRow): FirmFact => ({ ...row, label: factType(row.fact_key)?.label ?? row.fact_key });

const clean = (value: string | null | undefined, max = 500): string | null => {
  const text = (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  return text ? text : null;
};

interface FactValues {
  company_id: string;
  fact_key: FactKey;
  value_number: number | null;
  value_text: string | null;
  unit: FactUnit;
  period_year: number | null;
  period_start: string | null;
  completion: FactCompletion;
  proof_item_id: string | null;
  proof_page: string | null;
}

function valueOf(input: FirmFactInput, type: NonNullable<ReturnType<typeof factType>>) {
  let value_number = input.value_number ?? null;
  let value_text = clean(input.value_text);
  if (value_number != null && value_text != null)
    throw new FirmFactError('Give a number or words, not both, so the value cannot disagree with itself.');
  if (type.input === 'number' && value_text != null) {
    // "60 million" is a number; words that are not one would never be counted.
    const other = unitsIn(value_text).find(u => u !== type.unit);
    if (other) throw new FirmFactError(`${type.label} is counted in ${type.unit}, not ${other}.`);
    value_number = parseAmount(value_text);
    if (value_number == null) throw new FirmFactError(`${type.label} needs a number.`);
    value_text = null;
  }
  if (value_number == null && value_text == null) throw new FirmFactError('Give the fact a value.');
  if (value_number != null && (!Number.isFinite(value_number) || type.input !== 'number'))
    throw new FirmFactError(type.input === 'number' ? 'The value must be a number.' : `Write ${type.label} in words.`);
  if (value_number != null && value_number < 0) throw new FirmFactError(`${type.label} cannot be negative.`);
  if (value_text != null && pointsElsewhere(value_text))
    throw new FirmFactError('State the fact itself, not where to find it (such as "see annex").');
  if (value_text != null && type.input === 'date' && !isCalendarDate(value_text))
    throw new FirmFactError('Write the date as YYYY-MM-DD.');
  return { value_number, value_text };
}

function periodOf(input: FirmFactInput, type: NonNullable<ReturnType<typeof factType>>) {
  if (type.kind === 'identity') {
    return { period_year: null, period_start: null, completion: 'not_applicable' as const };
  }
  const period_year = input.period_year ?? null;
  if (period_year == null || !Number.isInteger(period_year) || period_year < 1900 || period_year > 2200)
    throw new FirmFactError('Give the year the figure is for.');
  const period_start = clean(input.period_start, 10);
  if (period_start && !isCalendarDate(period_start)) throw new FirmFactError('Write the start date as YYYY-MM-DD.');
  if (period_start && Number(period_start.slice(0, 4)) > period_year)
    throw new FirmFactError('The period starts after the year it is for.');
  // One staff count a year, whatever status is sent; only work delivered is split into completed and ongoing (G-1).
  if (!factByStatus(type.key)) return { period_year, period_start, completion: 'not_applicable' as const };
  const completion = FACT_COMPLETIONS.find(c => c === input.completion);
  if (!completion || completion === 'not_applicable')
    throw new FirmFactError('Say whether this work is completed or ongoing.');
  return { period_year, period_start, completion };
}

function values(input: FirmFactInput): FactValues {
  if (!isCompanyVisible(input.company_id)) throw new FirmFactError('Company not found', 404);
  const type = factType(input.fact_key);
  if (!type) throw new FirmFactError('Choose a fact from the list.');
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
    fact_key: type.key,
    unit: type.unit,
    ...valueOf(input, type),
    ...periodOf(input, type),
    proof_item_id,
    proof_page: proof_item_id ? clean(input.proof_page, 40) : null
  };
}

function conflictFor(v: FactValues, ownId: string | null): void {
  const other = db
    .prepare(
      `${SELECT_FACTS} WHERE f.company_id = ? AND f.fact_key = ? AND COALESCE(f.period_year, 0) = ?
         AND f.completion = ? AND f.id IS NOT ?`
    )
    .get(v.company_id, v.fact_key, v.period_year ?? 0, v.completion, ownId) as FactRow | undefined;
  if (other) {
    const year = other.period_year != null ? ` for ${other.period_year}` : '';
    throw new FirmFactError(
      `${factType(v.fact_key)?.label} is already recorded for this company${year} as ${factValueText(other)}. Edit that fact instead.`,
      409
    );
  }
}

export function listFirmFacts(companyId?: string): FirmFact[] {
  const order = 'ORDER BY f.fact_key, f.period_year DESC, f.completion';
  const rows = companyId
    ? db.prepare(`${SELECT_FACTS} WHERE ${OWN} AND f.company_id = ? ${order}`).all(companyId)
    : db.prepare(`${SELECT_FACTS} WHERE ${OWN} ${order}`).all();
  return (rows as FactRow[]).map(mapRow);
}

export function getFirmFact(id: string): FirmFact | null {
  const row = db.prepare(`${SELECT_FACTS} WHERE ${OWN} AND f.id = ?`).get(id) as FactRow | undefined;
  return row ? mapRow(row) : null;
}

export function createFirmFact(input: FirmFactInput): FirmFact {
  const v = values(input);
  conflictFor(v, null);
  const id = generateRecordId('fact');
  db.prepare(
    `INSERT INTO firm_facts (id, company_id, fact_key, value_number, value_text, unit, period_year, period_start,
       completion, proof_item_id, proof_page)
     VALUES (@id, @company_id, @fact_key, @value_number, @value_text, @unit, @period_year, @period_start,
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
    `UPDATE firm_facts SET fact_key = @fact_key, value_number = @value_number, value_text = @value_text,
       unit = @unit, period_year = @period_year, period_start = @period_start, completion = @completion,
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

/** Similar contracts are counted from the projects register, with proof, never typed (EX-1b reads this). */
export function countProvenProjects(companyId?: string): ProvenProjectCount[] {
  const rows = db
    .prepare(
      `SELECT company_id, COUNT(certificate_item_id) AS with_certificate, COUNT(*) AS total FROM firm_projects f
       WHERE ${OWN} AND (? IS NULL OR f.company_id = ?) GROUP BY company_id ORDER BY company_id`
    )
    .all(companyId ?? null, companyId ?? null);
  return rows as ProvenProjectCount[];
}
