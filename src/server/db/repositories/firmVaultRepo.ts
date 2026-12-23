import fs from 'fs';
import path from 'path';
import { db, FIRM_VAULT_DIR, generateRecordId, safeJsonParse } from '../connection.js';
import { resolveSafeSubdir } from '../../domain/fileUtils.js';
import { fromStoredPath, toStoredPath } from '../../domain/paths.js';
import type {
  CompanyProfile,
  CompanyRegistration,
  CustomRegistrationType,
  KnowledgeBaseItem,
  KnowledgeCard,
  KnowledgeCardType,
  VaultDocumentKind
} from '../../../shared/types.js';
import {
  customRegistrationKey,
  hydrateRegistrationsFromLegacy,
  normalizeEntityType,
  normalizeFirmRole,
  syncLegacyColumnsFromRegistrations
} from '../../domain/vaultReadiness.js';
import { reportIgnoredError } from '../../../shared/errors.js';
import type { KnowledgeCardRow, SqlValue } from '../rowTypes.js';
import { currentProfileId } from '../profileContext.js';
import {
  VISIBLE_COMPANY_IDS_SQL,
  clearCompanyLinks,
  isCompanyVisible,
  linkCompanyToProfile,
  refuseOwnFirmWhileShared,
  unlinkCompanyFromProfile
} from './profileCompaniesRepo.js';

/** Vault records follow their company, so each profile sees only the records of its own firms and linked partners (P-4b). */
const OWN = `company_id IN (${VISIBLE_COMPANY_IDS_SQL})`;

// ---------------------------------------------------------------------------
// Companies Registry
// ---------------------------------------------------------------------------

interface CompanyRow extends Omit<CompanyProfile, 'firm_role' | 'entity_type' | 'registrations'> {
  firm_role?: string | null;
  entity_type?: string | null;
  registrations_json?: string | null;
}

const CUSTOM_REG_TYPES_KEY = 'vault_custom_reg_types';

export function getCustomRegistrationTypes(): CustomRegistrationType[] {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(CUSTOM_REG_TYPES_KEY) as
    { value: string | null } | undefined;
  const parsed = safeJsonParse<CustomRegistrationType[]>(row?.value, []);
  return Array.isArray(parsed) ? parsed.filter(t => t && typeof t.key === 'string' && typeof t.label === 'string') : [];
}

export function addCustomRegistrationType(label: string): CustomRegistrationType {
  const cleanLabel = label.trim();
  const key = customRegistrationKey(cleanLabel);
  const existing = getCustomRegistrationTypes();
  const found = existing.find(t => t.key === key || t.label.toLowerCase() === cleanLabel.toLowerCase());
  if (found) return found;
  const next = [...existing, { key, label: cleanLabel }];
  db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)').run(
    CUSTOM_REG_TYPES_KEY,
    JSON.stringify(next)
  );
  return { key, label: cleanLabel };
}

/** Saved logo and letterhead paths are relative to the data folder (B2); callers get full paths. */
function withFullCompanyPaths(row: CompanyRow): CompanyProfile {
  const { registrations_json, firm_role, entity_type, ...rest } = row;
  const parsed = safeJsonParse<CompanyRegistration[]>(registrations_json, []);
  const registrations = Array.isArray(parsed) && parsed.length > 0 ? parsed : hydrateRegistrationsFromLegacy(row);
  return {
    ...rest,
    firm_role: normalizeFirmRole(firm_role),
    entity_type: normalizeEntityType(entity_type),
    registrations,
    letterhead_path: fromStoredPath(row.letterhead_path),
    logo_path: fromStoredPath(row.logo_path)
  };
}

export function listCompanies(): CompanyProfile[] {
  return (
    db
      .prepare(`SELECT * FROM companies WHERE id IN (${VISIBLE_COMPANY_IDS_SQL}) ORDER BY legal_name ASC`)
      .all() as CompanyRow[]
  ).map(withFullCompanyPaths);
}

