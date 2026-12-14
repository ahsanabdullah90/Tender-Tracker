/**
 * Two-way stage sync between the app and the OneDrive stage folders (`bidFolderSync.ts`):
 * - `followStage`: after the operator changes a bid's stage in the app, move its whole folder to the mapped stage
 *   folder with one rename inside the root (on the same OneDrive that is a move, so links and sharing survive).
 * - `observeStage`: on a sweep, a folder now in a different stage folder than the app last saw was moved on
 *   OneDrive; the app adopts that stage (Closed is never guessed) and never moves the folder back.
 * Never moves a folder out of Closed, never creates stage folders, never copies and deletes, and never renames a bid
 * folder: when the target stage already has a folder of that name, the folder stays and the bid says why.
 */
import fs from 'fs';
import path from 'path';
import { isResultStatus } from '../../shared/tenderStatus.js';
import type { OpportunityStatus, Tender } from '../../shared/types.js';
import {
  normaliseStage,
  stageForStatus,
  stageOfFolder,
  statusForStage,
  type StageFolder
} from '../domain/bidFolderStages.js';
import { stageDir } from './bidFolderFs.js';
import { getStageMemory, rememberStage } from './bidFolderSettings.js';

export const MOVED_ON_ONEDRIVE_NOTE = 'Moved on OneDrive';
export const CLOSED_ON_ONEDRIVE = 'In Closed on OneDrive - set the result.';

export interface StageResult {
  folder: string;
  state: 'ok' | 'mismatch';
  message: string | null;
}

const ok = (folder: string, message: string | null = null): StageResult => ({ folder, state: 'ok', message });
const mismatch = (folder: string, message: string): StageResult => ({ folder, state: 'mismatch', message });

/** The target stage already has a folder with this name: the app never renames a bid folder to make room. */
class StageNameTakenError extends Error {}

/** Moves `folder` into the stage folder keeping its exact name. Throws on a locked file or a name clash. */
function moveToStage(root: string, folder: string, stage: StageFolder): string {
  const parent = stageDir(root, stage);
  if (!parent) {
    throw new Error(`The stage folder "${stage}" is missing in ${root}. Create it there and the app will retry.`);
  }
  const target = path.join(parent, path.basename(folder));
  if (fs.existsSync(target)) {
    throw new StageNameTakenError(
      `${stage} already has a folder called "${path.basename(folder)}". The app never renames folders, so it left this one where it is.`
    );
  }
  fs.renameSync(folder, target);
  return target;
}

/** `moveToStage`, reporting a name clash on the bid instead of failing. */
function tryMoveToStage(root: string, folder: string, stage: StageFolder): StageResult {
  try {
    return ok(moveToStage(root, folder, stage));
  } catch (err) {
    if (err instanceof StageNameTakenError) return mismatch(folder, err.message);
    throw err;
  }
}

/**
 * The operator changed the stage in the app: move the folder to match. `otherStages` are the stages of other
 * listings sharing this folder; when they disagree the folder stays and the bid says why.
 */
export function followStage(
  root: string,
  tender: Tender,
  folder: string,
  otherStages: StageFolder[] = []
): StageResult {
  const target = stageForStatus(tender.pipeline_status);
  const current = stageOfFolder(root, folder);
  if (!target) return ok(folder);
  if (!current) {
    rememberStage(tender.id, { seen: null });
    return mismatch(folder, 'This folder is not directly inside a stage folder, so the app left it where it is.');
  }
  if (current === target) {
    rememberStage(tender.id, { seen: current });
    return ok(folder);
  }
  if (current === 'Closed') {
    rememberStage(tender.id, { seen: current });
    return mismatch(folder, 'This folder is in Closed on OneDrive. The app never moves a folder out of Closed.');
  }
  if (otherStages.some(s => s !== target)) {
    rememberStage(tender.id, { seen: current });
    return mismatch(
      folder,
      `This folder is shared with another listing at a different stage, so the app left it in ${current}.`
    );
  }
  // Remember the wish first: if the move fails on an open file, the sweep retries it instead of adopting.
  rememberStage(tender.id, { seen: current, want: target });
  const result = tryMoveToStage(root, folder, target);
  rememberStage(tender.id, { seen: result.state === 'ok' ? target : current });
  return result;
}

/** Sets a bid's stage from its folder's position; returns the updated tender. */
export type AdoptStatus = (tenderId: string, status: OpportunityStatus, note: string) => Tender | null;

/**
 * A sweep sees the folder: adopt a move made on OneDrive, retry the app's own failed move, and flag a folder in
 * Closed whose bid has no result yet. Returns the (possibly updated) tender and what to show on the bid.
 */
export function observeStage(
  root: string,
  tender: Tender,
  folder: string,
  adopt: AdoptStatus
): { tender: Tender; result: StageResult } {
  const current = stageOfFolder(root, folder);
  // Older records say "Applied": read them as Submitted so the rename doesn't look like a move.
  const stored = getStageMemory()[tender.id];
  const memory = stored && { seen: normaliseStage(stored.seen), want: normaliseStage(stored.want) };
  if (!memory) {
    // First sight (an existing folder, or just linked): only remember where it is.
    rememberStage(tender.id, { seen: current });
    return { tender, result: closedCheck(tender, folder, current) };
  }
  if (current !== memory.seen) {
    // Moved on OneDrive: the folder's stage wins, and the app never moves it back.
    rememberStage(tender.id, { seen: current });
    const wanted = current ? statusForStage(current) : null;
    const frozen = isResultStatus(tender.pipeline_status) || tender.pipeline_status === 'Passed';
    if (wanted && !frozen && wanted !== tender.pipeline_status) {
      const updated = adopt(tender.id, wanted, MOVED_ON_ONEDRIVE_NOTE) ?? tender;
      return { tender: updated, result: ok(folder, `Stage set to match the folder (${current}).`) };
    }
    return { tender, result: closedCheck(tender, folder, current) };
  }
  if (memory.want && memory.want !== current && current !== 'Closed') {
    const target = stageForStatus(tender.pipeline_status);
    if (target === memory.want) {
      // The app's own move failed earlier (a file was open): try again.
      const result = tryMoveToStage(root, folder, target);
      rememberStage(tender.id, { seen: result.state === 'ok' ? target : current });
      return { tender, result };
    }
    rememberStage(tender.id, { seen: current });
  }
  return { tender, result: closedCheck(tender, folder, current) };
}

function closedCheck(tender: Tender, folder: string, current: StageFolder | null): StageResult {
  if (current === 'Closed' && !isResultStatus(tender.pipeline_status)) {
    return mismatch(folder, CLOSED_ON_ONEDRIVE);
  }
  return ok(folder);
}
