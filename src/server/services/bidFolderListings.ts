/**
 * One folder per opportunity (`bidFolderSync.ts`): a folder's marker lists every portal listing of the same
 * opportunity. Finds the folder a new listing belongs to (same reference, or one of its documents already copied
 * there), adds and detaches listings, offers existing folders to attach to, and lists folders that need the
 * operator's attention. Reads folder names and markers only; never opens the operator's own files.
 */
import fs from 'fs';
import path from 'path';
import type { Tender } from '../../shared/types.js';
import type {
  BidFolderCandidate,
  BidFolderProblem,
  BidFolderStatus,
  BidFolderSummary
} from '../../shared/bidFolderTypes.js';
import { isStrongNormalizedReference, normalizeReferenceNo } from '../domain/referenceNo.js';
import { STAGE_FOLDERS, stageOfFolder } from '../domain/bidFolderStages.js';
import {
  countOwnFiles,
  findMarkedFolders,
  markerListings,
  readMarker,
  scanMarkedFolders,
  stageDir,
  writeMarker,
  type MarkedFolder
} from './bidFolderFs.js';
import { BID_DOCS_SUBFOLDER, BID_PORTAL_SHORTCUT, listingOf } from './bidFolderCopy.js';

type GetTender = (id: string) => Tender | null;

const normalizeOrg = (org?: string | null) => (org || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Hashes copied into more than one folder are standard forms, not evidence of the same opportunity. */
function sharedHashes(folders: MarkedFolder[]): Set<string> {
  const seen = new Map<string, string>();
  const shared = new Set<string>();
  for (const { dir, marker } of folders) {
    for (const c of marker.copied) {
      const first = seen.get(c.sha256);
      if (first === undefined) seen.set(c.sha256, dir);
      else if (first !== dir) shared.add(c.sha256);
    }
  }
  return shared;
}

function sameReference(tender: Tender, folder: MarkedFolder, getTender: GetTender): boolean {
  const ref = normalizeReferenceNo(tender.reference_no);
  if (!ref) return false;
  return markerListings(folder.marker).some(listing => {
    if (listing.tenderId === tender.id || normalizeReferenceNo(listing.reference) !== ref) return false;
    if (isStrongNormalizedReference(ref)) return true;
    // A short reference only counts when the same organisation issued both listings.
    const other = getTender(listing.tenderId);
    return Boolean(
      other &&
      normalizeOrg(other.organization) &&
      normalizeOrg(other.organization) === normalizeOrg(tender.organization)
    );
  });
}

function sharesDocument(tender: Tender, folder: MarkedFolder, ignore: Set<string>): boolean {
  const copied = new Set(folder.marker.copied.map(c => c.sha256));
  return (tender.cached_dossiers || []).some(d => d.sha256 && !ignore.has(d.sha256) && copied.has(d.sha256));
}

/** The folder a not-yet-foldered listing belongs to: same reference first, then a shared document. */
export function findSameOpportunity(root: string, tender: Tender, getTender: GetTender): string | null {
  const folders = scanMarkedFolders(root);
  const byRef = folders.find(f => sameReference(tender, f, getTender));
  if (byRef) return byRef.dir;
  const ignore = sharedHashes(folders);
  return folders.find(f => sharesDocument(tender, f, ignore))?.dir ?? null;
}

/** A different folder that already holds one of this bid's documents (shown as a suggestion, never acted on). */
export function suggestSameOpportunity(
  root: string,
  tender: Tender,
  ownFolder: string
): { path: string; name: string } | null {
  const folders = scanMarkedFolders(root);
  const ignore = sharedHashes(folders);
  const own = path.resolve(ownFolder);
  const match = folders.find(
    f =>
      path.resolve(f.dir) !== own &&
      !markerListings(f.marker).some(l => l.tenderId === tender.id) &&
      sharesDocument(tender, f, ignore)
  );
  return match ? { path: match.dir, name: path.basename(match.dir) } : null;
}

/** Adds the tender as a listing of the folder (no-op when it already is one). */
export function addListing(folder: string, tender: Tender, now: Date): void {
  const marker = readMarker(folder);
  if (!marker) throw new Error('That folder has no Tender Tracker marker.');
  const listings = markerListings(marker);
  if (listings.some(l => l.tenderId === tender.id)) return;
  writeMarker(folder, { ...marker, listings: [...listings, listingOf(tender, now)] });
}

/** Removes the tender's listing; returns how many listings remain. The first remaining listing becomes primary. */
export function detachListing(folder: string, tenderId: string): number {
  const marker = readMarker(folder);
  if (!marker) return 0;
  const rest = markerListings(marker).filter(l => l.tenderId !== tenderId);
  if (rest.length === 0) return 0;
  const first = rest[0];
  writeMarker(folder, {
    ...marker,
    tenderId: first.tenderId,
    title: first.title,
    reference: first.reference,
    listings: rest
  });
  return rest.length;
}

/** Other listings sharing the folder of `tenderId`. */
export function otherListingIds(folder: string, tenderId: string): string[] {
  const marker = readMarker(folder);
  return marker
    ? markerListings(marker)
        .map(l => l.tenderId)
        .filter(id => id !== tenderId)
    : [];
}

/** Existing opportunity folders the operator can attach this listing to, suggested ones first. */
export function listCandidateFolders(root: string, tender: Tender, getTender: GetTender): BidFolderCandidate[] {
  const org = normalizeOrg(tender.organization);
  const out: BidFolderCandidate[] = [];
  for (const { dir, marker } of scanMarkedFolders(root)) {
    const listings = markerListings(marker);
    if (listings.some(l => l.tenderId === tender.id)) continue;
    const name = path.basename(dir);
    const earlierRound = /\((EOI|PQ)\)\s*$/i.test(name);
    const sameOrg =
      Boolean(org) &&
      listings.some(l => {
        const other = getTender(l.tenderId);
        return Boolean(other && normalizeOrg(other.organization) === org);
      });
    out.push({
      path: dir,
      name,
      stage: stageOfFolder(root, dir),
      listings: listings.map(l => ({ title: l.title, reference: l.reference, portal: l.portal })),
      suggested: earlierRound && sameOrg
    });
  }
  return out.sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.name.localeCompare(b.name));
}

