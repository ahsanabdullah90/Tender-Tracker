/**
 * OneDrive bid folders: when a bid is tracked, make `<root>\<stage folder>\<Title (Ref)>` with the tender documents
 * in `01 Tender Documents`. The folder follows the bid's stage both ways (`bidFolderStageSync.ts`). Only the
 * operator's own Pass or Delete sends a folder to the Windows Recycle Bin; the background sweep never removes
 * anything. A hidden marker file (`.tender-tracker.json`) ties each folder to its tender, so the operator can move
 * or rename folders anywhere under the root. Removals are appended to `<root>\.tender-tracker-log.txt` for the
 * operator's daily sync. Rules: `%OneDrive%\DNK Work\Opportunities\Folder Tracking Rules for Tender Tracker App.md`.
 */
import fs from 'fs';
import path from 'path';
import type { CachedDossier, OpportunityStatus, Tender } from '../../shared/types.js';
import type {
  BidFolderCandidate,
  BidFolderState,
  BidFolderStatus,
  BidFolderSummary
} from '../../shared/bidFolderTypes.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';
import { runWithProfile } from '../db/profileContext.js';
import { listProfiles } from '../db/repositories/profilesRepo.js';
import { getTenderById } from '../db/repositories/tenderQueriesRepo.js';
import { updateTenderStatus } from '../db/repositories/tendersRepo.js';
import { NEW_FOLDER_STAGE, stageForStatus, stageOfFolder, type StageFolder } from '../domain/bidFolderStages.js';
import { followStage, observeStage, type AdoptStatus, type StageResult } from './bidFolderStageSync.js';
import {
  BID_FOLDER_MARKER,
  countOwnFiles,
  findMarkedFolders,
  isInside,
  lockedMessage,
  openInExplorer,
  markerListings,
  readMarker,
  recycleDirectory
} from './bidFolderFs.js';
import {
  addListing,
  detachListing,
  findFolderProblems,
  findSameOpportunity,
  listCandidateFolders,
  otherListingIds,
  suggestSameOpportunity
} from './bidFolderListings.js';
import { BID_DOCS_SUBFOLDER, BID_PORTAL_SHORTCUT, copyBidDocuments, createBidFolder } from './bidFolderCopy.js';
import { appendRemovalLog, BID_FOLDER_LOG, flushRemovalLog } from './bidFolderLog.js';
import { cleanCopiedEntriesOnce, REMOVING_SUFFIX, restoreRemovingFolders } from './bidFolderMaintenance.js';
import {
  getBidFolderSettings,
  getPending,
  getPendingRemovals,
  rememberStage,
  saveBidFolderSettings,
  setPending,
  setPendingRemovals,
  type PendingRemoval
} from './bidFolderSettings.js';
import { linkBidFolder } from './bidFolderLinking.js';
import { readCachedDossier } from './dossierMaintenance.js';

export { BID_DOCS_SUBFOLDER, BID_FOLDER_LOG, BID_FOLDER_MARKER, BID_PORTAL_SHORTCUT };
export { findMarkedFolders, readMarker };
export { saveBidFolderSettings };
const TRACKED: readonly OpportunityStatus[] = ['Under Review', 'Planned', 'Preparing Bid', 'Submitted'];
/** Bids whose folder an explicit Delete leaves alone (the bid was sent, so the folder is a record). */
const PROTECTED_ARCHIVE: readonly OpportunityStatus[] = ['Submitted', 'Won', 'Lost', 'Cancelled'];

export interface BidFolderPorts {
  getTender: (id: string) => Tender | null;
  readDossier: (tenderId: string, dossier: CachedDossier) => Buffer | null;
  recycle: (dirPath: string) => Promise<void>;
  openInExplorer: (dirPath: string) => void;
  /** Sets a bid's stage after its folder was moved on OneDrive (audit note only, notes untouched). */
  adoptStatus: AdoptStatus;
  now: () => Date;
}

/** `event`: the operator changed the stage in the app. `sweep`: background check. `docs`: new documents only. */
type Mode = 'event' | 'sweep' | 'docs';

function adoptStatusInDb(tenderId: string, status: OpportunityStatus, note: string): Tender | null {
  return updateTenderStatus(tenderId, status, undefined, note) ? getTenderById(tenderId) : null;
}

export class BidFolderSync {
  private readonly ports: BidFolderPorts;
  private readonly statuses = new Map<string, BidFolderStatus>();
  private queue: Promise<unknown> = Promise.resolve();
  private skipNext = false;

