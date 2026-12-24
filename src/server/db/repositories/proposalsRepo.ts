import { db, generateRecordId, safeJsonParse } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import { ownRowSql } from './profileOwnedSql.js';
import { fromStoredPath, toStoredPath } from '../../domain/paths.js';
import type {
  ProposalDraft,
  ProposalOutlineSection,
  ProposalPackType,
  ProposalSnapshot,
  RfpFormFidelity,
  RfpFormStatus,
  RfpPrescribedForm
} from '../../../shared/types.js';
import type { ProposalDraftRow } from '../rowTypes.js';

// Drafts, snapshots and RFP forms belong to one profile (CI-A): two profiles keep their own for the same tender.
const OWN = ownRowSql();

// ---------------------------------------------------------------------------
// RFP Prescribed Forms Inventory
// ---------------------------------------------------------------------------

export function listRfpForms(tenderId: string): RfpPrescribedForm[] {
  return db
    .prepare(`SELECT * FROM rfp_forms WHERE tender_id = ? AND ${OWN} ORDER BY form_code ASC, created_at ASC`)
    .all(tenderId) as RfpPrescribedForm[];
}

export function replaceRfpFormsForTender(
  tenderId: string,
  forms: Array<{
    form_code: string;
    title: string;
    source_doc: string;
    page_range: string;
    target_pack: ProposalPackType;
    fidelity: RfpFormFidelity;
    status?: RfpFormStatus;
    raw_excerpt?: string | null;
  }>
): RfpPrescribedForm[] {
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM rfp_forms WHERE tender_id = ? AND ${OWN}`).run(tenderId);
    const ins = db.prepare(`
      INSERT INTO rfp_forms (
        id, tender_id, form_code, title, source_doc, page_range, target_pack, fidelity, status, raw_excerpt, profile_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const f of forms) {
      ins.run(
        generateRecordId('frm'),
        tenderId,
        f.form_code,
        f.title,
        f.source_doc,
        f.page_range,
        f.target_pack,
        f.fidelity,
        f.status || (f.fidelity === 'manual' ? 'manual' : 'include'),
        f.raw_excerpt ?? null,
        currentProfileId()
      );
    }
  });
  tx();
  return listRfpForms(tenderId);
}

export function updateRfpFormStatus(formId: string, status: RfpFormStatus): RfpPrescribedForm | null {
  const res = db
    .prepare(`UPDATE rfp_forms SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND ${OWN}`)
    .run(status, formId);
  if (res.changes === 0) return null;
  return (
    (db.prepare(`SELECT * FROM rfp_forms WHERE id = ? AND ${OWN}`).get(formId) as RfpPrescribedForm | undefined) ?? null
  );
}

// ---------------------------------------------------------------------------
// Proposal Drafts & Immutable Versioning
// ---------------------------------------------------------------------------

function parseDraftRow(row: ProposalDraftRow): ProposalDraft {
  const outline_json: ProposalOutlineSection[] | null =
    typeof row.outline_json === 'string' && row.outline_json.trim()
      ? safeJsonParse<ProposalOutlineSection[] | null>(row.outline_json, null)
      : null;
  return {
    ...row,
    outline_json,
    docx_path: fromStoredPath(row.docx_path),
    working_docx_path: fromStoredPath(row.working_docx_path),
    xlsx_path: fromStoredPath(row.xlsx_path)
  };
}

export function listProposalDrafts(tenderId: string): ProposalDraft[] {
  const rows = db
    .prepare(
      `SELECT * FROM proposal_drafts WHERE tender_id = ? AND ${OWN} ORDER BY pack_type ASC, version DESC, created_at DESC`
    )
    .all(tenderId) as ProposalDraftRow[];
  return rows.map(parseDraftRow);
}

/** Saved draft documents per tender, for the Proposal Studio list badges. */
export function countProposalDraftsByTender(): Record<string, number> {
  const rows = db
    .prepare(`SELECT tender_id, COUNT(*) AS c FROM proposal_drafts WHERE ${OWN} GROUP BY tender_id`)
    .all() as {
    tender_id: string;
    c: number;
  }[];
  return Object.fromEntries(rows.map(r => [r.tender_id, r.c]));
}

export function getProposalDraftById(id: string): ProposalDraft | null {
  const row = db.prepare(`SELECT * FROM proposal_drafts WHERE id = ? AND ${OWN}`).get(id) as
    ProposalDraftRow | undefined;
  return row ? parseDraftRow(row) : null;
}

export function getNextDraftVersion(tenderId: string, packType: ProposalPackType): number {
  const row = db
    .prepare(`SELECT MAX(version) as maxVer FROM proposal_drafts WHERE tender_id = ? AND pack_type = ? AND ${OWN}`)
    .get(tenderId, packType) as { maxVer: number | null } | undefined;
  return (row?.maxVer ?? 0) + 1;
}

