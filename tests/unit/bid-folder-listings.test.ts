import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CachedDossier, OpportunityStatus, Tender } from '../../src/shared/types.js';
import { db, initDatabase } from '../../src/server/db/index.js';
import { STAGE_FOLDERS } from '../../src/server/domain/bidFolderStages.js';
import {
  BID_DOCS_SUBFOLDER,
  BID_FOLDER_MARKER,
  BidFolderSync,
  findMarkedFolders,
  readMarker,
  saveBidFolderSettings
} from '../../src/server/services/bidFolderSync.js';
import { markerListings } from '../../src/server/services/bidFolderFs.js';

const docs = new Map<string, Buffer>();
const dossier = (name: string, content: string, extra: Partial<CachedDossier> = {}): CachedDossier => {
  const buf = Buffer.from(content);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  docs.set(sha256, buf);
  return {
    label: name,
    localPath: name,
    originalUrl: '',
    mimeType: 'application/pdf',
    sha256,
    originalName: name,
    ...extra
  };
};

interface TenderInput {
  status?: OpportunityStatus;
  title?: string;
  ref?: string | null;
  org?: string;
  dossiers?: CachedDossier[];
}
const makeTender = (id: string, input: TenderInput = {}) =>
  ({
    id,
    title: input.title ?? `Solar Schools ${id}`,
    reference_no: input.ref === undefined ? `REF-${id}-2026` : input.ref,
    organization: input.org ?? 'Punjab Workers Welfare Fund',
    portal_name: 'EPMS',
    direct_url: '',
    pipeline_status: input.status ?? 'Under Review',
    cached_dossiers: input.dossiers ?? []
  }) as unknown as Tender;

