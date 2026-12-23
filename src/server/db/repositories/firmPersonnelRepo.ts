import { db, generateRecordId, safeJsonParse } from '../connection.js';
import {
  DEGREE_LEVELS,
  PERSON_AVAILABILITIES,
  type FirmPerson,
  type FirmPersonInput,
  type PersonAvailability,
  type PersonDegree,
  type PersonRole
} from '../../../shared/personnelTypes.js';
import { VISIBLE_COMPANY_IDS_SQL, isCompanyVisible } from './profileCompaniesRepo.js';

/** A profile sees only the people of its own firms and linked JV partners (P-4b). */
const OWN = `company_id IN (${VISIBLE_COMPANY_IDS_SQL})`;

/** Firm Vault personnel database (V2): people and the positions they held. */

interface PersonRow {
  id: string;
  company_id: string;
  full_name: string;
  degrees_json: string | null;
  total_years: number | null;
  languages_json: string | null;
  availability: string;
  cv_item_id: string | null;
  source_card_id: string | null;
  confirmed: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface RoleRow {
  id: string;
  personnel_id: string;
  title: string;
  organization: string | null;
  project: string | null;
  start_date: string | null;
  end_date: string | null;
}

function cleanDegrees(raw: unknown): PersonDegree[] {
  if (!Array.isArray(raw)) return [];
  const out: PersonDegree[] = [];
  for (const d of raw) {
    if (!d || typeof d !== 'object') continue;
    const item = d as Partial<PersonDegree>;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!title) continue;
    const level = DEGREE_LEVELS.find(l => l === item.level) ?? 'none';
    out.push({
      level,
      title: title.slice(0, 160),
      ...(item.institution ? { institution: String(item.institution).trim().slice(0, 160) } : {}),
      ...(typeof item.year === 'number' && Number.isFinite(item.year) ? { year: item.year } : {})
    });
  }
  return out.slice(0, 12);
}

function toPerson(row: PersonRow, roles: PersonRole[]): FirmPerson {
  const languages = safeJsonParse<unknown>(row.languages_json, []);
  return {
    id: row.id,
    company_id: row.company_id,
    full_name: row.full_name,
    degrees: cleanDegrees(safeJsonParse<unknown>(row.degrees_json, [])),
    total_years: row.total_years,
    languages: Array.isArray(languages) ? languages.map(String).filter(Boolean) : [],
    availability: PERSON_AVAILABILITIES.find(a => a === row.availability) ?? 'available',
    cv_item_id: row.cv_item_id,
    source_card_id: row.source_card_id,
    confirmed: row.confirmed === 1 ? 1 : 0,
    notes: row.notes ?? '',
    roles,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function rolesFor(personIds: string[]): Map<string, PersonRole[]> {
  const map = new Map<string, PersonRole[]>();
  if (personIds.length === 0) return map;
  const rows = db
    .prepare(
      `SELECT id, personnel_id, title, organization, project, start_date, end_date FROM firm_personnel_roles
       WHERE personnel_id IN (${personIds.map(() => '?').join(',')}) ORDER BY personnel_id, sort_order, rowid`
    )
    .all(...personIds) as RoleRow[];
  for (const r of rows) {
    const list = map.get(r.personnel_id) ?? [];
    list.push({
      id: r.id,
      personnel_id: r.personnel_id,
      title: r.title,
      organization: r.organization ?? '',
      project: r.project ?? '',
      start_date: r.start_date,
      end_date: r.end_date
    });
    map.set(r.personnel_id, list);
  }
  return map;
}

export function listFirmPersonnel(filters?: { companyIds?: string[]; confirmedOnly?: boolean }): FirmPerson[] {
  const clauses: string[] = [OWN];
  const params: string[] = [];
  if (filters?.companyIds && filters.companyIds.length > 0) {
    clauses.push(`company_id IN (${filters.companyIds.map(() => '?').join(',')})`);
    params.push(...filters.companyIds);
  }
  if (filters?.confirmedOnly) clauses.push('confirmed = 1');
  const rows = db
    .prepare(
      `SELECT * FROM firm_personnel ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY full_name COLLATE NOCASE`
    )
    .all(...params) as PersonRow[];
  const roles = rolesFor(rows.map(r => r.id));
  return rows.map(r => toPerson(r, roles.get(r.id) ?? []));
}

export function getFirmPersonById(id: string): FirmPerson | null {
  const row = db.prepare(`SELECT * FROM firm_personnel WHERE id = ? AND ${OWN}`).get(id) as PersonRow | undefined;
  return row ? toPerson(row, rolesFor([id]).get(id) ?? []) : null;
}

/** Creates or updates a person and replaces their positions in one transaction. */
export function saveFirmPerson(input: FirmPersonInput): FirmPerson {
  const id = input.id && input.id.trim() ? input.id.trim() : generateRecordId('pers');
  const availability: PersonAvailability = PERSON_AVAILABILITIES.find(a => a === input.availability) ?? 'available';
  const stored = db.prepare('SELECT company_id FROM firm_personnel WHERE id = ?').get(id) as
    { company_id: string } | undefined;
  if (!isCompanyVisible(input.company_id) || (stored && !isCompanyVisible(stored.company_id)))
    throw Object.assign(new Error('That company or person belongs to another profile.'), { statusCode: 404 });
  const save = db.transaction(() => {
    db.prepare(
      `INSERT INTO firm_personnel (id, company_id, full_name, degrees_json, total_years, languages_json, availability,
         cv_item_id, source_card_id, confirmed, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET company_id = excluded.company_id, full_name = excluded.full_name,
         degrees_json = excluded.degrees_json, total_years = excluded.total_years,
         languages_json = excluded.languages_json, availability = excluded.availability,
         cv_item_id = excluded.cv_item_id, source_card_id = excluded.source_card_id,
         confirmed = excluded.confirmed, notes = excluded.notes, updated_at = CURRENT_TIMESTAMP`
    ).run(
      id,
      input.company_id,
      input.full_name.trim().slice(0, 160),
      JSON.stringify(cleanDegrees(input.degrees)),
      input.total_years != null && Number.isFinite(input.total_years) ? input.total_years : null,
      JSON.stringify(
        input.languages
          .map(l => l.trim())
          .filter(Boolean)
          .slice(0, 12)
      ),
      availability,
      input.cv_item_id,
      input.source_card_id,
      input.confirmed ? 1 : 0,
      input.notes.trim().slice(0, 2000)
    );
    db.prepare('DELETE FROM firm_personnel_roles WHERE personnel_id = ?').run(id);
    const insertRole = db.prepare(
      `INSERT INTO firm_personnel_roles (id, personnel_id, title, organization, project, start_date, end_date, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    input.roles
      .filter(r => r.title.trim())
      .slice(0, 40)
      .forEach((r, idx) =>
        insertRole.run(
          generateRecordId('prole'),
          id,
          r.title.trim().slice(0, 160),
          (r.organization ?? '').trim().slice(0, 160),
          (r.project ?? '').trim().slice(0, 200),
          r.start_date || null,
          r.end_date || null,
          idx
        )
      );
  });
  save();
  return getFirmPersonById(id) as FirmPerson;
}

export function setFirmPersonConfirmed(id: string, confirmed: boolean): FirmPerson | null {
  db.prepare(`UPDATE firm_personnel SET confirmed = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND ${OWN}`).run(
    confirmed ? 1 : 0,
    id
  );
  return getFirmPersonById(id);
}

export function deleteFirmPerson(id: string): boolean {
  return db.prepare(`DELETE FROM firm_personnel WHERE id = ? AND ${OWN}`).run(id).changes > 0;
}