  constructor(ports: Partial<BidFolderPorts> = {}) {
    this.ports = {
      getTender: getTenderById,
      readDossier: readCachedDossier,
      recycle: recycleDirectory,
      openInExplorer,
      adoptStatus: adoptStatusInDb,
      now: () => new Date(),
      ...ports
    };
  }

  /** Runs folder work one job at a time, so a sweep and a status change never race on the same folder. */
  private serialize<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private setStatus(tenderId: string, state: BidFolderState, folder: string | null, message: string | null = null) {
    const status: BidFolderStatus = {
      tenderId,
      state,
      path: folder,
      message,
      updatedAt: this.ports.now().toISOString()
    };
    this.statuses.set(tenderId, status);
    return status;
  }

  /** After a backup restore the database may be older than the folders: the next sweep changes nothing. */
  skipNextSweep(): void {
    this.skipNext = true;
  }

  /** Called after the operator changes a bid's stage; never throws (tracking must keep working). */
  onStatusChanged(tenderId: string): Promise<BidFolderStatus | null> {
    const settings = getBidFolderSettings();
    if (!settings.enabled) return Promise.resolve(null);
    const tender = this.ports.getTender(tenderId);
    if (!tender) return Promise.resolve(null);
    if (TRACKED.includes(tender.pipeline_status)) setPending([...getPending(), tenderId]);
    else setPending(getPending().filter(id => id !== tenderId));
    return this.serialize(() =>
      this.reconcile(tenderId, findMarkedFolders(settings.root).get(tenderId) ?? null, 'event')
    );
  }

  /** Copies newly downloaded documents (e.g. corrigenda) immediately into a tracked bid's folder. */
  onDocumentsUpdated(tenderId: string): Promise<BidFolderStatus | null> {
    const settings = getBidFolderSettings();
    if (!settings.enabled || !settings.rootExists) return Promise.resolve(null);
    const tender = this.ports.getTender(tenderId);
    if (!tender || !TRACKED.includes(tender.pipeline_status)) return Promise.resolve(null);
    return this.serialize(() =>
      this.reconcile(tenderId, findMarkedFolders(settings.root).get(tenderId) ?? null, 'docs')
    );
  }

  /** The operator deleted a bid: its folder goes to the Recycle Bin unless the bid was Submitted, Won, Lost or Cancelled. */
  onTenderDeleted(tender: Tender): Promise<BidFolderStatus | null> {
    setPending(getPending().filter(id => id !== tender.id));
    const settings = getBidFolderSettings();
    if (!settings.enabled || !settings.rootExists) return Promise.resolve(null);
    if (PROTECTED_ARCHIVE.includes(tender.pipeline_status)) return Promise.resolve(null);
    return this.serialize(async () => {
      const folder = findMarkedFolders(settings.root).get(tender.id) ?? null;
      if (!folder) return this.setStatus(tender.id, 'none', null);
      if (this.detachIfShared(tender, 'deleted', folder, settings.root)) return this.setStatus(tender.id, 'none', null);
      return this.removeExplicitly(this.removalOf(tender, 'deleted'), folder, settings.root);
    });
  }

  /** Copies new documents, makes folders still to be made and reports mismatches. It never removes a folder. */
  sweep(): Promise<{ checked: number; errors: number }> {
    return this.serialize(async () => {
      // Each profile has its own bid folder location and bookkeeping, so the sweep runs once per profile (P-4b).
      const total = { checked: 0, errors: 0 };
      const skip = this.skipNext;
      for (const profile of listProfiles()) {
        const done = await runWithProfile(profile.id, () => this.sweepProfile(skip));
        total.checked += done.checked;
        total.errors += done.errors;
      }
      this.skipNext = false;
      return total;
    });
  }

  /** One profile's sweep: its own folder, its own waiting list; `skip` is the one-off pass after a backup restore. */
  private async sweepProfile(skip: boolean): Promise<{ checked: number; errors: number }> {
    const settings = getBidFolderSettings();
    if (!settings.enabled || !settings.rootExists) return { checked: 0, errors: 0 };
    if (skip) {
      // Changes nothing; only re-learns where each folder is, so the restored stages are not overwritten.
      for (const [id, folder] of findMarkedFolders(settings.root)) {
        rememberStage(id, { seen: stageOfFolder(settings.root, folder) });
      }
      return { checked: 0, errors: 0 };
    }
    flushRemovalLog(settings.root);
    try {
      cleanCopiedEntriesOnce(settings.root);
    } catch (err) {
      reportIgnoredError('BidFolders', err);
    }
    const restored = restoreRemovingFolders(settings.root);
    await this.retryRemovals(settings.root);
    const folders = findMarkedFolders(settings.root);
    const ids = new Set([...folders.keys(), ...getPending()]);
    let errors = 0;
    for (const id of ids) {
      const status = await this.reconcile(id, folders.get(id) ?? null, 'sweep');
      if (status?.state === 'error') errors++;
      const back = restored.get(id);
      if (back && status?.state === 'ok') {
        const note = `Renamed back from “${path.basename(back)}${REMOVING_SUFFIX}” after an interrupted removal.`;
        this.setStatus(id, 'ok', status.path, note);
      }
    }
    return { checked: ids.size, errors };
  }

