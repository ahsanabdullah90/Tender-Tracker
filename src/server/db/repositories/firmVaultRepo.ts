import fs from 'fs';
import path from 'path';
import { db, FIRM_VAULT_DIR, generateRecordId, safeJsonParse } from '../connection.js';
import { resolveSafeSubdir } from '../../domain/fileUtils.js';
import type {
  BidTeamMember,
  CompanyProfile,
  DuplicateCardPair,
  KnowledgeBaseItem,
  KnowledgeCard,
  KnowledgeCardType,
  VaultDocumentKind
} from '../../../shared/types.js';
import { reportIgnoredError } from '../../../shared/errors.js';
import type { KnowledgeCardRow, SqlValue } from '../rowTypes.js';

// ---------------------------------------------------------------------------
// Companies Registry
// ---------------------------------------------------------------------------

export function listCompanies(): CompanyProfile[] {
  return db.prepare('SELECT * FROM companies ORDER BY legal_name ASC').all() as CompanyProfile[];
}

export function getCompanyById(id: string): CompanyProfile | null {
  return (db.prepare('SELECT * FROM companies WHERE id = ?').get(id) as CompanyProfile | undefined) ?? null;
}

export function upsertCompany(
  input: Omit<CompanyProfile, 'id' | 'created_at' | 'updated_at'> & { id?: string }
): CompanyProfile {
  const id = input.id && input.id.trim() ? input.id.trim() : generateRecordId('comp');
  db.prepare(
    `
    INSERT INTO companies (
      id, legal_name, short_name, ntn, sales_tax_regs, secp_no, pec_pseb_regs,
      annual_turnover_pkr, authorized_signatory_name, authorized_signatory_designation,
      registered_address, letterhead_path, logo_path, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET
      legal_name = excluded.legal_name,
      short_name = excluded.short_name,
      ntn = excluded.ntn,
      sales_tax_regs = excluded.sales_tax_regs,
      secp_no = excluded.secp_no,
      pec_pseb_regs = excluded.pec_pseb_regs,
      annual_turnover_pkr = excluded.annual_turnover_pkr,
      authorized_signatory_name = excluded.authorized_signatory_name,
      authorized_signatory_designation = excluded.authorized_signatory_designation,
      registered_address = excluded.registered_address,
      letterhead_path = COALESCE(excluded.letterhead_path, companies.letterhead_path),
      logo_path = COALESCE(excluded.logo_path, companies.logo_path),
      updated_at = CURRENT_TIMESTAMP
  `
  ).run(
    id,
    input.legal_name.trim(),
    input.short_name.trim(),
    input.ntn ?? null,
    input.sales_tax_regs ?? null,
    input.secp_no ?? null,
    input.pec_pseb_regs ?? null,
    input.annual_turnover_pkr ?? null,
    input.authorized_signatory_name ?? null,
    input.authorized_signatory_designation ?? null,
    input.registered_address ?? null,
    input.letterhead_path ?? null,
    input.logo_path ?? null
  );
  return getCompanyById(id)!;
}

