import { db } from '../connection.js';
import type { DuplicateCardPair, KnowledgeCard, KnowledgeCardType } from '../../../shared/types.js';
import { getKnowledgeCardById, listKnowledgeCards } from './firmVaultRepo.js';

/** Firm Vault duplicate card detection (Dice title similarity) and the transactional merge (Upgrade 4.4). */

// ---------------------------------------------------------------------------
// Upgrade 4.4: Duplicate Card Detection & Transactional Merge
// ---------------------------------------------------------------------------

/** Card types that fragment across multi-document Vault uploads and are worth merging. */
export const MERGEABLE_CARD_TYPES: readonly KnowledgeCardType[] = ['project_credential', 'personnel_cv'];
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

export function bigrams(str: string): Map<string, number> {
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

export function isEmptyFieldValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value as object).length === 0;
  return false;
}

export function filledFieldCount(card: KnowledgeCard): number {
  return Object.values(card.fields || {}).filter(v => !isEmptyFieldValue(v)).length;
}

export function personName(card: KnowledgeCard): string {
  const raw = card.fields?.full_name ?? card.fields?.name ?? '';
  return typeof raw === 'string' ? normalizeCardTitle(raw) : '';
}

/** Verified cards win, then the richer card, then the older one. */
export function orderPair(a: KnowledgeCard, b: KnowledgeCard): [KnowledgeCard, KnowledgeCard] {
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
