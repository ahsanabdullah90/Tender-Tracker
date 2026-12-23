import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  db,
  initDatabase,
  DOSSIERS_DIR,
  PROPOSALS_DIR,
  pruneOrphanAgencyNames,
  updateTenderStatus
} from '../../src/server/db/index.js';
import { deleteTenders, slimPassedTenders } from '../../src/server/db/repositories/tenderLifecycleRepo.js';
import { syncAgencyNames } from '../../src/server/db/repositories/agencyHistoryRepo.js';
import { LOGS_DIR } from '../../src/server/domain/paths.js';
import {
  appendRemovalLog,
  formatRemovalLine,
  REMOVAL_LOG_FILE,
  REMOVAL_LOG_MAX_BYTES,
  isOperatorEngaged
} from '../../src/server/domain/tenderRemoval.js';

const IDS = [
  't-guard-viewed',
  't-guard-plain',
  't-guard-user',
  't-guard-sub',
  't-guard-won',
  't-guard-lost',
  't-guard-snap',
  't-slim-sub',
  't-slim-inbox'
];

function insert(id: string, viewed: 0 | 1, title: string) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date, pipeline_status, ingestion_status, viewed)
     VALUES (?, ?, 'punjab_eproc', 'Punjab e-Procurement', ?, 'PWWF', 'https://example.com', '2026-12-19T09:00:00.000Z', 'New Opportunity', 'awaiting_scope', ?)`
  ).run(id, id, title, viewed);
}

const logPath = path.join(LOGS_DIR, REMOVAL_LOG_FILE);

describe('Automatic removal guard and removal log (MATCH-6)', () => {
  const cleanup = () => {
    for (const id of IDS) {
      db.prepare('DELETE FROM tenders WHERE id = ?').run(id);
      db.prepare('DELETE FROM deleted_tenders WHERE id = ?').run(id);
      fs.rmSync(path.join(DOSSIERS_DIR, id), { recursive: true, force: true });
      fs.rmSync(path.join(PROPOSALS_DIR, id), { recursive: true, force: true });
    }
    db.prepare("DELETE FROM agency_names WHERE organization LIKE 'Orphan Agency %'").run();
    fs.rmSync(logPath, { force: true });
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('keeps an opened tender on a no-track-match removal and makes it visible again', () => {
    insert('t-guard-viewed', 1, 'Solarization of PWWF schools');
    insert('t-guard-plain', 0, 'Supply of office furniture');

    const result = deleteTenders(['t-guard-viewed', 't-guard-plain'], 'no-track-match');

    expect(result.deletedCount).toBe(1);
    expect(result.keptIds).toEqual(['t-guard-viewed']);
    const kept = db.prepare('SELECT ingestion_status FROM tenders WHERE id = ?').get('t-guard-viewed') as
      { ingestion_status: string } | undefined;
    expect(kept?.ingestion_status).toBe('ready');
    expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get('t-guard-plain')).toBeUndefined();
    expect(db.prepare('SELECT 1 FROM deleted_tenders WHERE id = ?').get('t-guard-viewed')).toBeUndefined();
  });

  it('still honours an operator delete of an opened tender', () => {
    insert('t-guard-user', 1, 'Tender the operator deleted');
    const result = deleteTenders(['t-guard-user'], 'user');
    expect(result.deletedCount).toBe(1);
    expect(result.keptIds).toEqual([]);
  });

  it('writes each removed tender with its title to the removal log', () => {
    insert('t-guard-plain', 0, 'Supply of office furniture');
    deleteTenders(['t-guard-plain'], 'no-track-match');

    const log = fs.readFileSync(logPath, 'utf8');
    expect(log).toContain(
      '\tno-track-match\tPunjab e-Procurement\t2026-12-19\tSupply of office furniture\tPWWF\tt-guard-plain'
    );
  });

  it('formats lines without tabs or newlines from the data and rotates a large log', () => {
    const line = formatRemovalLine(
      { id: 'x', title: 'A\tB\nC', organization: null, portal_name: null, closing_date: null },
      'user',
      new Date('2026-12-05T00:00:00Z')
    );
    expect(line).toBe('2026-12-05T00:00:00.000Z\tuser\t-\tno deadline\tA B C\t-\tx');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-removal-log-'));
    fs.writeFileSync(path.join(dir, REMOVAL_LOG_FILE), 'x'.repeat(REMOVAL_LOG_MAX_BYTES + 1));
    appendRemovalLog([{ id: 'y', title: 'T', organization: 'O', portal_name: 'P', closing_date: null }], 'user', dir);
    expect(fs.existsSync(path.join(dir, 'removed-tenders.old.log'))).toBe(true);
    expect(fs.readFileSync(path.join(dir, REMOVAL_LOG_FILE), 'utf8')).toContain('\tT\tO\ty');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('treats viewed, bookmarked, noted, tracked and manual tenders as engaged', () => {
    expect(isOperatorEngaged({ viewed: 1 })).toBe(true);
    expect(isOperatorEngaged({ is_bookmarked: 1 })).toBe(true);
    expect(isOperatorEngaged({ status_notes: ' note ' })).toBe(true);
    expect(isOperatorEngaged({ pipeline_status: 'Watching' })).toBe(true);
    expect(isOperatorEngaged({ portal_id: 'manual' })).toBe(true);
    expect(isOperatorEngaged({ viewed: 0, pipeline_status: 'New Opportunity', status_notes: '' })).toBe(false);
  });

  it('blocks automated deletion of Submitted, Won, Lost, and snapshot-bearing tenders while logging extra context on deletion', () => {
    for (const [id, status] of [
      ['t-guard-sub', 'Submitted'],
      ['t-guard-won', 'Won'],
      ['t-guard-lost', 'Lost']
    ] as const) {
      db.prepare(
        `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, reference_no, title, organization, direct_url, pipeline_status, ingestion_status)
         VALUES (?, ?, 'pseb', 'PSEB', 'REF-PROT', 'Protected Bid', 'Ministry', 'https://example.com/prot', ?, 'ready')`
      ).run(id, id, status);
    }
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, reference_no, title, organization, direct_url, pipeline_status, ingestion_status)
       VALUES ('t-guard-snap', 't-guard-snap', 'pseb', 'PSEB', 'REF-SNAP', 'Snapshot Bid', 'Ministry', 'https://example.com/snap', 'Preparing Bid', 'ready')`
    ).run();
    db.prepare(
      `INSERT INTO proposal_snapshots (id, tender_id, files_json) VALUES ('snap-1', 't-guard-snap', '[]')`
    ).run();

    const autoRes = deleteTenders(['t-guard-sub', 't-guard-won', 't-guard-lost', 't-guard-snap'], 'auto-expired');
    expect(autoRes.deletedCount).toBe(0);
    expect(autoRes.keptIds).toHaveLength(4);
    expect(autoRes.keptIds).toEqual(
      expect.arrayContaining(['t-guard-sub', 't-guard-won', 't-guard-lost', 't-guard-snap'])
    );
    for (const id of ['t-guard-sub', 't-guard-won', 't-guard-lost', 't-guard-snap']) {
      expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(id)).toBeDefined();
    }

    // Manual deletion still logs ref, stage, doc count, and direct_url
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, reference_no, title, organization, direct_url, pipeline_status, ingestion_status, cached_dossiers)
       VALUES ('t-guard-user', 't-guard-user', 'pseb', 'PSEB', 'REF-77', 'Manual Delete Tender', 'Org', 'https://example.com/77', 'Under Review', 'ready', '[{"label":"Notice"}]')`
    ).run();
    const userRes = deleteTenders(['t-guard-user'], 'user');
    expect(userRes.deletedCount).toBe(1);
    const log = fs.readFileSync(logPath, 'utf8');
    expect(log).toContain('\tREF-77\tUnder Review\t1\thttps://example.com/77');
  });

  it('preserves Submitted/Won files and snapshots during slimPassedTenders while clearing Inbox-only Passed tenders and pruning orphan agency_names', () => {
    // 1. Ever-Submitted bid moved to Passed
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, cached_dossiers, extracted_text, passed_at)
       VALUES ('t-slim-sub', 't-slim-sub', 'pseb', 'PSEB', 'Submitted Bid', 'Orphan Agency Active', 'https://example.com/sub', 'Passed', '[{"label":"RFP"}]', 'Full RFP text', datetime('now', '-1 day'))`
    ).run();
    db.prepare(
      `INSERT INTO pipeline_audit_logs (id, tender_id, previous_status, new_status) VALUES ('log-sub', 't-slim-sub', 'Preparing Bid', 'Submitted')`
    ).run();
    fs.mkdirSync(path.join(DOSSIERS_DIR, 't-slim-sub'), { recursive: true });
    fs.writeFileSync(path.join(DOSSIERS_DIR, 't-slim-sub', 'RFP.pdf'), 'keep');
    fs.mkdirSync(path.join(PROPOSALS_DIR, 't-slim-sub'), { recursive: true });
    fs.writeFileSync(path.join(PROPOSALS_DIR, 't-slim-sub', 'pack.docx'), 'keep');

    // 2. Inbox-only Passed tender
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, cached_dossiers, bid_brief, gap_report, attachment_urls, extracted_text, passed_at)
       VALUES ('t-slim-inbox', 't-slim-inbox', 'pseb', 'PSEB', 'Inbox Bid', 'Orphan Agency Gone', 'https://example.com/inbox', 'Passed', '[{"label":"Notice"}]', '{"bidMethod":"QCBS"}', '{"score":80}', '["https://x/a.pdf"]', 'temp text', datetime('now', '-1 day'))`
    ).run();
    fs.mkdirSync(path.join(DOSSIERS_DIR, 't-slim-inbox'), { recursive: true });
    fs.writeFileSync(path.join(DOSSIERS_DIR, 't-slim-inbox', 'Notice.pdf'), 'purge');
    fs.mkdirSync(path.join(PROPOSALS_DIR, 't-slim-inbox'), { recursive: true });
    fs.writeFileSync(path.join(PROPOSALS_DIR, 't-slim-inbox', 'draft.docx'), 'purge');

    syncAgencyNames();
    slimPassedTenders(['t-slim-sub', 't-slim-inbox']);

    // Submitted bid kept intact
    const subRow = db.prepare('SELECT cached_dossiers, extracted_text FROM tenders WHERE id = ?').get('t-slim-sub') as {
      cached_dossiers: string;
      extracted_text: string;
    };
    expect(JSON.parse(subRow.cached_dossiers)).toHaveLength(1);
    expect(subRow.extracted_text).toBe('Full RFP text');
    expect(fs.existsSync(path.join(DOSSIERS_DIR, 't-slim-sub', 'RFP.pdf'))).toBe(true);
    expect(fs.existsSync(path.join(PROPOSALS_DIR, 't-slim-sub', 'pack.docx'))).toBe(true);

    // Inbox-only Passed tender thoroughly cleaned
    const inboxRow = db
      .prepare(
        'SELECT cached_dossiers, extracted_text, bid_brief, gap_report, attachment_urls FROM tenders_ps AS tenders WHERE id = ?'
      )
      .get('t-slim-inbox') as {
      cached_dossiers: string;
      extracted_text: string;
      bid_brief: string | null;
      gap_report: string | null;
      attachment_urls: string;
    };
    expect(inboxRow.cached_dossiers).toBe('[]');
    expect(inboxRow.extracted_text).toBe('');
    expect(inboxRow.bid_brief).toBeNull();
    expect(inboxRow.gap_report).toBeNull();
    expect(inboxRow.attachment_urls).toBe('[]');
    expect(fs.existsSync(path.join(DOSSIERS_DIR, 't-slim-inbox'))).toBe(false);
    expect(fs.existsSync(path.join(PROPOSALS_DIR, 't-slim-inbox'))).toBe(false);

    // After deleting t-slim-inbox, pruneOrphanAgencyNames removes 'Orphan Agency Gone' but keeps 'Orphan Agency Active'
    deleteTenders(['t-slim-inbox'], 'user');
    expect(pruneOrphanAgencyNames()).toBeGreaterThanOrEqual(1);
    expect(db.prepare("SELECT 1 FROM agency_names WHERE organization = 'Orphan Agency Gone'").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM agency_names WHERE organization = 'Orphan Agency Active'").get()).toBeDefined();
  });

  it('logs sanitized deletion reasons in removed-tenders.log and blocks moving Submitted/Won/Lost to Passed', () => {
    for (const [id, status] of [
      ['t-guard-sub', 'Submitted'],
      ['t-guard-won', 'Won'],
      ['t-guard-lost', 'Lost']
    ] as const) {
      db.prepare(
        `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, reference_no, title, organization, direct_url, pipeline_status, ingestion_status)
         VALUES (?, ?, 'pseb', 'PSEB', 'REF-NP', 'Post-Submission Bid', 'Ministry', 'https://example.com/np', ?, 'ready')`
      ).run(id, id, status);
      expect(updateTenderStatus(id, 'Passed')).toBe(false);
      const row = db.prepare('SELECT pipeline_status FROM tenders_ps AS tenders WHERE id = ?').get(id) as {
        pipeline_status: string;
      };
      expect(row.pipeline_status).toBe(status);
    }

    const delRes = deleteTenders(['t-guard-sub'], 'user', { userNote: 'Entered\tby\nmistake' });
    expect(delRes.deletedCount).toBe(1);
    const log = fs.readFileSync(logPath, 'utf8');
    expect(log).toContain('\tREF-NP\tSubmitted\t0\thttps://example.com/np\tEntered by mistake');
  });
});
