/**
 * Making a bid folder and copying tender documents into its `01 Tender Documents` (`bidFolderSync.ts`).
 * Copies never overwrite, and a document recorded in the marker's `copied` list is never copied again, so a file
 * the operator deleted or renamed stays that way.
 */
import fs from 'fs';
import path from 'path';
import type { CachedDossier, Tender } from '../../shared/types.js';
import { buildBidFolderName, fitFileName, uniqueName } from '../domain/bidFolderNaming.js';
import type { StageFolder } from '../domain/bidFolderStages.js';
import {
  readMarker,
  sha256,
  stageDir,
  writeMarker,
  type BidFolderListing,
  type BidFolderMarker
} from './bidFolderFs.js';
import { bidDocumentFileName, docTypeIndexes } from './bidDocumentNaming.js';

export const BID_DOCS_SUBFOLDER = '01 Tender Documents';
export const BID_PORTAL_SHORTCUT = 'Portal page.url';

export type ReadDossier = (tenderId: string, dossier: CachedDossier) => Buffer | null;

export function listingOf(tender: Tender, now: Date): BidFolderListing {
  return {
    tenderId: tender.id,
    portal: tender.portal_name || tender.portal_id || null,
    title: tender.title,
    reference: tender.reference_no,
    addedAt: now.toISOString()
  };
}

export function newMarker(tender: Tender, now: Date): BidFolderMarker {
  return {
    app: 'tender-tracker',
    version: 2,
    tenderId: tender.id,
    title: tender.title,
    reference: tender.reference_no,
    createdAt: now.toISOString(),
    copied: [],
    listings: [listingOf(tender, now)]
  };
}

/** Makes `<root>\<stage>\<Title (Ref)>`. A missing stage folder is an error: the app never invents stage folders. */
export function createBidFolder(root: string, stage: StageFolder, tender: Tender, now: Date): string {
  const parent = stageDir(root, stage);
  if (!parent) {
    throw new Error(`The stage folder "${stage}" is missing in ${root}. Create it there and the app will retry.`);
  }
  const name = uniqueName(buildBidFolderName(tender.title, tender.reference_no), candidate =>
    fs.existsSync(path.join(parent, candidate))
  );
  const folder = path.join(parent, name);
  fs.mkdirSync(path.join(folder, BID_DOCS_SUBFOLDER), { recursive: true });
  writeMarker(folder, newMarker(tender, now));
  return folder;
}

/** Documents that belong in 01: everything except uploads the operator marked as not the client's document. */
export function clientDossiers(tender: Tender): CachedDossier[] {
  return (tender.cached_dossiers || []).filter(d => d.clientDocument !== false);
}

/** Copies documents not yet copied. Never overwrites, and never re-copies a file the operator deleted. */
export function copyBidDocuments(tender: Tender, folder: string, readDossier: ReadDossier, now: Date): void {
  const marker = readMarker(folder) ?? newMarker(tender, now);
  const docsDir = path.join(folder, BID_DOCS_SUBFOLDER);
  let changed = false;

  if (!marker.shortcutWritten) {
    if (/^https?:\/\//i.test(tender.direct_url || '')) {
      const shortcut = path.join(folder, BID_PORTAL_SHORTCUT);
      if (!fs.existsSync(shortcut)) fs.writeFileSync(shortcut, `[InternetShortcut]\r\nURL=${tender.direct_url}\r\n`);
    }
    marker.shortcutWritten = true;
    changed = true;
  }

  const copiedHashes = new Set(marker.copied.map(c => c.sha256));
  const all = tender.cached_dossiers || [];
  const indexes = docTypeIndexes(all);
  for (const dossier of clientDossiers(tender)) {
    if (dossier.sha256 && copiedHashes.has(dossier.sha256)) continue;
    const buffer = readDossier(tender.id, dossier);
    if (!buffer) continue; // still downloading, or slimmed; picked up on a later sweep
    const hash = dossier.sha256 || sha256(buffer);
    if (copiedHashes.has(hash)) continue;
    fs.mkdirSync(docsDir, { recursive: true });
    const wanted = fitFileName(docsDir, bidDocumentFileName(dossier, tender, indexes.get(dossier) ?? 1));
    const existing = path.join(docsDir, wanted);
    let name = wanted;
    if (fs.existsSync(existing)) {
      const same = fs.statSync(existing).size === buffer.length && sha256(fs.readFileSync(existing)) === sha256(buffer);
      if (!same) name = uniqueName(wanted, candidate => fs.existsSync(path.join(docsDir, candidate)));
      else name = '';
    }
    if (name) fs.writeFileSync(path.join(docsDir, name), buffer, { flag: 'wx' });
    marker.copied.push({ sha256: hash, name: name || wanted });
    copiedHashes.add(hash);
    changed = true;
  }
  if (changed) writeMarker(folder, marker);
}
