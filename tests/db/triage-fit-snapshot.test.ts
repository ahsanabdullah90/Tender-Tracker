import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  getFitExamples,
  getTenderById,
  initDatabase,
  listFitDisagreements,
  listTriageDecisions,
  listTriageTrainingData,
  recordTriageDecision
} from '../../src/server/db/index.js';
import { LATEST_SCHEMA_VERSION } from '../../src/server/db/schema.js';

const PREFIX = 't-snap-';

function insertTender(id: string, fitScore: number | null, status = 'New Opportunity') {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, attachment_urls, domain_tracks, matched_keywords, match_score,
       fit_score, fit_reason, fit_checked_at)
     VALUES (?, ?, 'ppra', 'PPRA', 'Snapshot tender', 'Works Dept', 'https://example.com/t',
       '2099-01-15T09:00:00.000Z', ?, 'ready', '[]', '["Solar"]', '[]', 70, ?, ?, ?)`
  ).run(id, id, status, fitScore, fitScore === null ? null : 'Fits well', fitScore === null ? null : '2026-12-01');
}

function setFit(id: string, score: number) {
  db.prepare('UPDATE tenders_ps SET fit_score = ?, fit_reason = ? WHERE id = ?').run(score, 'Now different', id);
}

describe('triage decision fit snapshot and undo', () => {
  const cleanup = () => {
    db.prepare(`DELETE FROM triage_decisions WHERE tender_id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('adds the snapshot and undone columns without touching old rows', () => {
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(23);
    const cols = (db.prepare('PRAGMA table_info(triage_decisions)').all() as { name: string }[]).map(c => c.name);
    expect(cols).toEqual(expect.arrayContaining(['fit_score', 'fit_reason', 'fit_checked_at', 'undone_at']));
    insertTender(`${PREFIX}old`, 80);
    db.prepare(
      `INSERT INTO triage_decisions (id, tender_id, decision, previous_status, new_status) VALUES (?, ?, 'pass', 'New Opportunity', 'Passed')`
    ).run(`${PREFIX}oldrow`, `${PREFIX}old`);
    const [row] = listTriageDecisions({ tenderId: `${PREFIX}old` });
    expect(row).toMatchObject({ fit_score: null, fit_reason: null, fit_checked_at: null, undone_at: null });
  });

  it('stores the tender fit at decision time', () => {
    insertTender(`${PREFIX}1`, 82);
    recordTriageDecision(getTenderById(`${PREFIX}1`)!, 'Passed');
    const [row] = listTriageDecisions({ tenderId: `${PREFIX}1` });
    expect(row).toMatchObject({ fit_score: 82, fit_reason: 'Fits well', fit_checked_at: '2026-12-01' });
  });

  it('uses the snapshot for disagreements, falls back to the current fit for old rows, and flags a changed view', () => {
    insertTender(`${PREFIX}snap`, 85);
    recordTriageDecision(getTenderById(`${PREFIX}snap`)!, 'Passed');
    setFit(`${PREFIX}snap`, 30); // the AI later changed its mind

    insertTender(`${PREFIX}legacy`, 90);
    db.prepare(
      `INSERT INTO triage_decisions (id, tender_id, decision, previous_status, new_status) VALUES (?, ?, 'pass', 'New Opportunity', 'Passed')`
    ).run(`${PREFIX}legacyrow`, `${PREFIX}legacy`);

    const items = listFitDisagreements().items.filter(i => i.tenderId.startsWith(PREFIX));
    const snap = items.find(i => i.tenderId === `${PREFIX}snap`)!;
    const legacy = items.find(i => i.tenderId === `${PREFIX}legacy`)!;
    expect(snap).toMatchObject({ fitScore: 85, fitReason: 'Fits well', fitChanged: true, kind: 'false_positive' });
    expect(legacy).toMatchObject({ fitScore: 90, fitChanged: false, kind: 'false_positive' });
  });

  it('marks a decision undone when Undo restores it within seconds, and ignores it everywhere', () => {
    insertTender(`${PREFIX}u`, 85);
    recordTriageDecision(getTenderById(`${PREFIX}u`)!, 'Passed');
    const passed = { ...getTenderById(`${PREFIX}u`)!, pipeline_status: 'Passed' as const };
    recordTriageDecision(passed, 'New Opportunity'); // the Undo toast

    const rows = listTriageDecisions({ tenderId: `${PREFIX}u` });
    expect(rows.find(r => r.decision === 'pass')!.undone_at).toBeTruthy();
    expect(rows.find(r => r.decision === 'restore')!.undone_at).toBeNull();
    expect(listFitDisagreements().items.some(i => i.tenderId === `${PREFIX}u`)).toBe(false);
    expect(listTriageTrainingData().some(d => d.tenderId === `${PREFIX}u` && d.decision === 'pass')).toBe(false);
  });

  it('keeps a decision that is restored later than the undo window', () => {
    insertTender(`${PREFIX}late`, 85);
    recordTriageDecision(getTenderById(`${PREFIX}late`)!, 'Passed');
    db.prepare(`UPDATE triage_decisions SET decided_at = datetime('now', '-60 seconds') WHERE tender_id = ?`).run(
      `${PREFIX}late`
    );
    recordTriageDecision({ ...getTenderById(`${PREFIX}late`)!, pipeline_status: 'Passed' }, 'New Opportunity');
    const pass = listTriageDecisions({ tenderId: `${PREFIX}late` }).find(r => r.decision === 'pass')!;
    expect(pass.undone_at).toBeNull();
    expect(listTriageTrainingData().some(d => d.tenderId === `${PREFIX}late` && d.decision === 'pass')).toBe(true);
  });

  it('prefers the decision fit_score snapshot and includes fitSector and fitWorkType in training data (2C)', () => {
    insertTender(`${PREFIX}train`, 84);
    db.prepare(`UPDATE tenders_ps SET fit_sector = 'Education', fit_work_type = 'Consultancy' WHERE id = ?`).run(
      `${PREFIX}train`
    );
    recordTriageDecision(getTenderById(`${PREFIX}train`)!, 'Under Review');
    setFit(`${PREFIX}train`, 42); // later tender re-score must not overwrite the decision snapshot

    const sample = listTriageTrainingData().find(d => d.tenderId === `${PREFIX}train`);
    expect(sample).toMatchObject({
      tenderId: `${PREFIX}train`,
      fitScore: 84,
      fitSector: 'Education',
      fitWorkType: 'Consultancy'
    });
  });

  it('excludes operational passes from fit disagreements and fit examples while keeping scope pass reasons', () => {
    insertTender(`${PREFIX}op`, 88);
    insertTender(`${PREFIX}scope`, 88);
    db.prepare('UPDATE tenders SET title = ? WHERE id = ?').run('Snapshot Op Pass Tender', `${PREFIX}op`);
    db.prepare('UPDATE tenders SET title = ? WHERE id = ?').run('Snapshot Scope Pass Tender', `${PREFIX}scope`);

    recordTriageDecision(getTenderById(`${PREFIX}op`)!, 'Passed', { pass_reason: 'Deadline too tight' });
    recordTriageDecision(getTenderById(`${PREFIX}scope`)!, 'Passed', { pass_reason: 'Out of scope — construction' });

    const items = listFitDisagreements().items.filter(i => i.tenderId.startsWith(PREFIX));
    expect(items.some(i => i.tenderId === `${PREFIX}op`)).toBe(false);
    expect(items.find(i => i.tenderId === `${PREFIX}scope`)).toMatchObject({
      kind: 'false_positive',
      passReason: 'Out of scope — construction'
    });

    const examples = getFitExamples(50);
    expect(examples.passed).not.toContain('Snapshot Op Pass Tender');
    expect(examples.passed).toContain('Snapshot Scope Pass Tender');
  });
});