  /** A folder shared with other listings is never removed: Pass or Delete only takes this listing out of it. */
  private detachIfShared(tender: Tender, reason: string, folder: string, root: string): boolean {
    if (otherListingIds(folder, tender.id).length === 0) return false;
    const left = detachListing(folder, tender.id);
    appendRemovalLog(root, {
      at: this.ports.now(),
      tenderId: tender.id,
      reference: tender.reference_no,
      title: tender.title,
      reason: `${reason}; listing removed, folder kept for ${left} other listing(s)`,
      folderName: path.basename(folder)
    });
    rememberStage(tender.id, null);
    return true;
  }

  /** Stages of the other (not passed) listings sharing a folder. */
  private otherStages(folder: string, tenderId: string): StageFolder[] {
    const stages: StageFolder[] = [];
    for (const id of otherListingIds(folder, tenderId)) {
      const other = this.ports.getTender(id);
      const stage = other && other.pipeline_status !== 'Passed' ? stageForStatus(other.pipeline_status) : null;
      if (stage) stages.push(stage);
    }
    return stages;
  }

  /** Moves the folder for a stage change; the other listings sharing it learn the new place. */
  private follow(root: string, tender: Tender, folder: string): StageResult {
    const result = followStage(root, tender, folder, this.otherStages(folder, tender.id));
    if (result.folder !== folder) {
      const seen = stageOfFolder(root, result.folder);
      for (const id of otherListingIds(result.folder, tender.id)) rememberStage(id, { seen });
    }
    return result;
  }

  private removalOf(tender: Tender, reason: string): PendingRemoval {
    return { tenderId: tender.id, reason, title: tender.title, reference: tender.reference_no };
  }

  /** Retries Pass/Delete removals that failed because a file was open, while the bid is still passed or deleted. */
  private async retryRemovals(root: string): Promise<void> {
    const waiting = getPendingRemovals();
    if (waiting.length === 0) return;
    const folders = findMarkedFolders(root);
    const still: PendingRemoval[] = [];
    for (const removal of waiting) {
      const tender = this.ports.getTender(removal.tenderId);
      const wanted = tender ? tender.pipeline_status === 'Passed' : removal.reason === 'deleted';
      const folder = folders.get(removal.tenderId);
      if (!wanted || !folder) continue;
      const status = await this.removeExplicitly(removal, folder, root, false);
      if (status.state === 'error') still.push(removal);
    }
    setPendingRemovals(still);
  }

  /** Sends the folder to the Recycle Bin for an explicit Pass or Delete; a locked file queues a retry. */
  private async removeExplicitly(
    removal: PendingRemoval,
    folder: string,
    root: string,
    queueOnFailure = true
  ): Promise<BidFolderStatus> {
    try {
      await this.removeFolder(removal, folder, root);
      setPendingRemovals(getPendingRemovals().filter(r => r.tenderId !== removal.tenderId));
      return this.setStatus(removal.tenderId, 'none', null);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (queueOnFailure) setPendingRemovals([...getPendingRemovals(), removal]);
      return this.setStatus(
        removal.tenderId,
        'error',
        folder,
        lockedMessage(err, 'move the folder to the Recycle Bin')
      );
    }
  }

