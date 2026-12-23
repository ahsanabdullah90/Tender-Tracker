import { describe, expect, it } from 'vitest';
import { draftPersonFromCard, personNameKey, suggestPersonnelDrafts } from '../../src/server/domain/personnelDrafts.js';
import type { FirmPerson } from '../../src/shared/personnelTypes.js';
import type { KnowledgeCard } from '../../src/shared/types.js';

function card(over: Partial<KnowledgeCard> & { id: string }): KnowledgeCard {
  return {
    company_id: 'comp-1',
    card_type: 'personnel_cv',
    title: 'Ayesha Khan — Team Leader',
    source_item_id: 'item-1',
    verified: 0,
    valid_until: null,
    fields: {
      full_name: 'Ayesha Khan',
      proposed_role: 'Team Leader',
      highest_degree: 'MSc Environmental Engineering',
      experience: '15+ years of experience',
      summary: 'Environmental engineer.'
    },
    created_at: '2026-12-23',
    updated_at: '2026-12-23',
    ...over
  } as KnowledgeCard;
}

describe('drafting a person from a CV card', () => {
  it('carries only what the card says', () => {
    const d = draftPersonFromCard(card({ id: 'c1' }));
    expect(d).toMatchObject({
      company_id: 'comp-1',
      full_name: 'Ayesha Khan',
      total_years: 15,
      cv_item_id: 'item-1',
      source_card_id: 'c1',
      availability: 'available',
      card_verified: false
    });
    expect(d?.degrees).toEqual([{ level: 'masters', title: 'MSc Environmental Engineering' }]);
    expect(d?.roles.map(r => r.title)).toEqual(['Team Leader']);
  });

  it('leaves years empty when the card gives none, and ignores other card types', () => {
    const d = draftPersonFromCard(card({ id: 'c2', fields: { full_name: 'No Years' } }));
    expect(d?.total_years).toBeNull();
    expect(d?.degrees).toEqual([]);
    expect(draftPersonFromCard(card({ id: 'c3', card_type: 'statutory_proof' }))).toBeNull();
  });
});

describe('suggesting drafts', () => {
  const existing = {
    id: 'p1',
    company_id: 'comp-1',
    full_name: 'Dr. Ayesha  Khan',
    source_card_id: null
  } as FirmPerson;

  it('normalises names so titles and spacing do not hide a duplicate', () => {
    expect(personNameKey('Dr. Ayesha  Khan')).toBe(personNameKey('ayesha khan'));
  });

  it('skips cards that are already people, by card or by name', () => {
    const drafts = suggestPersonnelDrafts(
      [
        card({ id: 'c1' }),
        card({ id: 'c2', fields: { full_name: 'Bilal Raza' }, title: 'Bilal Raza' }),
        card({ id: 'c3', fields: { full_name: 'Bilal Raza' }, title: 'Bilal Raza (copy)' })
      ],
      [existing]
    );
    expect(drafts.map(d => d.full_name)).toEqual(['Bilal Raza']);
  });

  it('skips a card that is the source of an existing person', () => {
    const linked = { ...existing, full_name: 'Someone Else', source_card_id: 'c1' } as FirmPerson;
    expect(suggestPersonnelDrafts([card({ id: 'c1' })], [linked])).toEqual([]);
  });
});
