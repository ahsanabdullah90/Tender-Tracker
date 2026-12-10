import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpportunityStatus, Tender } from '../../src/shared/types.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import {
  STAGE_FOLDERS,
  stageForStatus,
  stageOfFolder,
  statusForStage
} from '../../src/server/domain/bidFolderStages.js';
import { BidFolderSync, findMarkedFolders, saveBidFolderSettings } from '../../src/server/services/bidFolderSync.js';
import { CLOSED_ON_ONEDRIVE, MOVED_ON_ONEDRIVE_NOTE } from '../../src/server/services/bidFolderStageSync.js';

const makeTender = (id: string, status: OpportunityStatus) =>
  ({
    id,
    title: 'Solar Schools',
    reference_no: 'PWWF-7',
    direct_url: '',
    pipeline_status: status,
    cached_dossiers: []
  }) as unknown as Tender;

describe('OneDrive stage map', () => {
  it('maps every app stage to its folder and back', () => {
    expect(stageForStatus('Under Review')).toBe('To Be Decided');
    expect(stageForStatus('New Opportunity')).toBe('To Be Decided');
    expect(stageForStatus('Watching')).toBe('To Be Decided');
    expect(stageForStatus('Planned')).toBe('Planned');
    expect(stageForStatus('Preparing Bid')).toBe('In Progress');
    expect(stageForStatus('Submitted')).toBe('Applied');
    expect(stageForStatus('Won')).toBe('Closed');
    expect(stageForStatus('Lost')).toBe('Closed');
    expect(stageForStatus('Passed')).toBeNull();
    expect(statusForStage('To Be Decided')).toBe('Under Review');
    expect(statusForStage('Planned')).toBe('Planned');
    expect(statusForStage('In Progress')).toBe('Preparing Bid');
    expect(statusForStage('Applied')).toBe('Submitted');
    expect(statusForStage('Closed')).toBeNull();
    for (const stage of STAGE_FOLDERS) {
      const status = statusForStage(stage);
      if (status) expect(stageForStatus(status)).toBe(stage); // round trip: no ping-pong
    }
  });

  it('knows a folder sits directly inside a stage folder', () => {
    const r = path.join(os.tmpdir(), 'root');
    expect(stageOfFolder(r, path.join(r, 'Applied', 'Bid'))).toBe('Applied');
    expect(stageOfFolder(r, path.join(r, 'applied', 'Bid'))).toBe('Applied');
    expect(stageOfFolder(r, path.join(r, 'Applied', 'Sub', 'Bid'))).toBeNull();
    expect(stageOfFolder(r, path.join(r, 'Archive', 'Bid'))).toBeNull();
  });
});

