import { db, generateRecordId } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import {
  COVERAGE_STATUSES,
  REQUIREMENT_CATEGORIES,
  REQUIREMENT_KINDS,
  type CoverageStatus,
  type RequirementInput,
  type RequirementReading,
  type ScoringKind,
  type TenderRequirement,
  SCORING_KINDS
} from '../../../shared/requirementTypes.js';
import { cleanScoring } from '../../domain/factRegister.js';
import { FACT_UNITS } from '../../../shared/factTypes.js';

/**
 * Requirements and evaluation criteria read from each RFP (S1). The lines are shared by every profile; the operator's
 * status and note for a line are per profile (`tender_requirement_marks`, R-0).
 */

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
  from_earlier: number;
  status_override: string | null;
  note: string | null;
  scoring: string | null;
  bands_json: string;
  score_unit: string | null;
  per_item_marks: number | null;
  per_item_cap: number | null;
  bands_unread_json: string;
  scoring_by_hand: number;
}

export interface RequirementRun extends RequirementReading {
  tender_id: string;
  fingerprint: string;
  model: string;
  extracted_at: string;
}

const SELECT_LINES = `SELECT r.*, m.status_override AS status_override, m.note AS note
  FROM tender_requirements r
  LEFT JOIN tender_requirement_marks m ON m.requirement_id = r.id AND m.profile_id = ?`;

const scoringOf = (value: unknown): ScoringKind | null => SCORING_KINDS.find(s => s === value) ?? null;

function listOf(json: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return []; // Only this module writes the column; a damaged value reads as empty.
  }
}

/** `scoring_by_hand` records what the operator typed, so a later reading can still fill the rest. */
const TYPED_SCORING = 1;
const TYPED_RULES = 2;

/** The five marking-rule columns, in the order `SET_RULES` lists them. */
function ruleColumns(item: RequirementInput) {
  return [
    JSON.stringify(item.bands ?? []),
    item.score_unit ?? null,
    item.per_item_marks ?? null,
    item.per_item_cap ?? null,
    JSON.stringify(item.bands_unread ?? [])
  ] as const;
}

const SET_RULES = 'bands_json = ?, score_unit = ?, per_item_marks = ?, per_item_cap = ?, bands_unread_json = ?';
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
    note: row.note ?? '',
    from_earlier: row.from_earlier === 1,
    scoring: scoringOf(row.scoring),
    bands: cleanScoring({ bands: listOf(row.bands_json) }).bands,
    score_unit: FACT_UNITS.find(u => u === row.score_unit) ?? null,
    per_item_marks: row.per_item_marks,
    per_item_cap: row.per_item_cap,
    bands_unread: listOf(row.bands_unread_json).map(String),
    scoring_by_hand: row.scoring_by_hand > 0
  };
}

/** Lower-case words only, so a repeat of the same line still matches the earlier one. */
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
      source: typeof r.source === 'string' ? r.source.replace(/\s+/g, ' ').trim().slice(0, 160) : '',
      scoring: scoringOf(r.scoring),
      bands: cleanScoring({ bands: r.bands }).bands,
      score_unit: FACT_UNITS.find(u => u === r.score_unit) ?? null,
      per_item_marks: r.per_item_marks ?? null,
      per_item_cap: r.per_item_cap ?? null,
      bands_unread: (r.bands_unread ?? []).slice(0, 12)
    });
  }
  return out;
}

export function listTenderRequirements(tenderId: string, profileId = currentProfileId()): TenderRequirement[] {
  const rows = db
    .prepare(`${SELECT_LINES} WHERE r.tender_id = ? ORDER BY r.sort_order ASC, r.created_at ASC`)
    .all(profileId, tenderId) as RequirementRow[];
  return rows.map(mapRow);
}

export function getTenderRequirement(id: string, profileId = currentProfileId()): TenderRequirement | null {
  const row = db.prepare(`${SELECT_LINES} WHERE r.id = ?`).get(profileId, id) as RequirementRow | undefined;
  return row ? mapRow(row) : null;
}

export function getTenderRequirementRun(tenderId: string): RequirementRun | null {
  const row = db.prepare('SELECT * FROM tender_requirement_runs WHERE tender_id = ?').get(tenderId) as
    (Omit<RequirementRun, 'complete'> & { complete: number }) | undefined;
  return row ? { ...row, complete: row.complete === 1 } : null;
}

const HAS_MARKS = `EXISTS (SELECT 1 FROM tender_requirement_marks m
  WHERE m.requirement_id = ? AND (m.status_override IS NOT NULL OR m.note <> ''))`;

/**
 * Saves a fresh reading of the RFP. A line that is still in the reading keeps its id, so every profile's status and note
 * stay with it. A line the new reading no longer contains is kept (marked "from the earlier reading") when anyone gave
 * it a status or note, or when the reading was incomplete; lines the operator typed always stay. Nothing the operator
 * entered is ever deleted here.
 */
