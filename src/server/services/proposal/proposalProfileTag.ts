import fs from 'fs';
import path from 'path';
import { getDefaultProfileId, getProfileById } from '../../db/index.js';
import { currentProfileId } from '../../db/profileContext.js';
import { sanitizeFileSegment } from '../../domain/proposalNaming.js';
import { fitFileName, uniqueName } from '../../domain/bidFolderNaming.js';

/**
 * A short tag for the active profile in a proposal file name (CI-A-1). Profile 1 (the default) has none, so its file
 * names stay as they were; any other profile adds its name, so two profiles drafting the same pack for one tender
 * (they share the tender's proposals folder) never write the same file.
 */
export function resolveProposalProfileTag(): string {
  const id = currentProfileId();
  if (id === getDefaultProfileId()) return '';
  const name = getProfileById(id)?.name ?? '';
  return sanitizeFileSegment(name, 14) || sanitizeFileSegment(id, 14) || 'Profile';
}

/**
 * A path in `dir` for `fileName` that no other file uses: an existing file is never overwritten, `" (2)"` is added to
 * the name instead (CI-A-1). `ownPath` is the draft's own current file, which a regeneration may write over.
 */
export function freeProposalPath(dir: string, fileName: string, ownPath?: string | null): string {
  const fitted = fitFileName(dir, fileName);
  const own = ownPath ? path.resolve(ownPath).toLowerCase() : null;
  const free = uniqueName(fitted, candidate => {
    const full = path.resolve(dir, candidate);
    return fs.existsSync(full) && full.toLowerCase() !== own;
  });
  return path.join(dir, free);
}