describe('two-way stage sync', () => {
  let root: string;
  const tenders = new Map<string, Tender>();
  const adopt = vi.fn((id: string, status: OpportunityStatus, _note: string) => {
    const updated = { ...tenders.get(id)!, pipeline_status: status } as Tender;
    tenders.set(id, updated);
    return updated;
  });
  const recycle = vi.fn(async () => {});
  let sync: BidFolderSync;
  const folderOf = (id: string) => findMarkedFolders(root).get(id);
  const stageOf = (id: string) => path.basename(path.dirname(folderOf(id)!));
  const setStatus = async (id: string, status: OpportunityStatus) => {
    tenders.set(id, makeTender(id, status));
    return sync.onStatusChanged(id);
  };

  beforeEach(() => {
    initDatabase();
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'bid_folders_%'").run();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-bid-stages-'));
    for (const stage of STAGE_FOLDERS) fs.mkdirSync(path.join(root, stage));
    saveBidFolderSettings({ enabled: true, root });
    tenders.clear();
    adopt.mockClear();
    recycle.mockClear();
    sync = new BidFolderSync({
      getTender: id => tenders.get(id) ?? null,
      readDossier: () => null,
      recycle,
      openInExplorer: () => {},
      adoptStatus: adopt,
      now: () => new Date('2026-12-10T12:00:00Z')
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('makes a new folder in the stage folder of the bid’s stage', async () => {
    await setStatus('t1', 'Planned');
    expect(stageOf('t1')).toBe('Planned');
  });

  it('moves the whole folder when the operator changes the stage, and never out of Closed', async () => {
    await setStatus('t1', 'Under Review');
    const folder = folderOf('t1')!;
    fs.writeFileSync(path.join(folder, 'my notes.docx'), 'mine');
    for (const [status, stage] of [
      ['Planned', 'Planned'],
      ['Preparing Bid', 'In Progress'],
      ['Submitted', 'Applied'],
      ['Won', 'Closed']
    ] as const) {
      await setStatus('t1', status);
      expect(stageOf('t1')).toBe(stage);
    }
    expect(fs.readFileSync(path.join(folderOf('t1')!, 'my notes.docx'), 'utf8')).toBe('mine');
    const status = await setStatus('t1', 'Preparing Bid');
    expect(stageOf('t1')).toBe('Closed');
    expect(status).toMatchObject({ state: 'mismatch' });
    expect(recycle).not.toHaveBeenCalled();
  });

  it('moves a bid sent back to the Inbox to To Be Decided instead of removing it', async () => {
    await setStatus('t1', 'Preparing Bid');
    await setStatus('t1', 'Watching');
    expect(stageOf('t1')).toBe('To Be Decided');
    expect(recycle).not.toHaveBeenCalled();
  });

  it('adopts a move made on OneDrive once, and never moves the folder back', async () => {
    await setStatus('t1', 'Under Review');
    const moved = path.join(root, 'In Progress', path.basename(folderOf('t1')!));
    fs.renameSync(folderOf('t1')!, moved);
    await sync.sweep();
    expect(adopt).toHaveBeenCalledWith('t1', 'Preparing Bid', MOVED_ON_ONEDRIVE_NOTE);
    expect(tenders.get('t1')?.pipeline_status).toBe('Preparing Bid');
    await sync.sweep();
    await sync.sweep();
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(folderOf('t1')).toBe(moved);
  });

  it('does not guess Won or Lost for a folder moved to Closed', async () => {
    await setStatus('t1', 'Submitted');
    fs.renameSync(folderOf('t1')!, path.join(root, 'Closed', 'Solar Schools (PWWF-7)'));
    await sync.sweep();
    expect(adopt).not.toHaveBeenCalled();
    expect(sync.getStatus('t1')).toMatchObject({ state: 'mismatch', message: CLOSED_ON_ONEDRIVE });
  });

  it('only remembers existing folders on first sight, without changing their bids', async () => {
    await setStatus('t1', 'Under Review');
    db.prepare("DELETE FROM app_settings WHERE key = 'bid_folders_stages'").run();
    fs.renameSync(folderOf('t1')!, path.join(root, 'Applied', 'Solar Schools (PWWF-7)'));
    await sync.sweep();
    expect(adopt).not.toHaveBeenCalled();
  });

  it('retries its own move after a locked file, instead of adopting the old place', async () => {
    await setStatus('t1', 'Under Review');
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    });
    const failed = await setStatus('t1', 'Planned');
    expect(failed).toMatchObject({ state: 'error' });
    expect(failed?.message).toContain('a file is open');
    expect(stageOf('t1')).toBe('To Be Decided');
    spy.mockImplementation(rename);
    await sync.sweep();
    expect(stageOf('t1')).toBe('Planned');
    expect(adopt).not.toHaveBeenCalled();
  });

  it('re-learns folder places after a restore instead of adopting them', async () => {
    await setStatus('t1', 'Under Review');
    fs.renameSync(folderOf('t1')!, path.join(root, 'Applied', 'Solar Schools (PWWF-7)'));
    sync.skipNextSweep();
    await sync.sweep();
    await sync.sweep();
    expect(adopt).not.toHaveBeenCalled();
  });
});