  private async reconcile(tenderId: string, found: string | null, mode: Mode): Promise<BidFolderStatus | null> {
    const settings = getBidFolderSettings();
    let folder = found;
    let tender = this.ports.getTender(tenderId);
    if (!tender) {
      // Deleted tender (full reset): leave any folder exactly as it is.
      setPending(getPending().filter(id => id !== tenderId));
      return null;
    }
    if (!settings.rootExists) {
      return this.setStatus(tenderId, 'error', folder, `The bid folder location is missing: ${settings.root}`);
    }
    const root = settings.root;
    try {
      // A sweep first adopts a stage change made by moving the folder on OneDrive.
      let stage: StageResult | null = null;
      if (folder && mode === 'sweep' && tender.pipeline_status !== 'Passed') {
        const seen = observeStage(root, tender, folder, this.ports.adoptStatus);
        tender = seen.tender;
        stage = seen.result;
        folder = stage.folder;
      }
      if (TRACKED.includes(tender.pipeline_status)) {
        let target = folder;
        if (!target) {
          if (!getPending().includes(tenderId)) return this.setStatus(tenderId, 'none', null);
          const same = findSameOpportunity(root, tender, this.ports.getTender);
          if (same) {
            // Another listing of the same opportunity already has a folder: join it, copy only new documents.
            addListing(same, tender, this.ports.now());
            rememberStage(tenderId, { seen: stageOfFolder(root, same) });
            target = same;
            stage = { folder: same, state: 'ok', message: `Added to “${path.basename(same)}”: same opportunity.` };
          } else {
            const where = stageForStatus(tender.pipeline_status) ?? NEW_FOLDER_STAGE;
            target = createBidFolder(root, where, tender, this.ports.now());
            rememberStage(tenderId, { seen: where });
          }
        } else if (mode === 'event') {
          stage = this.follow(root, tender, target);
          target = stage.folder;
        }
        copyBidDocuments(tender, target, this.ports.readDossier, this.ports.now());
        setPending(getPending().filter(id => id !== tenderId));
        return this.setStatus(tenderId, stage?.state ?? 'ok', target, stage?.message ?? null);
      }
      setPending(getPending().filter(id => id !== tenderId));
      if (!folder) return this.setStatus(tenderId, 'none', null);
      if (tender.pipeline_status !== 'Passed') {
        // Won/Lost/Cancelled go to Closed, Submitted to Submitted; back in the Inbox or Watching goes to To Be Decided.
        if (mode === 'event') stage = this.follow(root, tender, folder);
        return this.setStatus(tenderId, stage?.state ?? 'ok', stage?.folder ?? folder, stage?.message ?? null);
      }
      // Passed: only the operator's own Pass removes a folder; the sweep just says so.
      if (mode === 'event') {
        if (this.detachIfShared(tender, 'Passed', folder, root)) return this.setStatus(tenderId, 'none', null);
        return this.removeExplicitly(this.removalOf(tender, 'Passed'), folder, root);
      }
      const waiting = getPendingRemovals().some(r => r.tenderId === tenderId);
      return this.setStatus(
        tenderId,
        'mismatch',
        folder,
        waiting
          ? 'This bid was passed; its folder goes to the Recycle Bin once no file in it is open.'
          : 'This bid is passed, but its OneDrive folder is still there. The app left it alone.'
      );
    } catch (errCaught) {
      return this.setStatus(tenderId, 'error', folder, lockedMessage(asErrorLike(errCaught), 'update the folder'));
    }
  }

  private async removeFolder(removal: PendingRemoval, folder: string, root: string): Promise<void> {
    const marker = readMarker(folder);
    const listings = marker ? markerListings(marker) : [];
    if (listings.length !== 1 || listings[0].tenderId !== removal.tenderId || !isInside(root, folder)) {
      throw new Error('Refused to remove a folder that is not this bid’s Tender Tracker folder.');
    }
    // Renaming first proves nothing inside is locked, so the folder is never half-removed.
    const staging = `${folder}${REMOVING_SUFFIX}`;
    fs.renameSync(folder, staging);
    try {
      await this.ports.recycle(staging);
    } catch (err) {
      try {
        fs.renameSync(staging, folder);
      } catch (restoreErr) {
        reportIgnoredError('BidFolders', restoreErr); // the next sweep renames it back
      }
      throw err;
    }
    appendRemovalLog(root, {
      at: this.ports.now(),
      tenderId: removal.tenderId,
      reference: removal.reference,
      title: removal.title,
      reason: removal.reason,
      folderName: path.basename(folder)
    });
    rememberStage(removal.tenderId, null);
  }

  /** Makes the folder now for a bid tracked before this feature existed. */
  makeFolder(tenderId: string): Promise<BidFolderStatus> {
    return this.serialize(async () => {
      const tender = this.ports.getTender(tenderId);
      if (!tender) throw new Error('Tender not found');
      const settings = getBidFolderSettings();
      if (!settings.enabled) return this.setStatus(tenderId, 'disabled', null);
      setPending([...getPending(), tenderId]);
      const status = await this.reconcile(tenderId, findMarkedFolders(settings.root).get(tenderId) ?? null, 'event');
      return status ?? this.setStatus(tenderId, 'none', null);
    });
  }

