import { beforeEach, describe, expect, it } from 'vitest';
import {
  acceptAlert,
  AlertDecisionError,
  proposeLaterDeadline,
  countPendingAlerts,
  db,
  getTenderById,
  initDatabase,
  listAlerts,
  recordCorrigendumFieldAlert,
  recordDeadlineExtension,
  recordScopeCorrigendum,
  rejectAlert,
  setTenderProvenance
} from '../../src/server/db/index.js';
import {
  backfillAlertsFromCorrigendumLogs,
  backfillEarlierDeadlineAlerts
} from '../../src/server/db/schemaAlertMigrations.js';
import { formatClosingDate } from '../../src/server/domain/dateTimeResolvers.js';
import { applyDocumentResultToTender } from '../../src/server/services/documentApply.js';
import type { DocumentExtractionResult } from '../../src/server/services/documentExtractor.js';

const ID = 't-alerts-1';
const OLD_ISO = '2027-01-10T06:00:00.000Z';
const NEW_ISO = '2027-01-20T06:00:00.000Z';
const EARLY_ISO = '2027-01-05T06:00:00.000Z';
const OLD = formatClosingDate(OLD_ISO);
const NEW = formatClosingDate(NEW_ISO);
const EARLY = formatClosingDate(EARLY_ISO);

