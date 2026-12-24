import fs from 'fs';
import path from 'path';
import type { Tender } from '../../shared/types.js';
import { reportIgnoredError } from '../../shared/errors.js';
import { isInside, markerListings, readMarker } from './bidFolderFs.js';
import { detachListing, otherListingIds } from './bidFolderListings.js';
import { appendRemovalLog } from './bidFolderLog.js';
import { REMOVING_SUFFIX } from './bidFolderMaintenance.js';
import { rememberStage, type PendingRemoval } from './bidFolderSettings.js';

// The folder-removal steps of BidFolderSync, split out of bidFolderSync.ts (GOV-10).

/** What a removal needs from the sync's ports. */
export interface RemovalPorts {
  recycle: (dirPath: string) => Promise<void>;
  now: () => Date;
}

export function removalOf(tender: Tender, reason: string): PendingRemoval {
  return { tenderId: tender.id, reason, title: tender.title, reference: tender.reference_no };
}

/** A folder shared with other listings is never removed: Pass or Delete only takes this listing out of it. */
export function detachSharedListing(tender: Tender, reason: string, folder: string, root: string, now: Date): boolean {
  if (otherListingIds(folder, tender.id).length === 0) return false;
  const left = detachListing(folder, tender.id);
  appendRemovalLog(root, {
    at: now,
    tenderId: tender.id,
    reference: tender.reference_no,
    title: tender.title,
    reason: `${reason}; listing removed, folder kept for ${left} other listing(s)`,
    folderName: path.basename(folder)
  });
  rememberStage(tender.id, null);
  return true;
}

/** Sends one bid's own folder to the Recycle Bin: renamed first (proves nothing is open), restored when that fails. */
export async function removeBidFolder(
  removal: PendingRemoval,
  folder: string,
  root: string,
  ports: RemovalPorts
): Promise<void> {
  const marker = readMarker(folder);
  const listings = marker ? markerListings(marker) : [];
  if (listings.length !== 1 || listings[0].tenderId !== removal.tenderId || !isInside(root, folder)) {
    throw new Error('Refused to remove a folder that is not this bid’s Tender Tracker folder.');
  }
  // Renaming first proves nothing inside is locked, so the folder is never half-removed.
  const staging = `${folder}${REMOVING_SUFFIX}`;
  fs.renameSync(folder, staging);
  try {
    await ports.recycle(staging);
  } catch (err) {
    try {
      fs.renameSync(staging, folder);
    } catch (restoreErr) {
      reportIgnoredError('BidFolders', restoreErr); // the next sweep renames it back
    }
    throw err;
  }
  appendRemovalLog(root, {
    at: ports.now(),
    tenderId: removal.tenderId,
    reference: removal.reference,
    title: removal.title,
    reason: removal.reason,
    folderName: path.basename(folder)
  });
  rememberStage(removal.tenderId, null);
}
