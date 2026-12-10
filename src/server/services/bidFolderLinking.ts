/**
 * Linking a folder the operator already made, or another bid's folder of the same opportunity (the bid joins it as
 * a listing), to a bid (`bidFolderSync.ts`): writes the marker and records the
 * documents already in its `01 Tender Documents`, so linking never copies a duplicate. Only files inside 01 are
 * read; the operator's `tender.md`, Executive Summary and other work files are never opened.
 */
import fs from 'fs';
import path from 'path';
import type { Tender } from '../../shared/types.js';
import {
  findMarkedFolders,
  isDirectory,
  isInside,
  markerListings,
  readMarker,
  sha256,
  writeMarker
} from './bidFolderFs.js';
import { BID_DOCS_SUBFOLDER, clientDossiers, listingOf, newMarker } from './bidFolderCopy.js';
import { bidDocumentFileName, docTypeIndexes } from './bidDocumentNaming.js';

/** Hashes every file inside `<folder>\01 Tender Documents` (names relative to the folder). */
function hashDocsFolder(folder: string): { sha256: string; name: string }[] {
  const out: { sha256: string; name: string }[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      /* no 01 folder yet */
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push({ sha256: sha256(fs.readFileSync(full)), name: path.relative(folder, full) });
    }
  };
  walk(path.join(folder, BID_DOCS_SUBFOLDER));
  return out;
}

/** Writes the marker on an existing folder for `tender`; returns the resolved folder. Throws a readable error. */
export function linkBidFolder(
  tender: Tender,
  folderPath: string,
  root: string,
  now: Date,
  options: { copyDocuments?: boolean } = {}
): string {
  const folder = path.resolve(folderPath);
  if (!isInside(root, folder) || !isDirectory(folder)) {
    throw new Error('The folder must be an existing folder inside the bid folder location.');
  }
  const other = findMarkedFolders(root).get(tender.id);
  if (other && path.resolve(other) !== folder) throw new Error(`This bid is already linked to ${other}.`);
  const existing = readMarker(folder);
  const marker = existing ?? newMarker(tender, now);
  // Another bid's folder: this listing joins it (one folder per opportunity).
  const listings = markerListings(marker);
  if (!listings.some(l => l.tenderId === tender.id)) marker.listings = [...listings, listingOf(tender, now)];
  marker.shortcutWritten = true;
  // Count documents already in 01 as copied, so linking never duplicates them.
  const known = new Set(marker.copied.map(c => c.sha256));
  for (const file of hashDocsFolder(folder)) {
    if (!known.has(file.sha256)) marker.copied.push(file);
    known.add(file.sha256);
  }
  if (options.copyDocuments === false) {
    // Link only: today's documents count as handled, so only later documents (e.g. corrigenda) are copied in.
    const indexes = docTypeIndexes(tender.cached_dossiers || []);
    for (const dossier of clientDossiers(tender)) {
      if (dossier.sha256 && !known.has(dossier.sha256)) {
        marker.copied.push({
          sha256: dossier.sha256,
          name: bidDocumentFileName(dossier, tender, indexes.get(dossier) ?? 1)
        });
        known.add(dossier.sha256);
      }
    }
  }
  writeMarker(folder, marker);
  return folder;
}