export function getCompanyById(id: string): CompanyProfile | null {
  const row = db.prepare(`SELECT * FROM companies WHERE id = ? AND id IN (${VISIBLE_COMPANY_IDS_SQL})`).get(id) as
    CompanyRow | undefined;
  return row ? withFullCompanyPaths(row) : null;
}

export function upsertCompany(
  input: Omit<CompanyProfile, 'id' | 'created_at' | 'updated_at'> & { id?: string }
): CompanyProfile {
  const id = input.id && input.id.trim() ? input.id.trim() : generateRecordId('comp');
  if (db.prepare('SELECT 1 FROM companies WHERE id = ?').get(id) && !isCompanyVisible(id)) {
    throw Object.assign(new Error('That company belongs to another profile.'), { statusCode: 404 });
  }
  const firmRole = normalizeFirmRole(input.firm_role);
  refuseOwnFirmWhileShared(id, firmRole);
  const entityType = normalizeEntityType(input.entity_type);
  const hasStructuredRegs = Array.isArray(input.registrations);
  const registrations = hasStructuredRegs
    ? (input.registrations as CompanyRegistration[])
    : hydrateRegistrationsFromLegacy(input);
  const synced = hasStructuredRegs
    ? syncLegacyColumnsFromRegistrations(registrations)
    : {
        ntn: input.ntn ?? null,
        sales_tax_regs: input.sales_tax_regs ?? null,
        secp_no: input.secp_no ?? null,
        pec_pseb_regs: input.pec_pseb_regs ?? null
      };

  db.prepare(
    `
    INSERT INTO companies (
      id, legal_name, short_name, firm_role, entity_type, registrations_json, ntn, sales_tax_regs, secp_no, pec_pseb_regs,
      annual_turnover_pkr, authorized_signatory_name, authorized_signatory_designation, registered_address, letterhead_path, logo_path, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET
      legal_name = excluded.legal_name, short_name = excluded.short_name, firm_role = excluded.firm_role, entity_type = excluded.entity_type,
      registrations_json = excluded.registrations_json, ntn = excluded.ntn, sales_tax_regs = excluded.sales_tax_regs, secp_no = excluded.secp_no,
      pec_pseb_regs = excluded.pec_pseb_regs, annual_turnover_pkr = excluded.annual_turnover_pkr,
      authorized_signatory_name = excluded.authorized_signatory_name, authorized_signatory_designation = excluded.authorized_signatory_designation,
      registered_address = excluded.registered_address, letterhead_path = COALESCE(excluded.letterhead_path, companies.letterhead_path),
      logo_path = COALESCE(excluded.logo_path, companies.logo_path), updated_at = CURRENT_TIMESTAMP
  `
  ).run(
    id,
    input.legal_name.trim(),
    input.short_name.trim(),
    firmRole,
    entityType,
    JSON.stringify(registrations),
    synced.ntn,
    synced.sales_tax_regs,
    synced.secp_no,
    synced.pec_pseb_regs,
    input.annual_turnover_pkr ?? null,
    input.authorized_signatory_name ?? null,
    input.authorized_signatory_designation ?? null,
    input.registered_address ?? null,
    toStoredPath(input.letterhead_path),
    toStoredPath(input.logo_path)
  );
  // A JV partner is shared (no owner, linked to each profile that uses it); an own firm belongs to this profile.
  if (firmRole === 'jv_partner') {
    db.prepare('UPDATE companies SET profile_id = NULL WHERE id = ?').run(id);
    linkCompanyToProfile(id);
  } else {
    db.prepare('UPDATE companies SET profile_id = COALESCE(profile_id, ?) WHERE id = ?').run(currentProfileId(), id);
    clearCompanyLinks(id);
  }
  return getCompanyById(id)!;
}