/**
 * Names of the operator's own folders in the stage folders (bids with no linked tender), without their
 * `DNK-26-001` numbers. The AI fit check learns from them what the firm bids on.
 */
export function listUnlinkedFolderNames(root: string): string[] {
  return STAGE_FOLDERS.flatMap(stage => {
    const dir = stageDir(root, stage);
    if (!dir) return [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      /* this stage folder does not exist yet */
      return [];
    }
    return entries
      .filter(e => e.isDirectory() && !e.name.startsWith('.') && !readMarker(path.join(dir, e.name)))
      .map(e =>
        e.name
          .replace(/^DNK-\d{2}-\d{3}[\s_-]*/i, '')
          .replace(/_/g, ' ')
          .trim()
      )
      .filter(Boolean);
  });
}

/** The Settings and Tasks summary: folder count, bids still to be made, errors and folders needing attention. */
export function summarizeFolders(
  settings: BidFolderSummary['settings'],
  errors: BidFolderStatus[],
  pending: number
): BidFolderSummary {
  const problems = settings.enabled && settings.rootExists ? findFolderProblems(settings.root) : null;
  return {
    settings,
    folders: settings.enabled ? new Set(findMarkedFolders(settings.root).values()).size : 0,
    pending,
    errors,
    misplaced: problems?.misplaced ?? [],
    duplicates: problems?.duplicates ?? []
  };
}

/** What the bid's status shows about its folder: the operator's own files, shared listings and a same-opportunity hint. */
export function folderDetails(
  root: string,
  folder: string,
  tenderId: string,
  tender: Tender | null
): Pick<BidFolderStatus, 'ownFiles' | 'sharedWith' | 'suggestion'> {
  return {
    ownFiles: countOwnFiles(folder, BID_DOCS_SUBFOLDER, BID_PORTAL_SHORTCUT),
    sharedWith: otherListingIds(folder, tenderId).length,
    suggestion: tender ? suggestSameOpportunity(root, tender, folder) : null
  };
}

/** Folders not directly inside a stage folder, and folders carrying a tender id another folder also carries. */
export function findFolderProblems(root: string): { misplaced: BidFolderProblem[]; duplicates: BidFolderProblem[] } {
  const folders = scanMarkedFolders(root);
  const misplaced: BidFolderProblem[] = [];
  const byId = new Map<string, string[]>();
  for (const { dir, marker } of folders) {
    if (!stageOfFolder(root, dir)) misplaced.push({ path: dir, name: path.basename(dir), tenderId: marker.tenderId });
    for (const l of markerListings(marker)) byId.set(l.tenderId, [...(byId.get(l.tenderId) ?? []), dir]);
  }
  const duplicates: BidFolderProblem[] = [];
  for (const [tenderId, dirs] of byId) {
    if (dirs.length > 1) for (const dir of dirs) duplicates.push({ path: dir, name: path.basename(dir), tenderId });
  }
  return { misplaced, duplicates };
}