export function createProposalDraft(input: {
  tender_id: string;
  pack_type: ProposalPackType;
  title: string;
  version: number;
  status?: 'draft' | 'approved' | 'submitted';
  content_markdown: string;
  outline_json?: ProposalOutlineSection[] | null;
  outline_approved?: number;
  docx_path?: string | null;
  working_docx_path?: string | null;
  xlsx_path?: string | null;
  sha256?: string | null;
}): ProposalDraft {
  const id = generateRecordId('drf');
  db.prepare(
    `
    INSERT INTO proposal_drafts (
      id, tender_id, pack_type, title, version, status, content_markdown, outline_json,
      outline_approved, docx_path, working_docx_path, xlsx_path, sha256, is_stale, profile_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `
  ).run(
    id,
    input.tender_id,
    input.pack_type,
    input.title.trim(),
    input.version,
    input.status || 'draft',
    input.content_markdown,
    input.outline_json ? JSON.stringify(input.outline_json) : null,
    input.outline_approved ?? 1,
    toStoredPath(input.docx_path),
    toStoredPath(input.working_docx_path),
    toStoredPath(input.xlsx_path),
    input.sha256 ?? null,
    currentProfileId()
  );
  return getProposalDraftById(id)!;
}

export function updateProposalDraft(
  id: string,
  updates: Partial<
    Pick<
      ProposalDraft,
      | 'title'
      | 'status'
      | 'content_markdown'
      | 'outline_json'
      | 'outline_approved'
      | 'docx_path'
      | 'working_docx_path'
      | 'xlsx_path'
      | 'sha256'
      | 'is_stale'
      | 'stale_reason'
    >
  >
): ProposalDraft | null {
  const existing = getProposalDraftById(id);
  if (!existing) return null;
  if (existing.status === 'submitted') {
    throw new Error('Cannot modify a submitted proposal draft');
  }

  db.prepare(
    `
    UPDATE proposal_drafts
    SET title = ?,
        status = ?,
        content_markdown = ?,
        outline_json = ?,
        outline_approved = ?,
        docx_path = ?,
        working_docx_path = ?,
        xlsx_path = ?,
        sha256 = ?,
        is_stale = ?,
        stale_reason = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND ${OWN}
  `
  ).run(
    updates.title ?? existing.title,
    updates.status ?? existing.status,
    updates.content_markdown ?? existing.content_markdown,
    updates.outline_json !== undefined
      ? updates.outline_json
        ? JSON.stringify(updates.outline_json)
        : null
      : existing.outline_json
        ? JSON.stringify(existing.outline_json)
        : null,
    updates.outline_approved ?? existing.outline_approved,
    toStoredPath(updates.docx_path !== undefined ? updates.docx_path : existing.docx_path),
    toStoredPath(updates.working_docx_path !== undefined ? updates.working_docx_path : existing.working_docx_path),
    toStoredPath(updates.xlsx_path !== undefined ? updates.xlsx_path : existing.xlsx_path),
    updates.sha256 !== undefined ? updates.sha256 : (existing.sha256 ?? null),
    updates.is_stale ?? existing.is_stale,
    updates.stale_reason !== undefined ? updates.stale_reason : (existing.stale_reason ?? null),
    id
  );
  return getProposalDraftById(id);
}

/** A change to the tender itself (a corrigendum, a re-read) makes every profile's drafts for it stale, not only the active one's. */
export function markProposalDraftsStale(tenderId: string, reason: string): number {
  const res = db
    .prepare(
      "UPDATE proposal_drafts SET is_stale = 1, stale_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE tender_id = ? AND status != 'submitted'"
    )
    .run(reason, tenderId);
  return res.changes;
}

/** Removes one draft row (its files are handled by the caller first). Returns true when a row was deleted. */
export function deleteProposalDraft(id: string): boolean {
  return db.prepare(`DELETE FROM proposal_drafts WHERE id = ? AND ${OWN}`).run(id).changes > 0;
}

// ---------------------------------------------------------------------------
// Frozen Submitted Snapshots
// ---------------------------------------------------------------------------

export function listProposalSnapshots(tenderId: string): ProposalSnapshot[] {
  const rows = db
    .prepare(
      `SELECT id, tender_id, submitted_at, files_json FROM proposal_snapshots WHERE tender_id = ? AND ${OWN} ORDER BY submitted_at DESC`
    )
    .all(tenderId) as Array<{ id: string; tender_id: string; submitted_at: string; files_json: string }>;
  return rows.map(r => {
    const files = safeJsonParse<ProposalSnapshot['files']>(r.files_json, []);
    return {
      id: r.id,
      tender_id: r.tender_id,
      submitted_at: r.submitted_at,
      files
    };
  });
}

export function createProposalSnapshot(tenderId: string, files: ProposalSnapshot['files']): ProposalSnapshot {
  const id = generateRecordId('snap');
  const tx = db.transaction(() => {
    db.prepare('INSERT INTO proposal_snapshots (id, tender_id, files_json, profile_id) VALUES (?, ?, ?, ?)').run(
      id,
      tenderId,
      JSON.stringify(files),
      currentProfileId()
    );
    db.prepare(
      `UPDATE proposal_drafts SET status = 'submitted', updated_at = CURRENT_TIMESTAMP WHERE tender_id = ? AND ${OWN}`
    ).run(tenderId);
  });
  tx();
  return listProposalSnapshots(tenderId).find(s => s.id === id)!;
}
