import fs from 'fs';
import os from 'os';
import path from 'path';
import { daysFromNow, pktDateText } from '../setup/dates.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PROPOSALS_DIR,
  createProposalDraft,
  db,
  initDatabase,
  listChecklistItems,
  listUpcomingMilestones,
  replaceRfpFormsForTender,
  upsertAutoMilestone
} from '../../src/server/db/index.js';
import {
  matchDeliverableToChecklistItem,
  parseMilestoneDatesFromText,
  saysNoPayment
} from '../../src/server/domain/bidChecklistDomain.js';
import {
  seedTenderChecklist,
  syncOneDriveDeliverablesToChecklist
} from '../../src/server/services/bidChecklistService.js';
import {
  seedTenderMilestones,
  syncMilestonesFromAcceptedAlert
} from '../../src/server/services/bidMilestonesService.js';
import { generateTenderIcs } from '../../src/server/services/calendarExport.js';
import { exportProposalDraftToOneDrive } from '../../src/server/services/proposalOneDriveExport.js';
import { BID_FOLDER_MARKER, saveBidFolderSettings } from '../../src/server/services/bidFolderSync.js';

function seedSampleTender(id = 't-phase2-1') {
  db.prepare(
    `INSERT INTO tenders (
      id, canonical_id, reference_no, title, organization, portal_id, portal_name,
      direct_url, domain_tracks, matched_keywords, match_score, closing_date,
      closing_date_formatted, pipeline_status, description
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    `canon-${id}`,
    'KPPRA-2026-99',
    'Supply and Deployment of Smart Classroom Labs',
    'Higher Education Department KP',
    'kppra',
    'KPPRA',
    'https://portalkp.eprocure.gov.pk/#/tenders/Epadtenders',
    JSON.stringify(['EdTech']),
    JSON.stringify(['smart classroom']),
    90,
    daysFromNow(12, 6),
    `${pktDateText(12).dMonY}, 11:00 AM`,
    'Planned',
    `Pre-bid meeting on ${pktDateText(4).dMonY} at 11:00 AM in Peshawar. Bid opening on ${pktDateText(12).dMonY} at 11:30 AM.`
  );

  db.prepare(`UPDATE tenders_ps SET structured_summary = ?, gap_report = ? WHERE id = ?`).run(
    JSON.stringify({
      scope: 'Smart classrooms',
      buyer: 'HED KP',
      location: 'Peshawar',
      keyDates: [`Pre-bid meeting: ${pktDateText(4).dMonY}`],
      whoCanBid: ['PEC C-4'],
      money: ['Bid security: PKR 500,000 CDR'],
      bidSecurity: 'PKR 500,000 CDR',
      tenderFee: 'PKR 5,000 Challan',
      howToBid: ['Submit via EPADS'],
      documents: ['RFP.pdf'],
      generatedAt: '2026-12-14T10:00:00.000Z',
      source: 'documents'
    }),
    JSON.stringify({
      generated_at: '2026-12-14T10:00:00.000Z',
      model: 'claude-haiku',
      overall_readiness: 'gaps_found',
      summary: 'One high gap',
      gaps: [
        {
          area: 'Tax',
          requirement: 'Valid KPRA registration certificate',
          description: 'KPRA certificate not yet in Vault',
          risk_level: 'high',
          recommendation: 'Upload KPRA certificate'
        },
        {
          area: 'Experience',
          requirement: 'Past school IT project',
          description: 'Optional nice-to-have',
          risk_level: 'low',
          recommendation: 'Attach completion certificate'
        }
      ]
    }),
    id
  );

  replaceRfpFormsForTender(id, [
    {
      form_code: 'TECH-1',
      title: 'Company Profile & Organization',
      source_doc: 'RFP.pdf',
      page_range: 'p.10',
      target_pack: 'pack3_technical',
      fidelity: 'exact',
      status: 'include'
    },
    {
      form_code: 'FIN-9',
      title: 'Optional Brochure',
      source_doc: 'RFP.pdf',
      page_range: 'p.40',
      target_pack: 'pack4_declarations',
      fidelity: 'manual',
      status: 'skip'
    }
  ]);
}

describe('Phase 2 Bid Control Center (unit)', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tender_checklist_items').run();
    db.prepare('DELETE FROM tender_milestones').run();
    db.prepare('DELETE FROM proposal_drafts').run();
    db.prepare('DELETE FROM rfp_forms').run();
    db.prepare('DELETE FROM tenders').run();
  });

  afterEach(() => {
    saveBidFolderSettings({ enabled: false, root: '' });
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('matches OneDrive filenames to checklist items by form code and domain synonyms', () => {
    const files = ['TECH-1_Company_Profile.docx', 'CDR_500k_HBL.pdf', 'Affidavit_NonBlacklisting.pdf'];
    expect(matchDeliverableToChecklistItem(files, 'Company Profile & Organization', 'TECH-1')).toBe(
      'TECH-1_Company_Profile.docx'
    );
    expect(matchDeliverableToChecklistItem(files, 'Bid Security / CDR (PKR 500,000)', 'CDR')).toBe('CDR_500k_HBL.pdf');
    expect(matchDeliverableToChecklistItem(files, 'Non-blacklisting Affidavit', null)).toBe(
      'Affidavit_NonBlacklisting.pdf'
    );
  });

  it('reads only a whole "none / n/a / free" value as nothing to pay (F-10)', () => {
    for (const none of ['None', 'N/A', 'n/a.', 'Not required', 'Not required (exempt)', 'Nil']) {
      expect(saysNoPayment(none), none).toBe(true);
    }
    expect(saysNoPayment('Free')).toBe(false);
    expect(saysNoPayment('Free of charge', { allowFree: true })).toBe(true);
    for (const pays of [
      'PKR 5,000, free download on EPADS',
      'PKR 500,000 CDR',
      'None of the bids may be late: PKR 10,000'
    ]) {
      expect(saysNoPayment(pays, { allowFree: true }), pays).toBe(false);
    }
  });

  it('still adds a Tender Fee item when the fee text only mentions the word free', () => {
    seedSampleTender('t-fee-1');
    db.prepare('UPDATE tenders SET structured_summary = ? WHERE id = ?').run(
      JSON.stringify({
        scope: 'Smart classrooms',
        bidSecurity: 'Not required',
        tenderFee: 'PKR 5,000, free download on EPADS',
        keyDates: [],
        whoCanBid: [],
        money: [],
        howToBid: [],
        documents: [],
        generatedAt: '2026-12-14T10:00:00.000Z',
        source: 'documents'
      }),
      't-fee-1'
    );
    const titles = seedTenderChecklist('t-fee-1')!.items.map(i => i.title);
    expect(titles.some(t => t.startsWith('Tender Fee / Challan'))).toBe(true);
    expect(titles.some(t => t.startsWith('Bid Security'))).toBe(false);
  });

  it('seeds checklist from RFP forms, gap report, and SUM-1, and links OneDrive deliverables', () => {
    seedSampleTender('t-seed-1');
    const seeded = seedTenderChecklist('t-seed-1');
    expect(seeded).not.toBeNull();
    // TECH-1 (form), KPRA (gap), Bid Security (financial), Tender Fee (financial); FIN-9 skipped
    expect(seeded!.items.map(i => i.category)).toEqual(['form', 'compliance', 'financial', 'financial']);

    const oneDriveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-p2-od-'));
    tempDirs.push(oneDriveDir);
    fs.writeFileSync(path.join(oneDriveDir, 'TECH-1 Signed.docx'), 'docx');
    fs.writeFileSync(path.join(oneDriveDir, 'CDR_BidSecurity.pdf'), 'pdf');

    const matches = syncOneDriveDeliverablesToChecklist('t-seed-1', oneDriveDir);
    expect(matches).toHaveLength(2);
    const updated = listChecklistItems('t-seed-1');
    const techItem = updated.find(i => i.source_ref === 'TECH-1');
    expect(techItem?.linked_file).toBe('TECH-1 Signed.docx');
    expect(techItem?.status).toBe('ready');
  });

  it('parses milestones, updates them on accepted corrigendum alerts, and exports them to .ics', () => {
    seedSampleTender('t-mile-1');
    const revisedIso = daysFromNow(8, 6);
    const parsed = parseMilestoneDatesFromText(
      `Pre-bid meeting on ${pktDateText(4).dMonY} at 11:00 AM. Clarification deadline by ${pktDateText(6).dMonY}.`
    );
    expect(parsed.some(p => p.kind === 'pre_bid_meeting')).toBe(true);
    expect(parsed.some(p => p.kind === 'clarification_deadline')).toBe(true);

    const milestones = seedTenderMilestones('t-mile-1');
    expect(milestones.some(m => m.kind === 'pre_bid_meeting')).toBe(true);

    // Accepted corrigendum revises pre-bid meeting
    const revised = syncMilestonesFromAcceptedAlert('t-mile-1', [
      {
        field: 'other_change',
        label: 'Pre-bid meeting',
        old_value: pktDateText(4).dMonY,
        new_value: `${pktDateText(8).dMonY}, 11:00 AM`,
        new_iso: revisedIso,
        applied: true
      }
    ]);
    const preBid = revised.find(m => m.kind === 'pre_bid_meeting');
    expect(preBid?.source).toBe('corrigendum');
    expect(preBid?.due_at).toBe(revisedIso);

    // Manual milestone is never overwritten by auto
    upsertAutoMilestone({
      tender_id: 't-mile-1',
      kind: 'bid_opening',
      title: 'Bid opening',
      due_at: daysFromNow(12, 6),
      source: 'auto'
    });

    const ics = generateTenderIcs([], 'Test Calendar', listUpcomingMilestones(365));
    expect(ics).toContain('SUMMARY:[Milestone] Pre-bid meeting (revised)');
  });

  it('exports Proposal Studio draft to OneDrive bid folder without overwriting prior versions', async () => {
    seedSampleTender('t-exp-1');
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-p2-root-'));
    tempDirs.push(rootDir);
    const stageDir = path.join(rootDir, 'Planned');
    const bidDir = path.join(stageDir, 'Smart Classroom (KPPRA-2026-99)');
    fs.mkdirSync(bidDir, { recursive: true });
    fs.writeFileSync(path.join(bidDir, BID_FOLDER_MARKER), JSON.stringify({ version: 2, listings: ['t-exp-1'] }));
    saveBidFolderSettings({ enabled: true, root: rootDir });

    const tenderProposalsDir = path.join(PROPOSALS_DIR, 't-exp-1');
    fs.mkdirSync(tenderProposalsDir, { recursive: true });
    const docxPath = path.join(tenderProposalsDir, 'pack1.docx');
    const workingPath = path.join(tenderProposalsDir, 'pack1-WORKING.docx');
    fs.writeFileSync(docxPath, 'original');
    fs.writeFileSync(workingPath, 'operator-edited-working');

    const draft = createProposalDraft({
      tender_id: 't-exp-1',
      pack_type: 'pack1_gonogo',
      title: 'Pack 1 Go No-Go',
      version: 1,
      content_markdown: 'Draft content',
      outline_approved: 1,
      docx_path: docxPath,
      working_docx_path: workingPath
    });

    const first = await exportProposalDraftToOneDrive(draft.id);
    expect(first.folderPath).toContain('02 Internal Analysis');
    expect(first.exported[0].filename).toBe('01 Go-No-Go & Compliance - Bidder - v1.docx');
    expect(fs.readFileSync(first.exported[0].targetPath, 'utf8')).toBe('original');
    expect(first.exported[1].filename).toBe('01 Go-No-Go & Compliance - Bidder-WORKING.docx');
    expect(fs.readFileSync(first.exported[1].targetPath, 'utf8')).toBe('operator-edited-working');

    const second = await exportProposalDraftToOneDrive(draft.id);
    expect(second.exported[0].filename).toBe('01 Go-No-Go & Compliance - Bidder - v2.docx');
    expect(second.exported).toHaveLength(1);
  });
});