export function deleteCompany(id: string): boolean {
  const existing = getCompanyById(id);
  if (!existing) return false;
  // A JV partner other profiles still use is only unlinked here; the last profile to drop it deletes it.
  if (normalizeFirmRole(existing.firm_role) === 'jv_partner' && unlinkCompanyFromProfile(id) > 0) return true;
  const res = db.prepare('DELETE FROM companies WHERE id = ?').run(id);
  if (res.changes > 0) {
    const companyDir = resolveSafeSubdir(FIRM_VAULT_DIR, id);
    if (companyDir && fs.existsSync(companyDir)) {
      try {
        fs.rmSync(companyDir, { recursive: true, force: true });
      } catch (err) {
        reportIgnoredError('FirmVault', err);
      }
    }
    const vaultRoot = path.resolve(FIRM_VAULT_DIR);
    for (const assetPath of [existing?.logo_path, existing?.letterhead_path]) {
      if (!assetPath) continue;
      const resolved = path.resolve(assetPath);
      if (resolved.startsWith(vaultRoot + path.sep) && fs.existsSync(resolved)) {
        try {
          fs.unlinkSync(resolved);
        } catch (err) {
          reportIgnoredError('FirmVault', err);
        }
      }
    }
  }
  return res.changes > 0;
}

// ---------------------------------------------------------------------------
// Layer 1: Reference Documents & Layer 2B: RAG Chunks
// ---------------------------------------------------------------------------

/** The saved path is relative to the data folder (B2); callers get the full path. */
function withFullItemPath(item: KnowledgeBaseItem): KnowledgeBaseItem {
  return { ...item, local_path: fromStoredPath(item.local_path) ?? item.local_path };
}

export function listKnowledgeItems(companyId?: string): KnowledgeBaseItem[] {
  const columns =
    'id, company_id, title, doc_kind, filename, local_path, mime_type, size_bytes, chunk_count, created_at';
  const rows = db
    .prepare(
      `SELECT ${columns} FROM knowledge_base_items WHERE ${OWN}${companyId ? ' AND company_id = ?' : ''} ORDER BY created_at DESC`
    )
    .all(...(companyId ? [companyId] : []));
  return (rows as KnowledgeBaseItem[]).map(withFullItemPath);
}

export function getKnowledgeItemById(id: string): KnowledgeBaseItem | null {
  const row = db.prepare(`SELECT * FROM knowledge_base_items WHERE id = ? AND ${OWN}`).get(id) as
    KnowledgeBaseItem | undefined;
  return row ? withFullItemPath(row) : null;
}

export function createKnowledgeItem(input: {
  id?: string;
  company_id: string;
  title: string;
  doc_kind: VaultDocumentKind;
  filename: string;
  local_path: string;
  mime_type: string;
  size_bytes: number;
  extracted_text: string;
  chunk_count: number;
}): KnowledgeBaseItem {
  const id = input.id || generateRecordId('kb');
  db.prepare(
    `
    INSERT INTO knowledge_base_items (
      id, company_id, title, doc_kind, filename, local_path, mime_type, size_bytes, extracted_text, chunk_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `
  ).run(
    id,
    input.company_id,
    input.title.trim(),
    input.doc_kind,
    input.filename,
    toStoredPath(input.local_path),
    input.mime_type,
    input.size_bytes,
    input.extracted_text,
    input.chunk_count
  );
  return getKnowledgeItemById(id)!;
}

export function deleteKnowledgeItem(id: string): KnowledgeBaseItem | null {
  const existing = getKnowledgeItemById(id);
  if (!existing) return null;
  db.prepare(`DELETE FROM knowledge_base_items WHERE id = ? AND ${OWN}`).run(id);
  return existing;
}

export interface StoredKbChunk {
  id: string;
  item_id: string;
  company_id: string;
  chunk_index: number;
  content: string;
  embedding: Buffer | null;
  embedding_model: string | null;
  item_title?: string;
  doc_kind?: string;
}