export function replaceTenderRequirements(
  tenderId: string,
  items: RequirementInput[],
  run: { fingerprint: string; model: string } & RequirementReading
): TenderRequirement[] {
  const insert = db.prepare(
    `INSERT INTO tender_requirements
       (id, tender_id, kind, category, text, mandatory, points, source, sort_order, from_earlier)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  );
  const update = db.prepare(
    `UPDATE tender_requirements SET kind = ?, category = ?, text = ?, mandatory = ?, points = ?, source = ?,
       sort_order = ?, from_earlier = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  );
  // What the operator typed is left as it is; everything else follows the reading.
  const setScoring = db.prepare(
    `UPDATE tender_requirements SET scoring = ? WHERE id = ? AND (scoring_by_hand & ${TYPED_SCORING}) = 0`
  );
  const setRules = db.prepare(
    `UPDATE tender_requirements SET ${SET_RULES} WHERE id = ? AND (scoring_by_hand & ${TYPED_RULES}) = 0`
  );
  const updateScoring = (item: RequirementInput, id: string) => {
    setScoring.run(item.scoring ?? null, id);
    setRules.run(...ruleColumns(item), id);
  };
  db.transaction(() => {
    const previous = db
      .prepare('SELECT * FROM tender_requirements WHERE tender_id = ?')
      .all(tenderId) as RequirementRow[];
    const byKey = new Map(previous.map(r => [requirementKey(r.text), r]));
    const matched = new Set<string>();
    let order = 0;
    for (const item of items) {
      const prev = byKey.get(requirementKey(item.text));
      const args = [
        item.kind ?? 'requirement',
        item.category ?? 'other',
        item.text,
        item.mandatory === false ? 0 : 1,
        item.points ?? null,
        item.source ?? ''
      ] as const;
      if (prev && !matched.has(prev.id)) {
        matched.add(prev.id);
        update.run(...args, order++, prev.id);
        updateScoring(item, prev.id);
      } else {
        const newId = generateRecordId('req');
        insert.run(newId, tenderId, ...args, order++);
        updateScoring(item, newId);
      }
    }
    for (const prev of previous) {
      if (matched.has(prev.id)) continue;
      const typedByHand = !prev.source && prev.from_earlier === 0;
      const hasMarks = (db.prepare(`SELECT ${HAS_MARKS} AS yes`).get(prev.id) as { yes: number }).yes === 1;
      if (typedByHand) {
        db.prepare('UPDATE tender_requirements SET sort_order = ? WHERE id = ?').run(order++, prev.id);
      } else if (hasMarks || prev.scoring_by_hand > 0 || !run.complete) {
        db.prepare('UPDATE tender_requirements SET from_earlier = 1, sort_order = ? WHERE id = ?').run(
          order++,
          prev.id
        );
      } else {
        db.prepare('DELETE FROM tender_requirements WHERE id = ?').run(prev.id);
      }
    }
    db.prepare(
      `INSERT INTO tender_requirement_runs
         (tender_id, fingerprint, model, extracted_at, complete, parts_read, parts_total, pages_read, pages_total)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?, ?, ?)
       ON CONFLICT(tender_id) DO UPDATE SET fingerprint = excluded.fingerprint, model = excluded.model,
         extracted_at = CURRENT_TIMESTAMP, complete = excluded.complete, parts_read = excluded.parts_read,
         parts_total = excluded.parts_total, pages_read = excluded.pages_read, pages_total = excluded.pages_total`
    ).run(
      tenderId,
      run.complete ? run.fingerprint : '',
      run.model,
      run.complete ? 1 : 0,
      run.parts_read,
      run.parts_total,
      run.pages_read,
      run.pages_total
    );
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
  if (clean.scoring || clean.bands?.length || clean.per_item_marks != null) setRequirementScoring(id, clean);
  return getTenderRequirement(id);
}

/** The operator's own scoring kind and marking rules for a line. A later reading of the RFP keeps them. */
export function setRequirementScoring(
  id: string,
  change: Partial<
    Pick<RequirementInput, 'scoring' | 'bands' | 'score_unit' | 'per_item_marks' | 'per_item_cap' | 'bands_unread'>
  >
): TenderRequirement | null {
  const current = getTenderRequirement(id);
  if (!current) return null;
  const next: RequirementInput = {
    text: current.text,
    scoring: change.scoring === undefined ? current.scoring : change.scoring,
    bands: change.bands === undefined ? current.bands : cleanScoring({ bands: change.bands }).bands,
    score_unit: change.score_unit === undefined ? current.score_unit : change.score_unit,
    per_item_marks: change.per_item_marks === undefined ? current.per_item_marks : change.per_item_marks,
    per_item_cap: change.per_item_cap === undefined ? current.per_item_cap : change.per_item_cap,
    bands_unread: change.bands_unread === undefined ? current.bands_unread : change.bands_unread
  };
  const row = db.prepare('SELECT scoring_by_hand FROM tender_requirements WHERE id = ?').get(id) as {
    scoring_by_hand: number;
  };
  // Clearing what was typed releases it, so the next reading of the RFP can fill it again.
  let typed = row.scoring_by_hand;
  if (change.scoring !== undefined) typed = (typed & ~TYPED_SCORING) | (next.scoring ? TYPED_SCORING : 0);
  if ([change.bands, change.score_unit, change.per_item_marks, change.per_item_cap].some(c => c !== undefined)) {
    const hasRules = Boolean(next.bands?.length) || next.per_item_marks != null;
    typed = (typed & ~TYPED_RULES) | (hasRules ? TYPED_RULES : 0);
  }
  db.prepare(
    `UPDATE tender_requirements SET scoring = ?, ${SET_RULES}, scoring_by_hand = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(next.scoring ?? null, ...ruleColumns(next), typed, id);
  return getTenderRequirement(id);
}

/** Sets the active profile's status (null clears it back to the computed one) and note for a line. */
export function updateTenderRequirement(
  id: string,
  change: { status_override?: CoverageStatus | null; note?: string },
  profileId = currentProfileId()
): TenderRequirement | null {
  const current = getTenderRequirement(id, profileId);
  if (!current) return null;
  const status = change.status_override === undefined ? current.status_override : change.status_override;
  const note = change.note === undefined ? current.note : change.note.trim().slice(0, 600);
  db.prepare(
    `INSERT INTO tender_requirement_marks (requirement_id, profile_id, status_override, note, updated_at)
     VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(requirement_id, profile_id) DO UPDATE SET status_override = excluded.status_override,
       note = excluded.note, updated_at = CURRENT_TIMESTAMP`
  ).run(id, profileId, status, note);
  return getTenderRequirement(id, profileId);
}

export function deleteTenderRequirement(id: string): boolean {
  return db.prepare('DELETE FROM tender_requirements WHERE id = ?').run(id).changes > 0;
}

/**
 * Folds a duplicate tender's requirement lines into the winner's (P1B-2). A line the winner already has takes over the
 * duplicate's statuses and notes where its own are empty, profile by profile; lines the winner lacks move across (all
 * of them when the winner has none, else only the ones the operator typed or marked); the reading record moves when
 * the winner has none.
 */
export function mergeTenderRequirements(winnerId: string, duplicateId: string): void {
  const lines = (tenderId: string) =>
    db
      .prepare('SELECT * FROM tender_requirements WHERE tender_id = ? ORDER BY sort_order')
      .all(tenderId) as RequirementRow[];
  const winnerLines = lines(winnerId);
  const winnerByKey = new Map(winnerLines.map(r => [requirementKey(r.text), r]));
  let order = winnerLines.reduce((max, r) => Math.max(max, r.sort_order + 1), 0);
  for (const dup of lines(duplicateId)) {
    const twin = winnerByKey.get(requirementKey(dup.text));
    if (twin) {
      db.prepare(
        `INSERT OR IGNORE INTO tender_requirement_marks (requirement_id, profile_id, status_override, note)
         SELECT ?, profile_id, status_override, note FROM tender_requirement_marks WHERE requirement_id = ?`
      ).run(twin.id, dup.id);
      db.prepare(
        `UPDATE tender_requirement_marks SET
           status_override = COALESCE(status_override,
             (SELECT d.status_override FROM tender_requirement_marks d
               WHERE d.requirement_id = ? AND d.profile_id = tender_requirement_marks.profile_id)),
           note = CASE WHEN note = '' THEN COALESCE(
             (SELECT d.note FROM tender_requirement_marks d
               WHERE d.requirement_id = ? AND d.profile_id = tender_requirement_marks.profile_id), '') ELSE note END
         WHERE requirement_id = ?`
      ).run(dup.id, dup.id, twin.id);
      // Carry over what was typed on the duplicate and not on the line that stays.
      const carry = dup.scoring_by_hand & ~twin.scoring_by_hand;
      if (carry) {
        const typed = mapRow(dup);
        setRequirementScoring(twin.id, {
          ...(carry & TYPED_SCORING && { scoring: typed.scoring }),
          ...(carry & TYPED_RULES && {
            bands: typed.bands,
            score_unit: typed.score_unit,
            per_item_marks: typed.per_item_marks,
            per_item_cap: typed.per_item_cap,
            bands_unread: typed.bands_unread
          })
        });
      }
      continue;
    }
    const hasMarks = (db.prepare(`SELECT ${HAS_MARKS} AS yes`).get(dup.id) as { yes: number }).yes === 1;
    if (winnerLines.length === 0 || !dup.source || hasMarks || dup.scoring_by_hand > 0) {
      db.prepare('UPDATE tender_requirements SET tender_id = ?, sort_order = ? WHERE id = ?').run(
        winnerId,
        order++,
        dup.id
      );
    }
  }
  db.prepare('UPDATE OR IGNORE tender_requirement_runs SET tender_id = ? WHERE tender_id = ?').run(
    winnerId,
    duplicateId
  );
}
