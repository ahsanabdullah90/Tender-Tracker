/**
 * One-off repair for EPADS (SPPRA, KPPRA) tenders that were given other tenders' files (docs/05):
 * the listing's shared template link and any file uploaded long before the tender was published.
 * Such files are moved (never deleted) to a quarantine folder and unlinked from the tender, and
 * every tender that held one, now or before the earlier template-link purge, has its document
 * text, Summary, quick brief, gap report and chat corpus cleared so they are rebuilt from its own
 * files. Run through `scripts/cleanup-epads-foreign-files.ts` (dry run unless `--apply`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { listEpadsTendersForFileAudit, removeTenderFileLinks, resetTenderDocumentText } from '../db/index.js';
import { isForeignEpadsFile } from '../domain/sppraFileOwnership.js';
import { isSppraTemplateNoticeUrl, parseSppraDownloadUrl } from './sppraClient.js';
import { TRASH_DIR, cachedDossierPath } from './dossierMaintenance.js';

/** Where `purgeSppraTemplateNoticeLinks` moved the template files at startup. */
export const TEMPLATE_TRASH_DIR = path.join(TRASH_DIR, 'sppra-template-links');

export interface EpadsCleanupTender {
  id: string;
  referenceNo: string | null;
  /** File URLs on this tender that belong to other tenders, with why. */
  foreign: { url: string; reason: string }[];
  /** Saved files among them (moved to quarantine on apply). */
  foreignFiles: number;
  /** A wrong file was already moved to `.trash/sppra-template-links` earlier. */
  hadTrashedFile: boolean;
  /** Its text, Summary and brief were built with a wrong file and are rebuilt. */
  resetText: boolean;
}

export interface EpadsCleanupPlan {
  /** The start-up purge's trash folder, moved into quarantine on apply so it is kept, not expired. */
  trashDir: string;
  /** Wrong files the start-up purge already moved there. */
  trashedFiles: number;
  tenders: EpadsCleanupTender[];
  foreignLinks: number;
  foreignFiles: number;
  textResets: number;
}

export interface EpadsCleanupResult {
  filesMoved: number;
  /** Files the start-up purge had put in the trash, now kept in quarantine. */
  trashedFilesMoved: number;
  linksRemoved: number;
  jobsRemoved: number;
  textReset: number;
  filesRequeued: number;
  manifestPath: string | null;
}

/** Why an EPADS download URL is not this tender's file, or null when it is (or is not an EPADS file). */
export function foreignEpadsFileReason(url: string, publishDate: string | null | undefined): string | null {
  const parsed = parseSppraDownloadUrl(url);
  if (!parsed) return null;
  if (isSppraTemplateNoticeUrl(url)) return 'listing template link';
  if (isForeignEpadsFile(parsed.guid, publishDate)) return 'uploaded long before the tender was published';
  return null;
}

function tendersWithTrashedFiles(trashDir: string): Set<string> {
  if (!fs.existsSync(trashDir)) return new Set();
  return new Set(
    fs
      .readdirSync(trashDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && fs.readdirSync(path.join(trashDir, entry.name)).length > 0)
      .map(entry => entry.name)
  );
}

/** Finds the tenders to repair without changing anything. */
export function planEpadsFileCleanup(trashDir: string = TEMPLATE_TRASH_DIR): EpadsCleanupPlan {
  const trashed = tendersWithTrashedFiles(trashDir);
  const trashedFiles = [...trashed].reduce((n, id) => n + fs.readdirSync(path.join(trashDir, id)).length, 0);
  const plan: EpadsCleanupPlan = {
    trashDir,
    trashedFiles,
    tenders: [],
    foreignLinks: 0,
    foreignFiles: 0,
    textResets: 0
  };
  for (const row of listEpadsTendersForFileAudit()) {
    const urls = new Set([...row.attachmentUrls, ...row.dossiers.map(d => d.originalUrl || ''), ...row.jobUrls]);
    const foreign: EpadsCleanupTender['foreign'] = [];
    for (const url of urls) {
      const reason = url ? foreignEpadsFileReason(url, row.publishDate) : null;
      if (reason) foreign.push({ url, reason });
    }
    const foreignSet = new Set(foreign.map(f => f.url));
    const foreignFiles = row.dossiers.filter(d => d.originalUrl && foreignSet.has(d.originalUrl)).length;
    const hadTrashedFile = trashed.has(row.id);
    if (!foreign.length && !hadTrashedFile) continue;
    const resetText = row.hasDerivedText && (foreignFiles > 0 || hadTrashedFile);
    plan.tenders.push({ id: row.id, referenceNo: row.referenceNo, foreign, foreignFiles, hadTrashedFile, resetText });
    plan.foreignLinks += foreign.length;
    plan.foreignFiles += foreignFiles;
    if (resetText) plan.textResets++;
  }
  return plan;
}

/**
 * Carries out a plan: moves each wrong saved file to `quarantineDir/<tenderId>/`, unlinks the wrong
 * URLs, clears and re-queues the text of the tenders marked `resetText`, and writes `manifest.json`
 * in `quarantineDir` listing what moved and from where.
 */
export function applyEpadsFileCleanup(plan: EpadsCleanupPlan, quarantineDir: string): EpadsCleanupResult {
  const result: EpadsCleanupResult = {
    filesMoved: 0,
    trashedFilesMoved: 0,
    linksRemoved: 0,
    jobsRemoved: 0,
    textReset: 0,
    filesRequeued: 0,
    manifestPath: null
  };
  const manifest: { tenderId: string; referenceNo: string | null; removedUrls: string[]; movedFiles: string[] }[] = [];
  for (const tender of plan.tenders) {
    // Resolve file paths before the links are removed: the dossier entries go with them.
    const before = listEpadsTendersForFileAudit().find(r => r.id === tender.id);
    const urls = tender.foreign.map(f => f.url);
    const moves = (before?.dossiers ?? [])
      .filter(d => d.originalUrl && urls.includes(d.originalUrl))
      .map(d => cachedDossierPath(tender.id, d))
      .filter((p): p is string => Boolean(p));
    const removed = removeTenderFileLinks(tender.id, urls);
    result.linksRemoved += removed.linksRemoved;
    result.jobsRemoved += removed.jobsRemoved;
    const movedFiles: string[] = [];
    for (const from of moves) {
      const targetDir = path.join(quarantineDir, tender.id);
      fs.mkdirSync(targetDir, { recursive: true });
      const to = path.join(targetDir, path.basename(from));
      fs.renameSync(from, to);
      movedFiles.push(`${from} -> ${to}`);
      result.filesMoved++;
    }
    if (urls.length || movedFiles.length) {
      manifest.push({ tenderId: tender.id, referenceNo: tender.referenceNo, removedUrls: urls, movedFiles });
    }
  }
  const reset = resetTenderDocumentText(plan.tenders.filter(t => t.resetText).map(t => t.id));
  result.textReset = reset.reset;
  result.filesRequeued = reset.requeued;
  fs.mkdirSync(quarantineDir, { recursive: true });
  // The trash empties itself after a while; the quarantine keeps these files as evidence.
  if (plan.trashedFiles > 0 && fs.existsSync(plan.trashDir)) {
    fs.renameSync(plan.trashDir, path.join(quarantineDir, 'from-startup-purge'));
    result.trashedFilesMoved = plan.trashedFiles;
  }
  result.manifestPath = path.join(quarantineDir, 'manifest.json');
  fs.writeFileSync(
    result.manifestPath,
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        textReset: plan.tenders.filter(t => t.resetText).map(t => t.id),
        manifest
      },
      null,
      2
    )
  );
  return result;
}