export function replaceItemChunks(
  itemId: string,
  companyId: string,
  chunks: Array<{ chunkIndex: number; content: string; embedding: Buffer | null; embeddingModel: string | null }>
): void {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM knowledge_base_chunks WHERE item_id = ?').run(itemId);
    const ins = db.prepare(`
      INSERT INTO knowledge_base_chunks (id, item_id, company_id, chunk_index, content, embedding, embedding_model)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const c of chunks) {
      ins.run(generateRecordId('chk'), itemId, companyId, c.chunkIndex, c.content, c.embedding, c.embeddingModel);
    }
    db.prepare('UPDATE knowledge_base_items SET chunk_count = ? WHERE id = ?').run(chunks.length, itemId);
  });
  tx();
}

/** The MiniLM tag `ragService.ts` writes on chunk vectors; anything else is the fast-hash space. */
export const KB_CHUNK_MODEL_TAG = 'all-MiniLM-L6-v2';

/** Vault chunks embedded without the model (fast-hash or none), oldest first, for the MiniLM backfill (AI-16). */
export function getKnowledgeChunksNeedingModelEmbedding(limit: number): { id: string; content: string }[] {
  return db
    .prepare(
      `SELECT id, content FROM knowledge_base_chunks
       WHERE COALESCE(embedding_model, '') != ? ORDER BY rowid LIMIT ?`
    )
    .all(KB_CHUNK_MODEL_TAG, limit) as { id: string; content: string }[];
}

/** Counts vault chunks embedded without the MiniLM model. */
export function countKnowledgeChunksNeedingModelEmbedding(): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM knowledge_base_chunks WHERE COALESCE(embedding_model, '') != ?`)
    .get(KB_CHUNK_MODEL_TAG) as { cnt: number } | undefined;
  return row?.cnt ?? 0;
}

/** Stores a MiniLM vector for a chunk whose text has not changed since it was read. */
export function setKnowledgeChunkModelEmbedding(chunk: { id: string; content: string }, embedding: Buffer): boolean {
  return (
    db
      .prepare('UPDATE knowledge_base_chunks SET embedding = ?, embedding_model = ? WHERE id = ? AND content = ?')
      .run(embedding, KB_CHUNK_MODEL_TAG, chunk.id, chunk.content).changes > 0
  );
}

export function listChunksForRetrieval(companyIds?: string[]): StoredKbChunk[] {
  if (companyIds && companyIds.length > 0) {
    const placeholders = companyIds.map(() => '?').join(', ');
    return db
      .prepare(
        `
        SELECT c.id, c.item_id, c.company_id, c.chunk_index, c.content, c.embedding, c.embedding_model,
               i.title AS item_title, i.doc_kind AS doc_kind
        FROM knowledge_base_chunks c
        JOIN knowledge_base_items i ON i.id = c.item_id
        WHERE c.company_id IN (${placeholders})
          AND c.company_id IN (${VISIBLE_COMPANY_IDS_SQL})
          AND c.embedding IS NOT NULL
      `
      )
      .all(...companyIds) as StoredKbChunk[];
  }
  return db
    .prepare(
      `
      SELECT c.id, c.item_id, c.company_id, c.chunk_index, c.content, c.embedding, c.embedding_model,
             i.title AS item_title, i.doc_kind AS doc_kind
      FROM knowledge_base_chunks c
      JOIN knowledge_base_items i ON i.id = c.item_id
      WHERE c.embedding IS NOT NULL
        AND c.company_id IN (${VISIBLE_COMPANY_IDS_SQL})
    `
    )
    .all() as StoredKbChunk[];
}

// ---------------------------------------------------------------------------
// Layer 2A: Typed Knowledge Cards (Verification Gate & Expiry)
// ---------------------------------------------------------------------------

function parseCardRow(row: KnowledgeCardRow): KnowledgeCard {
  const fields: Record<string, unknown> =
    typeof row.fields === 'string' && row.fields.trim()
      ? safeJsonParse<Record<string, unknown>>(row.fields, {})
      : row.fields && typeof row.fields === 'object'
        ? row.fields
        : {};
  return { ...row, fields };
}

