import { db, generateRecordId } from '../connection.js';
import {
  COVERAGE_STATUSES,
  REQUIREMENT_CATEGORIES,
  REQUIREMENT_KINDS,
  type CoverageStatus,
  type RequirementInput,
  type TenderRequirement
} from '../../../shared/requirementTypes.js';

/** Requirements and evaluation criteria read from each RFP (S1), plus the operator's status edits. */

interface RequirementRow {
  id: string;
  tender_id: string;
  kind: string;
  category: string;
  text: string;
  mandatory: number;
  points: number | null;
  source: string;
  sort_order: number;
  status_override: string | null;
  note: string;
}

export interface RequirementRun {
  tender_id: string;
  fingerprint: string;
  model: string;
  extracted_at: string;
}

function mapRow(row: RequirementRow): TenderRequirement {
  return {
    id: row.id,
    tender_id: row.tender_id,
    kind: REQUIREMENT_KINDS.find(k => k === row.kind) ?? 'requirement',
    category: REQUIREMENT_CATEGORIES.find(c => c === row.category) ?? 'other',
    text: row.text,
    mandatory: row.mandatory === 1,
    points: row.points,
    source: row.source,
    sort_order: row.sort_order,
    status_override: COVERAGE_STATUSES.find(s => s === row.status_override) ?? null,
    note: row.note
  };
}

/** Lower-case words only, so a reworded repeat of the same line still matches the earlier one. */
export function requirementKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Cleans untrusted requirement data (from the AI or the browser) into safe inputs. */
export function cleanRequirementInputs(raw: unknown, limit = 300): RequirementInput[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RequirementInput[] = [];
  for (const item of raw) {
    if (out.length >= limit) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Partial<RequirementInput>;
    const text = typeof r.text === 'string' ? r.text.replace(/\s+/g, ' ').trim().slice(0, 600) : '';
    const key = requirementKey(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const points = typeof r.points === 'number' && Number.isFinite(r.points) && r.points >= 0 ? r.points : null;
    out.push({
      text,
      kind: REQUIREMENT_KINDS.find(k => k === r.kind) ?? (points != null ? 'criterion' : 'requirement'),
      category: REQUIREMENT_CATEGORIES.find(c => c === r.category) ?? 'other',
      mandatory: r.mandatory !== false,
      points: points != null ? Math.min(1000, points) : null,
      source: typeof r.source === 'string' ? r.source.replace(/\s+/g, ' ').trim().slice(0, 160) : ''
    });
  }
  return out;
}

export function listTenderRequirements(tenderId: string): TenderRequirement[] {
  const rows = db
    .prepare('SELECT * FROM tender_requirements WHERE tender_id = ? ORDER BY sort_order ASC, created_at ASC')
    .all(tenderId) as RequirementRow[];
  return rows.map(mapRow);
}

export function getTenderRequirementRun(tenderId: string): RequirementRun | null {
  const row = db.prepare('SELECT * FROM tender_requirement_runs WHERE tender_id = ?').get(tenderId) as
    RequirementRun | undefined;
  return row ?? null;
}

/**
 * Replaces the tender's requirements with a fresh reading of the RFP. A line the operator already gave a status or a
 * note keeps both when the new reading still contains it, and lines the operator added by hand (no source) stay.
 */
export function replaceTenderRequirements(
  tenderId: string,
  items: RequirementInput[],
  run: { fingerprint: string; model: string }
): TenderRequirement[] {
  const insert = db.prepare(
    `INSERT INTO tender_requirements
       (id, tender_id, kind, category, text, mandatory, points, source, sort_order, status_override, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  db.transaction(() => {
    const previous = listTenderRequirements(tenderId);
    const kept = new Map(
      previous
        .filter(r => r.status_override || r.note)
        .map(r => [requirementKey(r.text), { status: r.status_override, note: r.note }])
    );
    const manual = previous.filter(r => !r.source);
    db.prepare('DELETE FROM tender_requirements WHERE tender_id = ?').run(tenderId);
    let order = 0;
    for (const item of items) {
      const carry = kept.get(requirementKey(item.text));
      insert.run(
        generateRecordId('req'),
        tenderId,
        item.kind ?? 'requirement',
        item.category ?? 'other',
        item.text,
        item.mandatory === false ? 0 : 1,
        item.points ?? null,
        item.source ?? '',
        order++,
        carry?.status ?? null,
        carry?.note ?? ''
      );
    }
    for (const m of manual) {
      if (items.some(i => requirementKey(i.text) === requirementKey(m.text))) continue;
      insert.run(
        m.id,
        tenderId,
        m.kind,
        m.category,
        m.text,
        m.mandatory ? 1 : 0,
        m.points,
        '',
        order++,
        m.status_override,
        m.note
      );
    }
    db.prepare(
      `INSERT INTO tender_requirement_runs (tender_id, fingerprint, model, extracted_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(tender_id) DO UPDATE SET fingerprint = excluded.fingerprint, model = excluded.model,
         extracted_at = CURRENT_TIMESTAMP`
    ).run(tenderId, run.fingerprint, run.model);
  })();
  return listTenderRequirements(tenderId);
}

/** Adds a line the operator typed (kept across re-reads of the RFP because it has no source). */
export function addTenderRequirement(tenderId: string, input: RequirementInput): TenderRequirement | null {
  const [clean] = cleanRequirementInputs([{ ...input, source: '' }]);
  if (!clean) return null;
  const id = generateRecordId('req');
  const next = db
    .prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM tender_requirements WHERE tender_id = ?')
    .get(tenderId) as { n: number };
  db.prepare(
    `INSERT INTO tender_requirements (id, tender_id, kind, category, text, mandatory, points, source, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)`
  ).run(
    id,
    tenderId,
    clean.kind ?? 'requirement',
    clean.category ?? 'other',
    clean.text,
    clean.mandatory === false ? 0 : 1,
    clean.points ?? null,
    next.n
  );
  return getTenderRequirement(id);
}

export function getTenderRequirement(id: string): TenderRequirement | null {
  const row = db.prepare('SELECT * FROM tender_requirements WHERE id = ?').get(id) as RequirementRow | undefined;
  return row ? mapRow(row) : null;
}

/** Sets the operator's status (null clears it back to the computed one) and note. */
export function updateTenderRequirement(
  id: string,
  change: { status_override?: CoverageStatus | null; note?: string }
): TenderRequirement | null {
  const current = getTenderRequirement(id);
  if (!current) return null;
  const status = change.status_override === undefined ? current.status_override : change.status_override;
  const note = change.note === undefined ? current.note : change.note.trim().slice(0, 600);
  db.prepare(
    'UPDATE tender_requirements SET status_override = ?, note = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).run(status, note, id);
  return getTenderRequirement(id);
}

export function deleteTenderRequirement(id: string): boolean {
  return db.prepare('DELETE FROM tender_requirements WHERE id = ?').run(id).changes > 0;
}
