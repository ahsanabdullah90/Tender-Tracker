import { db, generateRecordId } from '../connection.js';
import type { FirmProject, FirmProjectInput, FirmProjectRole } from '../../../shared/firmProjects.js';
import { VISIBLE_COMPANY_IDS_SQL, isCompanyVisible } from './profileCompaniesRepo.js';

/** A profile sees only the projects of its own firms and linked JV partners (P-4b). */
const OWN = `company_id IN (${VISIBLE_COMPANY_IDS_SQL})`;

/** The projects register (V1): past projects of the Vault companies, one row per confirmed project. */

/** Raised for an invalid project record (unknown company, bad value or dates, duplicate card) → HTTP 400 / 409. */
export class FirmProjectError extends Error {
  constructor(
    message: string,
    readonly status: number = 400
  ) {
    super(message);
    this.name = 'FirmProjectError';
  }
}

interface FirmProjectRow {
  id: string;
  company_id: string;
  title: string;
  client: string | null;
  funder: string | null;
  sector: string | null;
  province: string | null;
  value_pkr: number | null;
  start_date: string | null;
  end_date: string | null;
  role: FirmProjectRole;
  jv_share_pct: number | null;
  reference_no: string | null;
  description: string | null;
  certificate_item_id: string | null;
  source_card_id: string | null;
  confirmed_at: string;
  created_at: string;
  updated_at: string;
}

const clean = (value: string | null | undefined): string | null => {
  const text = (value ?? '').trim();
  return text ? text : null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validate(input: FirmProjectInput): void {
  if (!clean(input.title)) throw new FirmProjectError('Give the project a title.');
  if (input.value_pkr != null && !(Number.isFinite(input.value_pkr) && input.value_pkr >= 0))
    throw new FirmProjectError('The contract value must be a number of rupees, zero or more.');
  if (input.jv_share_pct != null && !(input.jv_share_pct >= 0 && input.jv_share_pct <= 100))
    throw new FirmProjectError('The JV share must be between 0 and 100.');
  for (const date of [input.start_date, input.end_date]) {
    if (date && !DATE.test(date)) throw new FirmProjectError('Dates must be written as YYYY-MM-DD.');
  }
  if (input.start_date && input.end_date && input.end_date < input.start_date)
    throw new FirmProjectError('The end date is before the start date.');
}

export function listFirmProjects(companyId?: string): FirmProject[] {
  const rows = companyId
    ? db
        .prepare(
          `SELECT * FROM firm_projects WHERE ${OWN} AND company_id = ? ORDER BY COALESCE(end_date, start_date, '') DESC, title`
        )
        .all(companyId)
    : db
        .prepare(`SELECT * FROM firm_projects WHERE ${OWN} ORDER BY COALESCE(end_date, start_date, '') DESC, title`)
        .all();
  return rows as FirmProjectRow[];
}

export function getFirmProjectById(id: string): FirmProject | null {
  return (
    (db.prepare(`SELECT * FROM firm_projects WHERE id = ? AND ${OWN}`).get(id) as FirmProjectRow | undefined) ?? null
  );
}

/** Ids of the project cards that already have a confirmed record, so the suggestions skip them. */
export function listConfirmedSourceCardIds(): Set<string> {
  const rows = db
    .prepare(`SELECT source_card_id FROM firm_projects WHERE source_card_id IS NOT NULL AND ${OWN}`)
    .all() as Array<{
    source_card_id: string;
  }>;
  return new Set(rows.map(r => r.source_card_id));
}

export function createFirmProject(input: FirmProjectInput): FirmProject {
  validate(input);
  if (!isCompanyVisible(input.company_id)) throw new FirmProjectError('That company is not in the Vault.');
  if (input.source_card_id && listConfirmedSourceCardIds().has(input.source_card_id))
    throw new FirmProjectError('That project card already has a confirmed record.', 409);
  const id = generateRecordId('proj');
  try {
    db.prepare(
      `INSERT INTO firm_projects (
         id, company_id, title, client, funder, sector, province, value_pkr, start_date, end_date, role,
         jv_share_pct, reference_no, description, certificate_item_id, source_card_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.company_id,
      input.title.trim(),
      clean(input.client),
      clean(input.funder),
      clean(input.sector),
      clean(input.province),
      input.value_pkr != null ? Math.round(input.value_pkr) : null,
      clean(input.start_date),
      clean(input.end_date),
      input.role ?? 'lead',
      input.jv_share_pct ?? null,
      clean(input.reference_no),
      clean(input.description),
      clean(input.certificate_item_id),
      clean(input.source_card_id)
    );
  } catch (err) {
    // Two confirms of one card at the same moment: the unique index lets only the first through.
    if (/UNIQUE constraint failed: firm_projects\.source_card_id/.test(String((err as Error)?.message)))
      throw new FirmProjectError('That project card already has a confirmed record.', 409);
    throw err;
  }
  return getFirmProjectById(id)!;
}

/** Replaces the editable fields of a record. The company and the source card never change. */
export function updateFirmProject(
  id: string,
  input: Omit<FirmProjectInput, 'company_id' | 'source_card_id'>
): FirmProject | null {
  const existing = getFirmProjectById(id);
  if (!existing) return null;
  validate({ ...input, company_id: existing.company_id });
  db.prepare(
    `UPDATE firm_projects SET
       title = ?, client = ?, funder = ?, sector = ?, province = ?, value_pkr = ?, start_date = ?, end_date = ?,
       role = ?, jv_share_pct = ?, reference_no = ?, description = ?, certificate_item_id = ?,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(
    input.title.trim(),
    clean(input.client),
    clean(input.funder),
    clean(input.sector),
    clean(input.province),
    input.value_pkr != null ? Math.round(input.value_pkr) : null,
    clean(input.start_date),
    clean(input.end_date),
    input.role ?? 'lead',
    input.jv_share_pct ?? null,
    clean(input.reference_no),
    clean(input.description),
    clean(input.certificate_item_id),
    id
  );
  return getFirmProjectById(id);
}

export function deleteFirmProject(id: string): boolean {
  return db.prepare(`DELETE FROM firm_projects WHERE id = ? AND ${OWN}`).run(id).changes > 0;
}