export function listKnowledgeCards(filters?: {
  companyId?: string;
  companyIds?: string[];
  cardType?: KnowledgeCardType;
  verifiedOnly?: boolean;
}): KnowledgeCard[] {
  const clauses: string[] = [OWN];
  const params: SqlValue[] = [];
  if (filters?.companyId) {
    clauses.push('company_id = ?');
    params.push(filters.companyId);
  }
  if (filters?.companyIds && filters.companyIds.length > 0) {
    clauses.push(`company_id IN (${filters.companyIds.map(() => '?').join(', ')})`);
    params.push(...filters.companyIds);
  }
  if (filters?.cardType) {
    clauses.push('card_type = ?');
    params.push(filters.cardType);
  }
  if (filters?.verifiedOnly) {
    clauses.push('verified = 1');
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM knowledge_cards ${where} ORDER BY verified DESC, updated_at DESC`)
    .all(...params) as KnowledgeCardRow[];
  return rows.map(parseCardRow);
}

export function getKnowledgeCardById(id: string): KnowledgeCard | null {
  const row = db.prepare(`SELECT * FROM knowledge_cards WHERE id = ? AND ${OWN}`).get(id) as
    KnowledgeCardRow | undefined;
  return row ? parseCardRow(row) : null;
}

export function upsertKnowledgeCard(input: {
  id?: string;
  company_id: string;
  card_type: KnowledgeCardType;
  title: string;
  source_item_id?: string | null;
  verified?: number;
  valid_until?: string | null;
  fields?: Record<string, unknown>;
}): KnowledgeCard {
  const id = input.id && input.id.trim() ? input.id.trim() : generateRecordId('card');
  const fieldsJson = JSON.stringify(input.fields ?? {});
  const verified = input.verified ? 1 : 0;
  const stored = db.prepare('SELECT company_id FROM knowledge_cards WHERE id = ?').get(id) as
    { company_id: string } | undefined;
  if (!isCompanyVisible(input.company_id) || (stored && !isCompanyVisible(stored.company_id))) {
    throw Object.assign(new Error('That company or card belongs to another profile.'), { statusCode: 404 });
  }
  db.prepare(
    `
    INSERT INTO knowledge_cards (
      id, company_id, card_type, title, source_item_id, verified, valid_until, fields, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET
      company_id = excluded.company_id,
      card_type = excluded.card_type,
      title = excluded.title,
      source_item_id = COALESCE(excluded.source_item_id, knowledge_cards.source_item_id),
      verified = excluded.verified,
      valid_until = excluded.valid_until,
      fields = excluded.fields,
      updated_at = CURRENT_TIMESTAMP
  `
  ).run(
    id,
    input.company_id,
    input.card_type,
    input.title.trim(),
    input.source_item_id ?? null,
    verified,
    input.valid_until ?? null,
    fieldsJson
  );
  return getKnowledgeCardById(id)!;
}

export function setKnowledgeCardVerified(id: string, verified: boolean): KnowledgeCard | null {
  const res = db
    .prepare(`UPDATE knowledge_cards SET verified = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND ${OWN}`)
    .run(verified ? 1 : 0, id);
  if (res.changes === 0) return null;
  return getKnowledgeCardById(id);
}

export function deleteKnowledgeCard(id: string): boolean {
  return db.prepare(`DELETE FROM knowledge_cards WHERE id = ? AND ${OWN}`).run(id).changes > 0;
}

/**
 * Returns statutory_proof cards whose valid_until date is already expired or expires within `withinDays` (default 30).
 */
export function getExpiringStatutoryCards(withinDays: number = 30): Array<KnowledgeCard & { is_expired: boolean }> {
  const rows = db
    .prepare(
      `
      SELECT * FROM knowledge_cards
      WHERE card_type = 'statutory_proof'
        AND ${OWN}
        AND valid_until IS NOT NULL
        AND TRIM(valid_until) != ''
        AND julianday(valid_until) <= julianday('now', '+' || ? || ' days')
      ORDER BY julianday(valid_until) ASC
    `
    )
    .all(withinDays) as KnowledgeCardRow[];
  const nowMs = Date.now();
  return rows.map(r => {
    const parsed = parseCardRow(r);
    const ms = parsed.valid_until ? new Date(parsed.valid_until).getTime() : NaN;
    return {
      ...parsed,
      is_expired: !Number.isNaN(ms) && ms < nowMs
    };
  });
}

export { getTenderBidTeam, setTenderBidTeam } from './tenderBidTeamRepo.js';
