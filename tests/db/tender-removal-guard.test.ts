import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { db, initDatabase } from '../../src/server/db/index.js';
import { deleteTenders } from '../../src/server/db/repositories/tenderLifecycleRepo.js';
import { LOGS_DIR } from '../../src/server/domain/paths.js';
import {
  appendRemovalLog,
  formatRemovalLine,
  REMOVAL_LOG_FILE,
  REMOVAL_LOG_MAX_BYTES,
  isOperatorEngaged
} from '../../src/server/domain/tenderRemoval.js';

const IDS = ['t-guard-viewed', 't-guard-plain', 't-guard-user'];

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
    }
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
});