function addTender(closingIso = OLD_ISO) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url,
                          pipeline_status, ingestion_status, closing_date, closing_date_formatted, deadline_source,
                          cached_dossiers)
     VALUES (?, ?, 'Road works', 'Works Department', 'sppra', 'SPPRA', 'https://example.com/t',
             'Shortlisted', 'ready', ?, ?, 'html_row', ?)`
  ).run(
    ID,
    ID,
    closingIso,
    formatClosingDate(closingIso),
    JSON.stringify([
      {
        label: 'RFP',
        localPath: `/api/dossiers/${ID}/rfp.pdf`,
        originalUrl: 'u1',
        mimeType: 'application/pdf',
        sha256: 'a'
      },
      {
        label: 'Corrigendum 1',
        localPath: `/api/dossiers/${ID}/corr.pdf`,
        originalUrl: 'u2',
        mimeType: 'application/pdf',
        sha256: 'b',
        docType: 'corrigendum'
      }
    ])
  );
}

const tender = () => getTenderById(ID)!;

/** A corrigendum file as the document extractor reads it (no AI involved). */
const corrigendumReading: DocumentExtractionResult = {
  referenceNo: null,
  organization: '',
  title: '',
  closingDateISO: NEW_ISO,
  closingDateFormatted: NEW,
  estimatedValue: null,
  summaryScope: '',
  isCorrigendum: true,
  extractionMethod: 'local_text_regex',
  confidence: 'high',
  docType: 'corrigendum',
  scopeText: '',
  isCancellation: false,
  anchoredDeadlines: [NEW_ISO],
  canAutoExpire: true,
  needsVision: false,
  textChars: 500
};
const onlyPending = () => listAlerts({ status: 'pending', tenderId: ID });

describe('Alerts storage', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare('DELETE FROM corrigendum_logs WHERE tender_id = ?').run(ID);
    addTender();
  });

  it('holds a later deadline from a re-scan as a pending alert, once, without changing the tender', () => {
    expect(proposeLaterDeadline(ID, NEW_ISO, NEW, OLD)).toBe(true);
    const [alert] = onlyPending();
    expect(alert.change_type).toBe('deadline_extension');
    expect(alert.applied_at_detection).toBe(false);
    expect(alert.changes).toEqual([
      expect.objectContaining({ field: 'closing_date', old_iso: OLD_ISO, new_iso: NEW_ISO, new_value: NEW })
    ]);
    expect(alert.notice_files.map(f => f.label)).toEqual(['Corrigendum 1']);
    expect(tender().closing_date).toBe(OLD_ISO);
    expect(tender().has_corrigendum).toBe(1);

    expect(proposeLaterDeadline(ID, NEW_ISO, NEW, OLD)).toBe(false);
    expect(onlyPending()).toHaveLength(1);
  });

  it('accept writes the held deadline, sets a corrigendum source and clears the amended flag', () => {
    proposeLaterDeadline(ID, NEW_ISO, NEW, OLD);
    const { alert, needsDocumentRefresh } = acceptAlert(onlyPending()[0].id);
    expect(needsDocumentRefresh).toBe(false);
    expect(alert.status).toBe('accepted');
    expect(alert.decided_at).toBeTruthy();
    expect(alert.decision_note).toContain('Accepted by you');
    const t = tender();
    expect(t.closing_date).toBe(NEW_ISO);
    expect(t.deadline_source).toBe('corrigendum_doc');
    expect(t.deadline_confidence).toBe('high');
    expect(t.has_corrigendum).toBe(0);
    expect(listAlerts({ status: 'done', tenderId: ID })).toHaveLength(1);
  });

  it('edit then accept writes the corrected date', () => {
    recordDeadlineExtension(ID, OLD, NEW, NEW_ISO);
    const { alert } = acceptAlert(onlyPending()[0].id, [{ field: 'closing_date', value: '25 Jan 2027, 11:00 AM' }]);
    expect(tender().closing_date).toBe('2027-01-25T06:00:00.000Z');
    expect(alert.changes[0]).toEqual(
      expect.objectContaining({ applied: true, accepted_value: tender().closing_date_formatted })
    );
  });

  it('a date that cannot be read is refused and nothing is written', () => {
    recordDeadlineExtension(ID, OLD, NEW, NEW_ISO);
    const id = onlyPending()[0].id;
    expect(() => acceptAlert(id, [{ field: 'closing_date', value: 'sometime soon' }])).toThrow(AlertDecisionError);
    expect(onlyPending()).toHaveLength(1);
    expect(tender().closing_date).toBe(OLD_ISO);
  });

  it('reject keeps the stored deadline and a later scan does not bring the date back', () => {
    proposeLaterDeadline(ID, NEW_ISO, NEW, OLD);
    const alert = rejectAlert(onlyPending()[0].id);
    expect(alert.status).toBe('rejected');
    expect(alert.decision_note).toContain('left unchanged');
    expect(tender().closing_date).toBe(OLD_ISO);
    expect(tender().has_corrigendum).toBe(0);

    expect(proposeLaterDeadline(ID, NEW_ISO, NEW, OLD)).toBe(false);
    expect(tender().closing_date).toBe(OLD_ISO);
    expect(onlyPending()).toHaveLength(0);
  });

  it('a deadline moved earlier waits in Alerts and is applied only on accept', () => {
    setTenderProvenance(ID, { needs_review: 1, review_reason: `deadline_moved_earlier: ${OLD} → ${EARLY}` });
    const [alert] = onlyPending();
    expect(alert.change_type).toBe('deadline_moved_earlier');
    expect(alert.applied_at_detection).toBe(false);
    expect(tender().closing_date).toBe(OLD_ISO);

    acceptAlert(alert.id);
    const t = tender();
    expect(t.closing_date).toBe(EARLY_ISO);
    expect(t.needs_review).toBe(0);
    expect(t.review_reason).toBeNull();
  });

  it('rejecting an earlier deadline keeps the tender and stops the same flag coming back', () => {
    const reason = `deadline_moved_earlier: ${OLD} → ${EARLY}`;
    setTenderProvenance(ID, { needs_review: 1, review_reason: reason });
    rejectAlert(onlyPending()[0].id);
    expect(tender().closing_date).toBe(OLD_ISO);
    expect(tender().needs_review).toBe(0);

    setTenderProvenance(ID, { needs_review: 1, review_reason: reason });
    expect(tender().needs_review).toBe(0);
    expect(onlyPending()).toHaveLength(0);
  });

  it('an addendum accept asks for a document refresh and marks proposal drafts stale', () => {
    db.prepare(
      `INSERT INTO proposal_drafts (id, tender_id, pack_type, title, content_markdown, status)
       VALUES ('pd-alert-1', ?, 'pack1_gonogo', 'Go/No-Go', '# x', 'draft')`
    ).run(ID);
    recordScopeCorrigendum(ID, 'Addendum 1: revised BOQ');
    db.prepare('UPDATE proposal_drafts SET is_stale = 0 WHERE tender_id = ?').run(ID);
    const result = acceptAlert(onlyPending()[0].id);
    expect(result.needsDocumentRefresh).toBe(true);
    const draft = db.prepare('SELECT is_stale FROM proposal_drafts WHERE id = ?').get('pd-alert-1') as {
      is_stale: number;
    };
    expect(draft.is_stale).toBe(1);

    recordScopeCorrigendum(ID, 'Addendum 1: revised BOQ');
    expect(onlyPending()).toHaveLength(0);
  });

  it('a corrigendum file joins the waiting re-scan alert, holds its deadline, and is not proposed twice', () => {
    proposeLaterDeadline(ID, NEW_ISO, NEW, OLD);
    const reading = {
      ...corrigendumReading,
      extractedText: 'Pre-bid meeting is rescheduled to 15-01-2027 at 10:00 AM. Bid security revised to Rs. 300,000.'
    };
    applyDocumentResultToTender(tender(), reading);
    applyDocumentResultToTender(tender(), reading);
    const [alert] = onlyPending();
    expect(onlyPending()).toHaveLength(1);
    expect(alert.changes.map(c => c.field)).toEqual(['closing_date', 'pre_bid_meeting', 'bid_security']);
    expect(tender().closing_date).toBe(OLD_ISO);
    expect(tender().deadline_source).toBe('html_row');

    // Untick the bid security line: the deadline is written, the pre-bid date kept in the history.
    const { alert: done } = acceptAlert(alert.id, [{ field: 'bid_security', apply: false }]);
    expect(tender().closing_date).toBe(NEW_ISO);
    expect(done.changes.map(c => c.applied)).toEqual([true, true, false]);
    applyDocumentResultToTender(tender(), reading);
    expect(onlyPending()).toHaveLength(0);
  });

  it('a corrigendum file with no waiting alert opens one; text it cannot read still proposes the deadline', () => {
    expect(recordCorrigendumFieldAlert(ID, [])).toBe('skipped');
    applyDocumentResultToTender(tender(), { ...corrigendumReading, extractedText: '%%%' });
    const [alert] = onlyPending();
    expect(alert.change_type).toBe('deadline_extension');
    expect(alert.applied_at_detection).toBe(false);
    expect(alert.changes.map(c => c.field)).toEqual(['closing_date']);
    expect(tender().closing_date).toBe(OLD_ISO);
  });

  it('an alert can only be decided once', () => {
    recordScopeCorrigendum(ID, 'Addendum 2');
    const id = onlyPending()[0].id;
    rejectAlert(id);
    expect(() => acceptAlert(id)).toThrow(/already decided/);
    expect(countPendingAlerts()).toBe(0);
  });

  it('migration backfill: unacknowledged logs become pending, acknowledged ones done, flags become alerts', () => {
    db.prepare(
      `INSERT INTO corrigendum_logs (id, tender_id, change_type, previous_value, new_value, is_acknowledged, status, proposed_changes)
       VALUES ('legacy-1', ?, 'deadline_extension', ?, ?, 0, NULL, '[]'),
              ('legacy-2', ?, 'scope_revision', NULL, 'Addendum', 1, NULL, '[]')`
    ).run(ID, OLD, NEW, ID);
    db.prepare(`UPDATE tenders SET needs_review = 1, review_reason = ? WHERE id = ?`).run(
      `deadline_moved_earlier: ${OLD} → ${EARLY}`,
      ID
    );
    backfillAlertsFromCorrigendumLogs(db);
    expect(backfillEarlierDeadlineAlerts(db)).toBe(1);
    expect(backfillEarlierDeadlineAlerts(db)).toBe(0);

    const pending = onlyPending();
    expect(pending.map(a => a.change_type).sort()).toEqual(['deadline_extension', 'deadline_moved_earlier']);
    const legacy = pending.find(a => a.id === 'legacy-1')!;
    expect(legacy.applied_at_detection).toBe(true);
    expect(legacy.changes[0]).toEqual(expect.objectContaining({ old_iso: OLD_ISO, new_iso: NEW_ISO }));
    expect(listAlerts({ status: 'done', tenderId: ID }).map(a => a.id)).toEqual(['legacy-2']);
  });
});
