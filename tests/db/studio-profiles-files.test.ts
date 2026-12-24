import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  deleteProposalDraft,
  initDatabase,
  listMilestones,
  listProposalDrafts,
  listRfpForms,
  setAppSetting,
  upsertAutoMilestone
} from '../../src/server/db/index.js';
import { runWithProfile } from '../../src/server/db/profileContext.js';
import { refreshRfpFormsForEveryProfile } from '../../src/server/runtime/alertRefresh.js';
import { syncMilestonesForEveryProfile } from '../../src/server/services/bidMilestonesService.js';
import { detectRfpPrescribedForms } from '../../src/server/services/rfpFormsDetector.js';
import { generateProposalPack } from '../../src/server/services/proposalGenerator.js';
import { DEFAULT_PROFILE_ID } from '../../src/shared/profiles.js';

/** CI-A-1 and CI-A-2: two profiles never write the same proposal file, and a corrigendum reaches every profile's Studio data. */
const P1 = DEFAULT_PROFILE_ID;
const P2 = 'profile-2-ciaf';
const TENDER = 't-ciaf-1';
const as = <T>(profile: string, fn: () => T): T => runWithProfile(profile, fn);
const sha = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const cleanup = () => {
  db.prepare('DELETE FROM tenders WHERE id LIKE ?').run('t-ciaf-%');
  db.prepare('DELETE FROM profiles WHERE id = ?').run(P2);
};

describe('Studio files and corrigenda across profiles (CI-A-1, CI-A-2)', () => {
  beforeEach(() => {
    initDatabase();
    setAppSetting('deepseek_api_key', null);
    setAppSetting('gemini_api_key', null);
    cleanup();
    db.prepare("INSERT INTO profiles (id, name, is_default) VALUES (?, 'Second', 0)").run(P2);
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, reference_no, title, organization, portal_id, portal_name, direct_url,
         pipeline_status, ingestion_status, extracted_text)
       VALUES (?, ?, 'RFP-CIAF', 'Campus works', 'HEC', 'sppra', 'SPPRA', 'https://example.com/ciaf',
         'Preparing Bid', 'ready', ?)`
    ).run(
      TENDER,
      TENDER,
      'SECTION 4. STANDARD FORMS\nTECH-1: Technical Proposal Submission Form\nFIN-1: Financial Proposal Submission Form'
    );
    for (const p of [P1, P2]) {
      db.prepare(
        "INSERT OR IGNORE INTO tender_profile_state (tender_id, profile_id, stage) VALUES (?, ?, 'Preparing Bid')"
      ).run(TENDER, p);
    }
  });
  afterEach(cleanup);

  it('gives two profiles drafting the same pack with no lead different files, each row matching its own file', async () => {
    const d1 = await as(P1, () => generateProposalPack({ tenderId: TENDER, packType: 'pack3_technical' }));
    const d2 = await as(P2, () => generateProposalPack({ tenderId: TENDER, packType: 'pack3_technical' }));
    expect(d1!.version).toBe(1);
    expect(d2!.version).toBe(1);
    expect(d1!.docx_path).not.toBe(d2!.docx_path);
    expect(path.basename(d1!.docx_path!)).not.toContain('[');
    expect(path.basename(d2!.docx_path!)).toContain('[Second]');
    for (const d of [d1!, d2!]) {
      expect(fs.existsSync(d.docx_path!)).toBe(true);
      expect(d.sha256).toBe(sha(d.docx_path!));
    }
    expect(as(P1, () => listProposalDrafts(TENDER))).toHaveLength(1);
  });

  it('never overwrites an existing file: a name already taken gets a " (n)" suffix', async () => {
    const first = await as(P1, () => generateProposalPack({ tenderId: TENDER, packType: 'pack3_technical' }));
    // The row goes (for example after a clean-up) but the file stays: version 1 comes round again with the same name.
    as(P1, () => deleteProposalDraft(first!.id));
    const second = await as(P1, () => generateProposalPack({ tenderId: TENDER, packType: 'pack3_technical' }));
    expect(second!.version).toBe(1);
    expect(second!.docx_path).not.toBe(first!.docx_path);
    expect(path.basename(second!.docx_path!)).toMatch(/ \(\d+\)\.docx$/);
    expect(fs.existsSync(first!.docx_path!)).toBe(true);
    expect(second!.sha256).toBe(sha(second!.docx_path!));
  });

  it('an accepted corrigendum updates the milestones of every profile that holds the tender', () => {
    const OLD = new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString();
    const NEW = new Date(Date.now() + 20 * 24 * 3600 * 1000).toISOString();
    for (const p of [P1, P2]) {
      as(p, () =>
        upsertAutoMilestone({
          tender_id: TENDER,
          kind: 'bid_opening',
          title: 'Bid opening',
          due_at: OLD,
          source: 'auto'
        })
      );
    }
    as(P1, () =>
      syncMilestonesForEveryProfile(TENDER, [
        {
          field: 'bid_opening',
          label: 'Bid opening',
          old_value: null,
          new_value: 'Bid opening 20 Jan',
          new_iso: NEW,
          applied: true
        }
      ])
    );
    for (const p of [P1, P2]) {
      const list = as(p, () => listMilestones(TENDER));
      expect(list).toHaveLength(1);
      expect(list[0].due_at).toBe(NEW);
      expect(list[0].source).toBe('corrigendum');
    }
  });

  it('re-reads the RFP form list of every profile that already has one, and leaves a profile with none alone', async () => {
    as(P1, () => detectRfpPrescribedForms(TENDER));
    as(P2, () => detectRfpPrescribedForms(TENDER));
    // Make both lists stale, then change the notice text the way an addendum does.
    db.prepare("UPDATE rfp_forms SET title = 'OLD TITLE' WHERE tender_id = ?").run(TENDER);
    db.prepare('UPDATE tenders SET extracted_text = ? WHERE id = ?').run(
      'SECTION 4. STANDARD FORMS\nTECH-1: Technical Proposal Submission Form v2\nFIN-1: Financial Proposal Submission Form',
      TENDER
    );
    expect(await refreshRfpFormsForEveryProfile(TENDER)).toBe(true);
    for (const p of [P1, P2]) {
      const titles = as(p, () => listRfpForms(TENDER)).map(f => f.title);
      expect(titles.length).toBeGreaterThan(0);
      expect(titles).not.toContain('OLD TITLE');
    }
    // A profile that never detected forms is not given any.
    db.prepare('DELETE FROM rfp_forms WHERE tender_id = ? AND profile_id = ?').run(TENDER, P2);
    await refreshRfpFormsForEveryProfile(TENDER);
    expect(as(P2, () => listRfpForms(TENDER))).toHaveLength(0);
    expect(as(P1, () => listRfpForms(TENDER)).length).toBeGreaterThan(0);
  });
});