  /**
   * Links a folder to the bid: a folder the operator made (adds the marker) or another bid's folder (adds this
   * listing to it, one folder per opportunity), then copies missing documents. With `replaceCurrent` ("Use that
   * folder"), the bid leaves its current folder first: it is detached from a shared one, and a folder only it uses
   * goes to the Recycle Bin when it holds none of the operator's own files (otherwise the link is refused).
   */
  linkExistingFolder(
    tenderId: string,
    folderPath: string,
    options: { copyDocuments?: boolean; replaceCurrent?: boolean } = {}
  ): Promise<BidFolderStatus> {
    return this.serialize(async () => {
      const tender = this.ports.getTender(tenderId);
      if (!tender) throw new Error('Tender not found');
      const settings = getBidFolderSettings();
      const current = findMarkedFolders(settings.root).get(tenderId);
      const wanted = path.resolve(folderPath);
      if (options.replaceCurrent && current && path.resolve(current) !== wanted) {
        if (!isInside(settings.root, wanted) || !readMarker(wanted)) {
          throw new Error('Choose a Tender Tracker folder inside the bid folder location.');
        }
        if (!this.detachIfShared(tender, 'moved to another folder', current, settings.root)) {
          if (countOwnFiles(current, BID_DOCS_SUBFOLDER, BID_PORTAL_SHORTCUT) > 0) {
            throw new Error(
              `Your own files are in “${path.basename(current)}”. Move them to the other folder first, then try again.`
            );
          }
          await this.removeFolder(
            this.removalOf(tender, `merged into ${path.basename(wanted)}`),
            current,
            settings.root
          );
        }
      }
      const folder = linkBidFolder(tender, folderPath, settings.root, this.ports.now(), options);
      // Linking never moves the folder; its current stage folder is the starting point for two-way sync.
      rememberStage(tenderId, { seen: stageOfFolder(settings.root, folder) });
      setPending(getPending().filter(id => id !== tenderId));
      if (TRACKED.includes(tender.pipeline_status)) {
        copyBidDocuments(tender, folder, this.ports.readDossier, this.ports.now());
      }
      return this.setStatus(tenderId, 'ok', folder);
    });
  }

  getStatus(tenderId: string): BidFolderStatus {
    const settings = getBidFolderSettings();
    if (!settings.enabled) return this.setStatus(tenderId, 'disabled', null);
    const known = this.statuses.get(tenderId);
    const folder = findMarkedFolders(settings.root).get(tenderId) ?? null;
    let status: BidFolderStatus;
    if (known && (known.state === 'error' || known.state === 'mismatch')) status = known;
    else if (folder) status = this.setStatus(tenderId, 'ok', folder, known?.state === 'ok' ? known.message : null);
    else if (getPending().includes(tenderId)) status = this.setStatus(tenderId, 'pending', null);
    else status = this.setStatus(tenderId, 'none', null);
    const where = status.path ?? folder;
    if (!where) return status;
    const tender = this.ports.getTender(tenderId);
    return {
      ...status,
      ownFiles: countOwnFiles(where, BID_DOCS_SUBFOLDER, BID_PORTAL_SHORTCUT),
      sharedWith: otherListingIds(where, tenderId).length,
      suggestion: tender ? suggestSameOpportunity(settings.root, tender, where) : null
    };
  }

  /** Existing opportunity folders this bid could use ("Use an existing opportunity folder"). */
  candidateFolders(tenderId: string): BidFolderCandidate[] {
    const tender = this.ports.getTender(tenderId);
    const settings = getBidFolderSettings();
    if (!tender || !settings.enabled || !settings.rootExists) return [];
    return listCandidateFolders(settings.root, tender, this.ports.getTender);
  }

  /** Opens the bid's folder in File Explorer; returns false when it has none. */
  openFolder(tenderId: string): boolean {
    const status = this.getStatus(tenderId);
    if (!status.path) return false;
    this.ports.openInExplorer(status.path);
    return true;
  }

  summary(): BidFolderSummary {
    const settings = getBidFolderSettings();
    const errors = Array.from(this.statuses.values()).filter(s => s.state === 'error' || s.state === 'mismatch');
    const problems = settings.enabled && settings.rootExists ? findFolderProblems(settings.root) : null;
    return {
      settings,
      folders: settings.enabled ? new Set(findMarkedFolders(settings.root).values()).size : 0,
      pending: getPending().length,
      errors,
      misplaced: problems?.misplaced ?? [],
      duplicates: problems?.duplicates ?? []
    };
  }
}

export const defaultBidFolderSync = new BidFolderSync();