export function deleteCompany(id: string): boolean {
  const existing = getCompanyById(id);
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

export function listKnowledgeItems(companyId?: string): KnowledgeBaseItem[] {
  if (companyId) {
    return db
      .prepare(
        'SELECT id, company_id, title, doc_kind, filename, local_path, mime_type, size_bytes, chunk_count, created_at FROM knowledge_base_items WHERE company_id = ? ORDER BY created_at DESC'
      )
      .all(companyId) as KnowledgeBaseItem[];
  }
  return db
    .prepare(
      'SELECT id, company_id, title, doc_kind, filename, local_path, mime_type, size_bytes, chunk_count, created_at FROM knowledge_base_items ORDER BY created_at DESC'
    )
    .all() as KnowledgeBaseItem[];
}

export function getKnowledgeItemById(id: string): KnowledgeBaseItem | null {
  return (
    (db.prepare('SELECT * FROM knowledge_base_items WHERE id = ?').get(id) as KnowledgeBaseItem | undefined) ?? null
  );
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
    input.local_path,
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
  db.prepare('DELETE FROM knowledge_base_items WHERE id = ?').run(id);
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
    `
    )
    .all() as StoredKbChunk[];
}

// ---------------------------------------------------------------------------
// Layer 2A: Typed Knowledge Cards (Verification Gate & Expiry)
// ---------------------------------------------------------------------------

function parseCardRow(row: KnowledgeCardRow): KnowledgeCard {
  const fields: Record<string, any> =
    typeof row.fields === 'string' && row.fields.trim()
      ? safeJsonParse<Record<string, any>>(row.fields, {})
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
  const clauses: string[] = [];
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
  const row = db.prepare('SELECT * FROM knowledge_cards WHERE id = ?').get(id) as KnowledgeCardRow | undefined;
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
  fields?: Record<string, any>;
}): KnowledgeCard {
  const id = input.id && input.id.trim() ? input.id.trim() : generateRecordId('card');
  const fieldsJson = JSON.stringify(input.fields ?? {});
  const verified = input.verified ? 1 : 0;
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
    .prepare('UPDATE knowledge_cards SET verified = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(verified ? 1 : 0, id);
  if (res.changes === 0) return null;
  return getKnowledgeCardById(id);
}

export function deleteKnowledgeCard(id: string): boolean {
  return db.prepare('DELETE FROM knowledge_cards WHERE id = ?').run(id).changes > 0;
}

// ---------------------------------------------------------------------------
// Upgrade 4.4: Duplicate Card Detection & Transactional Merge
// ---------------------------------------------------------------------------

/** Card types that fragment across multi-document Vault uploads and are worth merging. */
const MERGEABLE_CARD_TYPES: readonly KnowledgeCardType[] = ['project_credential', 'personnel_cv'];
export const CARD_DUPLICATE_DICE_THRESHOLD = 0.8;

/** Raised when a merge request is invalid (missing cards, cross-company, type mismatch) → HTTP 400. */
export class CardMergeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CardMergeError';
  }
}

export function normalizeCardTitle(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/\b(?:cv|resume|curriculum vitae|profile of|mr|ms|mrs|dr|engr)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function bigrams(str: string): Map<string, number> {
  const s = str.replace(/\s+/g, ' ');
  const out = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const bg = s.slice(i, i + 2);
    out.set(bg, (out.get(bg) || 0) + 1);
  }
  return out;
}

/** Sørensen–Dice coefficient over character bigrams (0..1). */
export function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const ba = bigrams(a);
  const bb = bigrams(b);
  let overlap = 0;
  for (const [bg, count] of ba) overlap += Math.min(count, bb.get(bg) || 0);
  const total = [...ba.values()].reduce((s, n) => s + n, 0) + [...bb.values()].reduce((s, n) => s + n, 0);
  return total === 0 ? 0 : (2 * overlap) / total;
}

function isEmptyFieldValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value as object).length === 0;
  return false;
}

function filledFieldCount(card: KnowledgeCard): number {
  return Object.values(card.fields || {}).filter(v => !isEmptyFieldValue(v)).length;
}

function personName(card: KnowledgeCard): string {
  const raw = card.fields?.full_name ?? card.fields?.name ?? '';
  return typeof raw === 'string' ? normalizeCardTitle(raw) : '';
}

/** Verified cards win, then the richer card, then the older one. */
function orderPair(a: KnowledgeCard, b: KnowledgeCard): [KnowledgeCard, KnowledgeCard] {
  if (a.verified !== b.verified) return a.verified ? [a, b] : [b, a];
  const fa = filledFieldCount(a);
  const fb = filledFieldCount(b);
  if (fa !== fb) return fa > fb ? [a, b] : [b, a];
  return String(a.created_at) <= String(b.created_at) ? [a, b] : [b, a];
}

/**
 * Finds merge candidates among `project_credential` and `personnel_cv` cards of the same company:
 * equal normalised titles, title Dice similarity >= 0.80, or the same `personnel_cv` full name.
 */
export function findDuplicateKnowledgeCardGroups(companyId?: string): DuplicateCardPair[] {
  const cards = listKnowledgeCards(companyId ? { companyId } : undefined).filter(c =>
    MERGEABLE_CARD_TYPES.includes(c.card_type)
  );
  const pairs: DuplicateCardPair[] = [];
  const paired = new Set<string>();
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i];
      const b = cards[j];
      if (a.company_id !== b.company_id || a.card_type !== b.card_type) continue;
      if (paired.has(a.id) || paired.has(b.id)) continue;
      const ta = normalizeCardTitle(a.title);
      const tb = normalizeCardTitle(b.title);
      let reason: DuplicateCardPair['reason'] | null = null;
      let similarity = ta && ta === tb ? 1 : diceSimilarity(ta, tb);
      if (ta && ta === tb) reason = 'same_title';
      else if (similarity >= CARD_DUPLICATE_DICE_THRESHOLD) reason = 'similar_title';
      if (!reason && a.card_type === 'personnel_cv') {
        const na = personName(a);
        if (na && na === personName(b)) {
          reason = 'same_person';
          similarity = 1;
        }
      }
      if (!reason) continue;
      const [primary, duplicate] = orderPair(a, b);
      pairs.push({ primary, duplicate, reason, similarity: Math.round(similarity * 100) / 100 });
      paired.add(a.id);
      paired.add(b.id);
    }
  }
  return pairs;
}

/**
 * Merges `duplicateId` into `primaryId` inside one transaction: non-empty duplicate fields fill
 * empty primary fields (primary values always win), the later `valid_until` is kept, `verified`
 * stays as on the primary, and the duplicate card is deleted.
 */
export function mergeKnowledgeCards(primaryId: string, duplicateId: string): KnowledgeCard {
  if (primaryId === duplicateId) throw new CardMergeError('A card cannot be merged into itself');
  const tx = db.transaction(() => {
    const primary = getKnowledgeCardById(primaryId);
    const duplicate = getKnowledgeCardById(duplicateId);
    if (!primary || !duplicate) throw new CardMergeError('Both cards must exist');
    if (primary.company_id !== duplicate.company_id) {
      throw new CardMergeError('Cards belong to different companies and cannot be merged');
    }
    if (primary.card_type !== duplicate.card_type) {
      throw new CardMergeError('Only cards of the same type can be merged');
    }
    const fields: Record<string, unknown> = { ...primary.fields };
    for (const [key, value] of Object.entries(duplicate.fields || {})) {
      if (isEmptyFieldValue(fields[key]) && !isEmptyFieldValue(value)) fields[key] = value;
    }
    const validUntil =
      [primary.valid_until, duplicate.valid_until]
        .filter((d): d is string => Boolean(d))
        .sort()
        .pop() ?? null;
    db.prepare(
      `UPDATE knowledge_cards
         SET fields = ?, valid_until = ?, source_item_id = COALESCE(source_item_id, ?), updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    ).run(JSON.stringify(fields), validUntil, duplicate.source_item_id ?? null, primaryId);
    db.prepare('DELETE FROM knowledge_cards WHERE id = ?').run(duplicateId);
  });
  tx();
  return getKnowledgeCardById(primaryId)!;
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

