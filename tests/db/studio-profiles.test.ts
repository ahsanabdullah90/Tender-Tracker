import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearTenderChatMessages,
  countProposalDraftsByTender,
  createChecklistItem,
  createMilestone,
  createProposalDraft,
  createProposalSnapshot,
  db,
  deleteChecklistItem,
  deleteMilestone,
  deleteProposalDraft,
  getChecklistItemById,
  getChecklistSummaryMap,
  getMilestoneById,
  getNextDraftVersion,
  getProposalDraftById,
  initDatabase,
  insertTenderChatMessage,
  listChecklistItems,
  listMilestones,
  listProposalDrafts,
  listProposalSnapshots,
  listRfpForms,
  listTenderChatMessages,
  listUpcomingMilestones,
  markProposalDraftsStale,
  replaceRfpFormsForTender,
  updateChecklistItem,
  updateMilestone,
  updateProposalDraft,
  updateRfpFormStatus,
  upsertAutoMilestone,
  upsertSeededChecklistItem
} from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

/** CI-A: the Studio (checklist, milestones, drafts, snapshots, RFP forms, chat) is per profile; two profiles never touch each other's rows. */
const P1 = DEFAULT_PROFILE_ID;
const P2 = 'profile-2-cia';
const TENDER = 't-cia-1';

const as = <T>(profile: string, fn: () => T): T => runWithProfile(profile, fn);

const cleanup = () => {
  db.prepare('DELETE FROM tenders WHERE id LIKE ?').run('t-cia-%');
  db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
};