describe('one folder per opportunity', () => {
  let root: string;
  const tenders = new Map<string, Tender>();
  const recycle = vi.fn(async (dir: string) => fs.rmSync(dir, { recursive: true, force: true }));
  let sync: BidFolderSync;
  const folderOf = (id: string) => findMarkedFolders(root).get(id);
  const put = (id: string, input: TenderInput = {}) => {
    tenders.set(id, makeTender(id, input));
    return sync.onStatusChanged(id);
  };

  beforeEach(() => {
    initDatabase();
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'bid_folders_%'").run();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-bid-listings-'));
    for (const stage of STAGE_FOLDERS) fs.mkdirSync(path.join(root, stage));
    saveBidFolderSettings({ enabled: true, root });
    tenders.clear();
    docs.clear();
    recycle.mockClear();
    sync = new BidFolderSync({
      getTender: id => tenders.get(id) ?? null,
      readDossier: (_id, d) => docs.get(d.sha256) ?? null,
      recycle,
      openInExplorer: () => {},
      adoptStatus: () => null,
      now: () => new Date('2026-12-10T12:00:00Z')
    });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('reads a version 1 marker as one listing and writes version 2 when a listing joins', async () => {
    const folder = path.join(root, 'In Progress', 'Old Bid (EOI)');
    fs.mkdirSync(folder);
    const v1 = {
      app: 'tender-tracker',
      version: 1,
      tenderId: 'old',
      title: 'Old',
      reference: null,
      createdAt: 'x',
      copied: [{ sha256: 'abc', name: 'a.pdf' }]
    };
    fs.writeFileSync(path.join(folder, BID_FOLDER_MARKER), JSON.stringify(v1));
    expect(folderOf('old')).toBe(folder);
    expect(markerListings(readMarker(folder)!)).toEqual([expect.objectContaining({ tenderId: 'old' })]);

    tenders.set('new', makeTender('new'));
    await sync.linkExistingFolder('new', folder, { copyDocuments: false });
    const marker = JSON.parse(fs.readFileSync(path.join(folder, BID_FOLDER_MARKER), 'utf8'));
    expect(marker).toMatchObject({ app: 'tender-tracker', version: 2, tenderId: 'old' });
    expect(marker.copied).toContainEqual({ sha256: 'abc', name: 'a.pdf' });
    expect(marker.listings.map((l: { tenderId: string }) => l.tenderId)).toEqual(['old', 'new']);
    expect(folderOf('new')).toBe(folder);
  });

  it('puts a second listing with the same reference into the existing folder and copies only new documents', async () => {
    const notice = dossier('Notice.pdf', 'notice');
    await put('epms', { ref: 'PWWF/SOL/2026-117', dossiers: [notice] });
    const folder = folderOf('epms')!;
    const rfp = dossier('RFP.pdf', 'rfp');
    const status = await put('ppra', { ref: 'pwwf-sol-2026/117', title: 'Other title', dossiers: [notice, rfp] });
    expect(folderOf('ppra')).toBe(folder);
    expect(status?.message).toMatch(/same opportunity/);
    expect(fs.readdirSync(path.join(folder, BID_DOCS_SUBFOLDER)).sort()).toEqual(['Notice.pdf', 'RFP.pdf']);
    expect(fs.readdirSync(path.join(root, 'To Be Decided'))).toHaveLength(1);
  });

  it('joins by a shared document, but not by a standard form already in two folders', async () => {
    const form = dossier('Standard Form.pdf', 'standard form');
    await put('a', { dossiers: [form, dossier('A.pdf', 'a')] });
    await put('b', { dossiers: [form, dossier('B.pdf', 'b')] });
    expect(folderOf('b')).toBe(folderOf('a')); // the one shared document is evidence
    await put('c', { dossiers: [dossier('C.pdf', 'c')] });
    // Copy the form into c's folder too: now it is in two folders and proves nothing.
    tenders.set('c', makeTender('c', { dossiers: [dossier('C.pdf', 'c'), form] }));
    await sync.onDocumentsUpdated('c');
    await put('d', { dossiers: [form] });
    expect(folderOf('d')).not.toBe(folderOf('a'));
    expect(folderOf('d')).not.toBe(folderOf('c'));
  });

  it('passing one listing only detaches it; the folder goes to the Recycle Bin with the last listing', async () => {
    await put('epms', { ref: 'PWWF/SOL/2026-117' });
    await put('ppra', { ref: 'PWWF/SOL/2026-117' });
    const folder = folderOf('epms')!;
    expect((await sync.getStatus('epms')).sharedWith).toBe(1);
    await put('epms', { ref: 'PWWF/SOL/2026-117', status: 'Passed' });
    expect(recycle).not.toHaveBeenCalled();
    expect(fs.existsSync(folder)).toBe(true);
    expect(folderOf('epms')).toBeUndefined();
    expect(readMarker(folder)!.tenderId).toBe('ppra');
    await put('ppra', { ref: 'PWWF/SOL/2026-117', status: 'Passed' });
    expect(recycle).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(folder)).toBe(false);
  });

  it('never moves a folder shared by listings at different stages', async () => {
    await put('a', { ref: 'PWWF/SOL/2026-117' });
    await put('b', { ref: 'PWWF/SOL/2026-117' });
    const status = await put('a', { ref: 'PWWF/SOL/2026-117', status: 'Preparing Bid' });
    expect(status).toMatchObject({ state: 'mismatch' });
    expect(path.basename(path.dirname(folderOf('a')!))).toBe('To Be Decided');
    await put('b', { ref: 'PWWF/SOL/2026-117', status: 'Preparing Bid' });
    expect(path.basename(path.dirname(folderOf('a')!))).toBe('In Progress');
    expect(folderOf('b')).toBe(folderOf('a'));
  });

  it('suggests the folder that already holds a later document, and "Use that folder" moves the listing there', async () => {
    const shared = dossier('Bidding Document.pdf', 'bidding');
    await put('eoi', { dossiers: [shared] });
    await put('rfp', { dossiers: [] });
    const own = folderOf('rfp')!;
    expect(own).not.toBe(folderOf('eoi'));
    tenders.set('rfp', makeTender('rfp', { dossiers: [shared] }));
    const status = sync.getStatus('rfp');
    expect(status.suggestion).toEqual({ path: folderOf('eoi'), name: path.basename(folderOf('eoi')!) });

    fs.writeFileSync(path.join(own, 'my notes.docx'), 'mine');
    await expect(sync.linkExistingFolder('rfp', folderOf('eoi')!, { replaceCurrent: true })).rejects.toThrow(
      /Your own files/
    );
    fs.rmSync(path.join(own, 'my notes.docx'));
    await sync.linkExistingFolder('rfp', folderOf('eoi')!, { replaceCurrent: true });
    expect(folderOf('rfp')).toBe(folderOf('eoi'));
    expect(fs.existsSync(own)).toBe(false);
    expect(recycle).toHaveBeenCalledTimes(1);
  });

  it('offers existing folders, an earlier EOI round from the same buyer first', async () => {
    const eoi = path.join(root, 'Submitted', 'Solar Schools (EOI)');
    fs.mkdirSync(eoi);
    tenders.set('eoi', makeTender('eoi', { org: 'Punjab Workers Welfare Fund', status: 'Submitted' }));
    await sync.linkExistingFolder('eoi', eoi);
    await put('other', { org: 'Another Buyer' });
    tenders.set('rfp', makeTender('rfp', { org: 'PUNJAB Workers-Welfare Fund' }));
    const candidates = sync.candidateFolders('rfp');
    expect(candidates[0]).toMatchObject({ name: 'Solar Schools (EOI)', stage: 'Submitted', suggested: true });
    expect(candidates.find(c => c.path === folderOf('other'))?.suggested).toBe(false);
  });

  it('lists folders outside a stage folder and two folders carrying the same bid', async () => {
    await put('a');
    const loose = path.join(root, 'Archive', 'Loose');
    fs.mkdirSync(loose, { recursive: true });
    fs.copyFileSync(path.join(folderOf('a')!, BID_FOLDER_MARKER), path.join(loose, BID_FOLDER_MARKER));
    const summary = sync.summary();
    expect(summary.misplaced).toEqual([expect.objectContaining({ path: loose, tenderId: 'a' })]);
    expect(summary.duplicates?.map(d => d.tenderId)).toEqual(['a', 'a']);
  });

  it('never copies an upload that is not the client’s document', async () => {
    await put('a', {
      dossiers: [dossier('Notice.pdf', 'n'), dossier('Our costing.pdf', 'ours', { clientDocument: false })]
    });
    expect(fs.readdirSync(path.join(folderOf('a')!, BID_DOCS_SUBFOLDER))).toEqual(['Notice.pdf']);
  });
});
