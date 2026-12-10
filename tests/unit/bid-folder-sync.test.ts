import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CachedDossier, OpportunityStatus, Tender } from '../../src/shared/types.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { STAGE_FOLDERS } from '../../src/server/domain/bidFolderStages.js';
import {
  BID_DOCS_SUBFOLDER,
  BID_FOLDER_LOG,
  BID_FOLDER_MARKER,
  BID_PORTAL_SHORTCUT,
  BidFolderSync,
  findMarkedFolders,
  readMarker,
  saveBidFolderSettings
} from '../../src/server/services/bidFolderSync.js';

function makeTender(id: string, status: OpportunityStatus, docs: CachedDossier[] = []): Tender {
  return {
    id,
    title: 'Supply of IT Equipment',
    reference_no: 'KPITB-123',
    direct_url: 'https://example.gov.pk/tender/1',
    pipeline_status: status,
    cached_dossiers: docs
  } as unknown as Tender;
}

function doc(name: string, sha: string): CachedDossier {
  return {
    label: name,
    localPath: `/api/dossiers/t1/${encodeURIComponent(name)}`,
    originalUrl: 'https://example.gov.pk/x',
    mimeType: 'application/pdf',
    sha256: sha
  };
}

describe('OneDrive bid folder sync', () => {
  let root: string;
  const tenders = new Map<string, Tender>();
  const files = new Map<string, Buffer>();
  const recycle = vi.fn(async (dir: string) => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let sync: BidFolderSync;
  const adopt = vi.fn((id: string, status: OpportunityStatus, _note: string) => {
    const t = tenders.get(id);
    if (!t) return null;
    const updated = { ...t, pipeline_status: status } as Tender;
    tenders.set(id, updated);
    return updated;
  });

  beforeEach(() => {
    initDatabase();
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'bid_folders_%'").run();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-bid-root-'));
    for (const stage of STAGE_FOLDERS) fs.mkdirSync(path.join(root, stage));
    saveBidFolderSettings({ enabled: true, root });
    tenders.clear();
    files.clear();
    recycle.mockClear();
    adopt.mockClear();
    sync = new BidFolderSync({
      getTender: id => tenders.get(id) ?? null,
      readDossier: (_id, d) => files.get(d.sha256) ?? null,
      recycle,
      openInExplorer: () => {},
      adoptStatus: adopt,
      now: () => new Date('2026-12-04T12:00:00Z')
    });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const folderOf = (id: string) => findMarkedFolders(root).get(id);

  it('does nothing while the feature is off', async () => {
    saveBidFolderSettings({ enabled: false });
    tenders.set('t1', makeTender('t1', 'Under Review'));
    expect(await sync.onStatusChanged('t1')).toBeNull();
    expect(fs.readdirSync(path.join(root, 'To Be Decided'))).toEqual([]);
  });

  it('creates the folder in To Be Decided with documents, a shortcut and a marker when tracked', async () => {
    files.set('a', Buffer.from('notice'));
    tenders.set('t1', makeTender('t1', 'Under Review', [doc('Notice.pdf', 'a')]));
    const status = await sync.onStatusChanged('t1');
    const folder = path.join(root, 'To Be Decided', 'Supply of IT Equipment (KPITB-123)');
    expect(status).toMatchObject({ state: 'ok', path: folder });
    expect(fs.readFileSync(path.join(folder, BID_DOCS_SUBFOLDER, 'Notice.pdf'), 'utf8')).toBe('notice');
    expect(fs.readFileSync(path.join(folder, BID_PORTAL_SHORTCUT), 'utf8')).toContain('URL=https://example.gov.pk');
    expect(readMarker(folder)).toMatchObject({ tenderId: 't1', copied: [{ sha256: 'a', name: 'Notice.pdf' }] });
  });

  it('adds new documents later, never overwrites, and never re-copies a file the operator deleted', async () => {
    files.set('a', Buffer.from('notice'));
    tenders.set('t1', makeTender('t1', 'Under Review', [doc('Notice.pdf', 'a')]));
    await sync.onStatusChanged('t1');
    const docsDir = path.join(folderOf('t1')!, BID_DOCS_SUBFOLDER);

    fs.unlinkSync(path.join(docsDir, 'Notice.pdf'));
    files.set('b', Buffer.from('corrigendum v2'));
    tenders.set('t1', makeTender('t1', 'Preparing Bid', [doc('Notice.pdf', 'a'), doc('Notice.pdf', 'b')]));
    fs.writeFileSync(path.join(docsDir, 'Notice.pdf'), 'my own edited copy');
    await sync.sweep();

    expect(fs.readFileSync(path.join(docsDir, 'Notice.pdf'), 'utf8')).toBe('my own edited copy');
    expect(fs.readFileSync(path.join(docsDir, 'Notice (2).pdf'), 'utf8')).toBe('corrigendum v2');
    expect(fs.readdirSync(docsDir).sort()).toEqual(['Notice (2).pdf', 'Notice.pdf']);
  });

  it('finds a folder the operator moved and renamed, and leaves Won/Lost alone', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    await sync.onStatusChanged('t1');
    const moved = path.join(root, 'Planned', 'DNK-26-011 IT Equipment');
    fs.renameSync(folderOf('t1')!, moved);
    expect(sync.getStatus('t1')).toMatchObject({ state: 'ok', path: moved });

    tenders.set('t1', makeTender('t1', 'Won'));
    await sync.onStatusChanged('t1');
    expect(folderOf('t1')).toBe(path.join(root, 'Closed', 'DNK-26-011 IT Equipment'));
    expect(recycle).not.toHaveBeenCalled();
  });

  it('sends the whole folder, including the operator’s files, to the Recycle Bin on Pass and logs it', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    await sync.onStatusChanged('t1');
    const folder = folderOf('t1')!;
    fs.writeFileSync(path.join(folder, 'my notes.docx'), 'mine');

    tenders.set('t1', makeTender('t1', 'Passed'));
    expect(await sync.onStatusChanged('t1')).toMatchObject({ state: 'none' });
    expect(recycle).toHaveBeenCalledWith(`${folder}.removing`);
    expect(fs.existsSync(folder)).toBe(false);
    const log = fs.readFileSync(path.join(root, BID_FOLDER_LOG), 'utf8');
    expect(log).toContain('\tremoved\tt1\tKPITB-123\tSupply of IT Equipment\tPassed\t');
  });

  it('leaves the folder alone when a bid goes back to the Inbox or Watching, and reuses it when tracked again', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    await sync.onStatusChanged('t1');
    const folder = folderOf('t1');
    for (const status of ['New Opportunity', 'Watching'] as const) {
      tenders.set('t1', makeTender('t1', status));
      await sync.onStatusChanged('t1');
      await sync.sweep();
      expect(folderOf('t1')).toBe(folder);
    }
    tenders.set('t1', makeTender('t1', 'Under Review'));
    await sync.onStatusChanged('t1');
    expect(folderOf('t1')).toBe(folder);
    expect(recycle).not.toHaveBeenCalled();
  });

  it('never recycles from the sweep: a bid passed elsewhere only reports a mismatch', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    await sync.onStatusChanged('t1');
    const folder = folderOf('t1')!;
    tenders.set('t1', makeTender('t1', 'Passed')); // e.g. a restore or an automatic change, not the operator's Pass
    await sync.sweep();
    expect(fs.existsSync(folder)).toBe(true);
    expect(recycle).not.toHaveBeenCalled();
    expect(sync.getStatus('t1')).toMatchObject({ state: 'mismatch', path: folder });
    expect(sync.summary().errors).toHaveLength(1);
  });

  it('skips the first sweep after a backup restore', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    await sync.onStatusChanged('t1');
    tenders.set('t2', makeTender('t2', 'Under Review'));
    (await import('../../src/server/services/bidFolderSettings.js')).setPending(['t2']);
    sync.skipNextSweep();
    expect(await sync.sweep()).toEqual({ checked: 0, errors: 0 });
    expect(folderOf('t2')).toBeUndefined();
    await sync.sweep();
    expect(folderOf('t2')).toBeDefined();
  });

  it('reports a missing stage folder instead of creating it', async () => {
    fs.rmdirSync(path.join(root, 'To Be Decided'));
    tenders.set('t1', makeTender('t1', 'Under Review'));
    const status = await sync.onStatusChanged('t1');
    expect(status).toMatchObject({ state: 'error' });
    expect(status?.message).toContain('"To Be Decided" is missing');
    expect(fs.existsSync(path.join(root, 'To Be Decided'))).toBe(false);
  });

  it('cleans tabs and line breaks from every log field, and queues a line it cannot write yet', async () => {
    const t = {
      ...makeTender('t1', 'Under Review'),
      reference_no: 'KP\tITB\n9',
      title: 'Line one\r\nline\ttwo'
    } as Tender;
    tenders.set('t1', t);
    await sync.onStatusChanged('t1');
    const logPath = path.join(root, BID_FOLDER_LOG);
    fs.mkdirSync(logPath); // a folder in the log's place makes the append fail
    tenders.set('t1', { ...t, pipeline_status: 'Passed' } as Tender);
    await sync.onStatusChanged('t1');
    expect(folderOf('t1')).toBeUndefined();
    fs.rmdirSync(logPath);
    await sync.sweep();
    const cols = fs.readFileSync(logPath, 'utf8').trimEnd().split('\t');
    expect(cols).toHaveLength(7);
    expect(cols.slice(0, 6)).toEqual([
      '2026-12-04T12:00:00.000Z',
      'removed',
      't1',
      'KP ITB 9',
      'Line one line two',
      'Passed'
    ]);
    await sync.sweep();
    expect(fs.readFileSync(logPath, 'utf8').trimEnd().split('\n')).toHaveLength(1);
  });

  it('renames a folder left as “.removing” back to its name', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    await sync.onStatusChanged('t1');
    const folder = folderOf('t1')!;
    fs.renameSync(folder, `${folder}.removing`);
    await sync.sweep();
    expect(folderOf('t1')).toBe(folder);
    expect(sync.getStatus('t1').message).toContain('interrupted removal');
  });

  it('keeps the folder and reports an error when a file is locked, then retries on the next sweep', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    await sync.onStatusChanged('t1');
    const folder = folderOf('t1')!;
    tenders.set('t1', makeTender('t1', 'Passed'));
    recycle.mockImplementationOnce(async () => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    });
    const failed = await sync.onStatusChanged('t1');
    expect(failed).toMatchObject({ state: 'error' });
    expect(failed?.message).toContain('a file is open');
    expect(fs.existsSync(folder)).toBe(true);

    await sync.sweep();
    expect(fs.existsSync(folder)).toBe(false);
  });

  it('never removes folders without its marker, or a folder outside the root', async () => {
    const handMade = path.join(root, 'To Be Decided', 'DNK-26-002 PEIMA QAT');
    fs.mkdirSync(handMade);
    fs.writeFileSync(path.join(handMade, 'tender.md'), 'tender_ids: DNK-26-002');
    tenders.set('t1', makeTender('t1', 'Passed'));
    await sync.sweep();
    expect(fs.existsSync(handMade)).toBe(true);
    expect(recycle).not.toHaveBeenCalled();
  });

  it('gives two listings with the same title and reference one folder (one opportunity)', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    tenders.set('t2', makeTender('t2', 'Under Review'));
    await sync.onStatusChanged('t1');
    await sync.onStatusChanged('t2');
    expect(folderOf('t2')).toBe(folderOf('t1'));
    expect(fs.readdirSync(path.join(root, 'To Be Decided'))).toEqual(['Supply of IT Equipment (KPITB-123)']);
  });

  it('links an existing hand-made folder without duplicating documents already in it', async () => {
    const existing = path.join(root, 'To Be Decided', 'DNK-26-005 Sindh STEAM Events 2027');
    fs.mkdirSync(path.join(existing, BID_DOCS_SUBFOLDER), { recursive: true });
    fs.writeFileSync(path.join(existing, BID_DOCS_SUBFOLDER, 'Bidding_Document.pdf'), 'same bytes');
    const sameBytes = Buffer.from('same bytes');
    const sha = (await import('crypto')).createHash('sha256').update(sameBytes).digest('hex');
    files.set(sha, sameBytes);
    files.set('new', Buffer.from('new doc'));
    tenders.set('t1', makeTender('t1', 'Preparing Bid', [doc('Bidding Document.pdf', sha), doc('BOQ.pdf', 'new')]));

    await sync.linkExistingFolder('t1', existing);
    expect(fs.readdirSync(path.join(existing, BID_DOCS_SUBFOLDER)).sort()).toEqual(['BOQ.pdf', 'Bidding_Document.pdf']);
    expect(fs.existsSync(path.join(existing, BID_FOLDER_MARKER))).toBe(true);
    await expect(sync.linkExistingFolder('t1', os.tmpdir())).rejects.toThrow(/inside the bid folder location/);
  });

  it('reads only 01 Tender Documents when linking, and cleans old copied lists once', async () => {
    const existing = path.join(root, 'To Be Decided', 'DNK-26-007 Hand made');
    fs.mkdirSync(path.join(existing, BID_DOCS_SUBFOLDER), { recursive: true });
    fs.writeFileSync(path.join(existing, 'tender.md'), 'operator notes');
    fs.writeFileSync(path.join(existing, BID_DOCS_SUBFOLDER, 'RFP.pdf'), 'rfp');
    tenders.set('t1', makeTender('t1', 'Won'));
    await sync.linkExistingFolder('t1', existing);
    expect(readMarker(existing)?.copied.map(c => c.name)).toEqual([path.join(BID_DOCS_SUBFOLDER, 'RFP.pdf')]);

    // A marker written by the old linking, which hashed the whole folder.
    const { writeMarker } = await import('../../src/server/services/bidFolderFs.js');
    const marker = readMarker(existing)!;
    const legacy = [
      ...marker.copied,
      { sha256: 'x1', name: 'tender.md' },
      { sha256: 'x2', name: 'DNK-26-007 Executive Summary.pdf' },
      { sha256: 'x3', name: BID_PORTAL_SHORTCUT },
      { sha256: 'x4', name: path.join('02 Working', 'draft.docx') },
      { sha256: 'x5', name: 'Notice.pdf' }
    ];
    writeMarker(existing, { ...marker, copied: legacy });
    await sync.sweep();
    expect(readMarker(existing)?.copied.map(c => c.sha256)).toEqual([marker.copied[0].sha256, 'x5']);
    writeMarker(existing, { ...marker, copied: legacy });
    await sync.sweep(); // one time only
    expect(readMarker(existing)?.copied).toHaveLength(legacy.length);
    expect(fs.readFileSync(path.join(existing, 'tender.md'), 'utf8')).toBe('operator notes');
  });

  it('links a folder without copying today’s documents, but copies later ones', async () => {
    const applied = path.join(root, 'Planned', 'UNDP Tender');
    fs.mkdirSync(applied);
    files.set('a', Buffer.from('rfp'));
    tenders.set('t1', makeTender('t1', 'Submitted', [doc('RFP.pdf', 'a')]));
    await sync.linkExistingFolder('t1', applied, { copyDocuments: false });
    await sync.sweep();
    expect(fs.existsSync(path.join(applied, BID_DOCS_SUBFOLDER))).toBe(false);

    files.set('b', Buffer.from('addendum'));
    tenders.set('t1', makeTender('t1', 'Submitted', [doc('RFP.pdf', 'a'), doc('Addendum.pdf', 'b')]));
    await sync.sweep();
    expect(fs.readdirSync(path.join(applied, BID_DOCS_SUBFOLDER))).toEqual(['Addendum.pdf']);
  });

  it('reports a missing location instead of creating folders elsewhere', async () => {
    saveBidFolderSettings({ root: path.join(root, 'does-not-exist') });
    tenders.set('t1', makeTender('t1', 'Under Review'));
    const status = await sync.onStatusChanged('t1');
    expect(status).toMatchObject({ state: 'error' });
    expect(fs.existsSync(path.join(root, 'does-not-exist'))).toBe(false);
    expect(sync.summary()).toMatchObject({ pending: 1, settings: { rootExists: false } });
  });

  it('leaves the folder of a deleted tender alone', async () => {
    tenders.set('t1', makeTender('t1', 'Under Review'));
    await sync.onStatusChanged('t1');
    tenders.delete('t1');
    await sync.sweep();
    expect(folderOf('t1')).toBeDefined();
  });

  it('copies newly attached corrigenda immediately via onDocumentsUpdated', async () => {
    files.set('a', Buffer.from('notice'));
    tenders.set('t1', makeTender('t1', 'Under Review', [doc('Notice.pdf', 'a')]));
    await sync.onStatusChanged('t1');

    files.set('b', Buffer.from('corrigendum-1'));
    tenders.set('t1', makeTender('t1', 'Under Review', [doc('Notice.pdf', 'a'), doc('Corrigendum-1.pdf', 'b')]));
    await sync.onDocumentsUpdated('t1');

    const docsDir = path.join(folderOf('t1')!, BID_DOCS_SUBFOLDER);
    expect(fs.readFileSync(path.join(docsDir, 'Corrigendum-1.pdf'), 'utf8')).toBe('corrigendum-1');
  });

  it('recycles pre-submission folders on explicit delete, but keeps Submitted, Won, and Lost folders untouched', async () => {
    const pre = makeTender('t-pre', 'Preparing Bid');
    tenders.set('t-pre', pre);
    await sync.onStatusChanged('t-pre');
    expect(folderOf('t-pre')).toBeDefined();

    await sync.onTenderDeleted(pre);
    expect(folderOf('t-pre')).toBeUndefined();
    expect(recycle).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(path.join(root, BID_FOLDER_LOG), 'utf8')).toContain('\tdeleted\t');

    recycle.mockClear();
    for (const [id, status] of [
      ['t-sub', 'Submitted'],
      ['t-won', 'Won'],
      ['t-lost', 'Lost']
    ] as const) {
      const folder = path.join(root, 'Planned', `Bid-${id}`);
      fs.mkdirSync(folder, { recursive: true });
      const t = makeTender(id, status);
      tenders.set(id, t);
      const { writeMarker } = await import('../../src/server/services/bidFolderFs.js');
      writeMarker(folder, {
        app: 'tender-tracker',
        version: 1,
        tenderId: id,
        title: t.title,
        reference: t.reference_no,
        createdAt: '2026-12-04T12:00:00Z',
        copied: []
      });

      await sync.onTenderDeleted(t);
      expect(fs.existsSync(folder)).toBe(true);
    }
    expect(recycle).not.toHaveBeenCalled();
  });
});