describe('Studio data per profile (CI-A)', () => {
  beforeEach(() => {
    initDatabase();
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    const future = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date, pipeline_status, ingestion_status)
       VALUES (?, ?, 'sppra', 'SPPRA', 'Studio tender', 'Works Dept', 'https://example.com/cia', ?, 'Preparing Bid', 'ready')`
    ).run(TENDER, TENDER, future);
    // Both profiles hold the tender.
    db.prepare(
      "INSERT OR IGNORE INTO tender_profile_state (tender_id, profile_id, stage) VALUES (?, ?, 'Preparing Bid')"
    ).run(TENDER, P1);
    db.prepare(
      "INSERT OR IGNORE INTO tender_profile_state (tender_id, profile_id, stage) VALUES (?, ?, 'Preparing Bid')"
    ).run(TENDER, P2);
  });
  afterEach(cleanup);

  it('keeps a checklist per profile: reads, summaries, edits by id and deletes stay inside the profile', () => {
    const a = as(P1, () => createChecklistItem({ tender_id: TENDER, category: 'form', title: 'Form A' }));
    const b = as(P2, () => createChecklistItem({ tender_id: TENDER, category: 'form', title: 'Form B' }));
    expect(as(P1, () => listChecklistItems(TENDER)).map(i => i.title)).toEqual(['Form A']);
    expect(as(P2, () => listChecklistItems(TENDER)).map(i => i.title)).toEqual(['Form B']);
    // A seeded line with the same title is a separate line in the other profile, not a match of the first.
    const seeded = as(P2, () =>
      upsertSeededChecklistItem({ tender_id: TENDER, category: 'form', title: 'Form A', sort_order: 5 })
    );
    expect(seeded.id).not.toBe(a.id);
    expect(as(P1, () => listChecklistItems(TENDER))).toHaveLength(1);
    expect(as(P2, () => getChecklistSummaryMap([TENDER]).get(TENDER)?.total)).toBe(2);
    expect(as(P1, () => getChecklistSummaryMap([TENDER]).get(TENDER)?.total)).toBe(1);
    // The other profile's line cannot be read, changed or deleted by id.
    expect(as(P1, () => getChecklistItemById(b.id))).toBeNull();
    expect(as(P1, () => updateChecklistItem(b.id, { status: 'ready' }))).toBeNull();
    expect(as(P1, () => deleteChecklistItem(b.id))).toBe(false);
    expect(as(P2, () => getChecklistItemById(b.id))?.status).toBe('needed');
    expect(as(P2, () => updateChecklistItem(b.id, { status: 'ready' }))?.status).toBe('ready');
    expect(as(P2, () => deleteChecklistItem(b.id))).toBe(true);
    expect(as(P1, () => listChecklistItems(TENDER)).map(i => i.title)).toEqual(['Form A']);
  });

  it('keeps milestones per profile, including the Today list, automatic dates and completion', () => {
    const due = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    const m1 = as(P1, () =>
      createMilestone({ tender_id: TENDER, kind: 'pre_bid_meeting', title: 'Visit one', due_at: due })
    );
    const m2 = as(P2, () =>
      createMilestone({ tender_id: TENDER, kind: 'pre_bid_meeting', title: 'Visit two', due_at: due })
    );
    expect(as(P1, () => listMilestones(TENDER)).map(m => m.title)).toEqual(['Visit one']);
    expect(as(P2, () => listMilestones(TENDER)).map(m => m.title)).toEqual(['Visit two']);
    expect(as(P1, () => listUpcomingMilestones(30)).map(i => i.milestone.id)).toEqual([m1.id]);
    expect(as(P2, () => listUpcomingMilestones(30)).map(i => i.milestone.id)).toEqual([m2.id]);
    // An automatic date for the same kind in the other profile adds its own row and leaves the first alone.
    const auto = as(P2, () =>
      upsertAutoMilestone({ tender_id: TENDER, kind: 'bid_opening', title: 'Auto', due_at: due, source: 'auto' })
    );
    expect(as(P1, () => listMilestones(TENDER))).toHaveLength(1);
    expect(as(P2, () => listMilestones(TENDER))).toHaveLength(2);
    expect(as(P1, () => getMilestoneById(auto.id))).toBeNull();
    expect(as(P1, () => updateMilestone(m2.id, { completed_at: new Date().toISOString() }))).toBeNull();
    expect(as(P1, () => deleteMilestone(m2.id))).toBe(false);
    expect(as(P2, () => updateMilestone(m2.id, { title: 'Visit two (moved)' }))?.title).toBe('Visit two (moved)');
    expect(as(P1, () => listMilestones(TENDER))[0].title).toBe('Visit one');
  });

  it('keeps drafts, versions, snapshots and RFP forms per profile; submitting in one profile does not lock the other', () => {
    const base = { tender_id: TENDER, pack_type: 'pack3_technical' as const, content_markdown: 'text' };
    expect(as(P1, () => getNextDraftVersion(TENDER, 'pack3_technical'))).toBe(1);
    const d1 = as(P1, () => createProposalDraft({ ...base, title: 'P1 draft', version: 1 }));
    expect(as(P2, () => getNextDraftVersion(TENDER, 'pack3_technical'))).toBe(1); // its own numbering
    const d2 = as(P2, () => createProposalDraft({ ...base, title: 'P2 draft', version: 1 }));
    expect(as(P1, () => listProposalDrafts(TENDER)).map(d => d.title)).toEqual(['P1 draft']);
    expect(as(P2, () => listProposalDrafts(TENDER)).map(d => d.title)).toEqual(['P2 draft']);
    expect(as(P1, () => countProposalDraftsByTender())[TENDER]).toBe(1);
    expect(as(P1, () => getProposalDraftById(d2.id))).toBeNull();
    expect(as(P1, () => updateProposalDraft(d2.id, { title: 'hijack' }))).toBeNull();
    expect(as(P1, () => deleteProposalDraft(d2.id))).toBe(false);
    expect(as(P2, () => getProposalDraftById(d2.id))?.title).toBe('P2 draft');

    // RFP forms: a re-detect in one profile replaces only its own list and its own include/exclude choices.
    const form = {
      form_code: 'F-1',
      title: 'Bid form',
      source_doc: 'rfp.pdf',
      page_range: '1-2',
      target_pack: 'pack3_technical' as const,
      fidelity: 'exact' as const
    };
    const f1 = as(P1, () => replaceRfpFormsForTender(TENDER, [form]))[0];
    as(P2, () => replaceRfpFormsForTender(TENDER, [form, { ...form, form_code: 'F-2' }]));
    expect(as(P1, () => listRfpForms(TENDER)).map(f => f.form_code)).toEqual(['F-1']);
    expect(as(P2, () => listRfpForms(TENDER)).map(f => f.form_code)).toEqual(['F-1', 'F-2']);
    expect(as(P2, () => updateRfpFormStatus(f1.id, 'skip'))).toBeNull();
    expect(as(P1, () => updateRfpFormStatus(f1.id, 'skip'))?.status).toBe('skip');
    expect(as(P2, () => listRfpForms(TENDER))[0].status).toBe('include');

    // Submitting freezes only the submitting profile's drafts and snapshot.
    as(P1, () => createProposalSnapshot(TENDER, []));
    expect(as(P1, () => getProposalDraftById(d1.id))?.status).toBe('submitted');
    expect(as(P2, () => getProposalDraftById(d2.id))?.status).toBe('draft');
    expect(as(P1, () => listProposalSnapshots(TENDER))).toHaveLength(1);
    expect(as(P2, () => listProposalSnapshots(TENDER))).toHaveLength(0);
    expect(as(P2, () => updateProposalDraft(d2.id, { title: 'P2 still editable' }))?.title).toBe('P2 still editable');

    // A change to the tender itself makes every profile's open draft stale.
    markProposalDraftsStale(TENDER, 'Corrigendum');
    expect(as(P2, () => getProposalDraftById(d2.id))?.is_stale).toBe(1);
  });

  it("keeps the saved chat per profile; clearing it removes only this profile's messages", () => {
    const msg = (question: string) => ({
      tenderId: TENDER,
      question,
      answer: 'a',
      citations: [],
      model: null,
      mode: 'full' as const
    });
    as(P1, () => insertTenderChatMessage(msg('one?')));
    as(P2, () => insertTenderChatMessage(msg('two?')));
    as(P2, () => insertTenderChatMessage(msg('three?')));
    expect(as(P1, () => listTenderChatMessages(TENDER)).map(m => m.question)).toEqual(['one?']);
    expect(as(P2, () => listTenderChatMessages(TENDER)).map(m => m.question)).toEqual(['two?', 'three?']);
    expect(as(P2, () => clearTenderChatMessages(TENDER))).toBe(2);
    expect(as(P1, () => listTenderChatMessages(TENDER)).map(m => m.question)).toEqual(['one?']);
    expect(as(P2, () => listTenderChatMessages(TENDER))).toHaveLength(0);
  });

  it("treats old rows with no profile as the default profile's", () => {
    db.prepare(
      "INSERT INTO tender_checklist_items (id, tender_id, category, title, status, sort_order) VALUES ('old-cia', ?, 'form', 'Old line', 'needed', 0)"
    ).run(TENDER);
    expect(as(P1, () => listChecklistItems(TENDER)).map(i => i.title)).toEqual(['Old line']);
    expect(as(P2, () => listChecklistItems(TENDER))).toHaveLength(0);
  });
});
