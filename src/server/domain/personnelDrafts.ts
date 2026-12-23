import type { KnowledgeCard } from '../../shared/types.js';
import type { FirmPerson, PersonDegree, PersonnelDraft } from '../../shared/personnelTypes.js';
import { degreeLevelFromText, parseYears } from './personnelMatcher.js';

/**
 * Drafts person records from `personnel_cv` Vault cards (V2 "Suggest from CV cards"). Pure: nothing is saved here.
 * The operator reviews and confirms every record; a draft only carries what the card already says.
 */

function text(fields: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = fields[key];
    if (typeof value === 'string' && value.trim()) return value.replace(/\s+/g, ' ').trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

/** Normalised name used to spot a card that is already a person record. */
export function personNameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(mr|mrs|ms|dr|engr|prof|eng)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function languagesFrom(fields: Record<string, unknown>): string[] {
  const raw = fields.languages;
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/[,;/]+/) : [];
  return list.map(s => s.trim()).filter(Boolean);
}

export function draftPersonFromCard(card: KnowledgeCard): PersonnelDraft | null {
  if (card.card_type !== 'personnel_cv') return null;
  const fields = card.fields ?? {};
  const fullName = text(fields, ['full_name', 'name']) || card.title.split(/\s[—-]\s/)[0].trim();
  if (!fullName) return null;

  const degreeText = text(fields, ['highest_degree', 'qualification', 'education']);
  const degrees: PersonDegree[] = degreeText ? [{ level: degreeLevelFromText(degreeText), title: degreeText }] : [];
  const role = text(fields, ['proposed_role', 'designation', 'position']);
  const experience = text(fields, ['experience', 'years_experience']);

  return {
    company_id: card.company_id,
    full_name: fullName,
    degrees,
    total_years:
      parseYears(experience) ?? (/^\d{1,2}(?:\.\d)?$/.test(experience) ? Number.parseFloat(experience) : null),
    languages: languagesFrom(fields),
    availability: 'available',
    cv_item_id: card.source_item_id ?? null,
    source_card_id: card.id,
    notes: text(fields, ['summary']).slice(0, 600),
    roles: role ? [{ title: role, organization: '', project: '', start_date: null, end_date: null }] : [],
    card_title: card.title,
    card_verified: card.verified === 1
  };
}

/** Drafts for every CV card that is not already a person record (same card, or same company and name). */
export function suggestPersonnelDrafts(cards: KnowledgeCard[], existing: FirmPerson[]): PersonnelDraft[] {
  const cardIds = new Set(existing.map(p => p.source_card_id).filter((id): id is string => Boolean(id)));
  const names = new Set(existing.map(p => `${p.company_id}::${personNameKey(p.full_name)}`));
  const drafts: PersonnelDraft[] = [];
  for (const card of cards) {
    if (cardIds.has(card.id)) continue;
    const draft = draftPersonFromCard(card);
    if (!draft) continue;
    const key = `${draft.company_id}::${personNameKey(draft.full_name)}`;
    if (names.has(key)) continue;
    names.add(key);
    drafts.push(draft);
  }
  return drafts;
}