// ---------------------------------------------------------------------------
// Bid Team (Lead + JV Partners)
// ---------------------------------------------------------------------------

export function getTenderBidTeam(tenderId: string): BidTeamMember[] {
  return db
    .prepare(
      `
      SELECT bt.company_id, bt.role, c.legal_name, c.short_name
      FROM tender_bid_teams bt
      JOIN companies c ON c.id = bt.company_id
      WHERE bt.tender_id = ?
      ORDER BY CASE bt.role WHEN 'lead' THEN 0 ELSE 1 END, c.legal_name ASC
    `
    )
    .all(tenderId) as BidTeamMember[];
}

export function setTenderBidTeam(
  tenderId: string,
  members: Array<{ company_id: string; role: 'lead' | 'jv_partner' }>
): BidTeamMember[] {
  const tx = db.transaction(() => {
    for (const m of members) {
      const exists = db.prepare('SELECT 1 FROM companies WHERE id = ?').get(m.company_id);
      if (!exists) {
        throw new Error(`Unknown company_id: ${m.company_id}`);
      }
    }
    db.prepare('DELETE FROM tender_bid_teams WHERE tender_id = ?').run(tenderId);
    const ins = db.prepare('INSERT INTO tender_bid_teams (tender_id, company_id, role) VALUES (?, ?, ?)');
    for (const m of members) {
      ins.run(tenderId, m.company_id, m.role);
    }
    db.prepare(
      "UPDATE proposal_drafts SET is_stale = 1, stale_reason = 'Bid team assignment updated', updated_at = CURRENT_TIMESTAMP WHERE tender_id = ? AND status != 'submitted'"
    ).run(tenderId);
  });
  tx();
  return getTenderBidTeam(tenderId);
}
