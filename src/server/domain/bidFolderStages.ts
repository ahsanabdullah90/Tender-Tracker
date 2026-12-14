/**
 * The fixed stage folders directly under the OneDrive Opportunities folder (the operator's folder rules,
 * `Folder Tracking Rules for Tender Tracker App.md`) and how app stages map to them. The app never creates or
 * renames these folders. "Submitted" was called "Applied" until 14 Dec 2026: an existing "Applied" folder is
 * still read as Submitted until the operator renames it, and the app never creates one.
 */
import path from 'path';
import type { OpportunityStatus } from '../../shared/types.js';

export const STAGE_FOLDERS = ['To Be Decided', 'Planned', 'In Progress', 'Submitted', 'Closed'] as const;
export type StageFolder = (typeof STAGE_FOLDERS)[number];

/** Old stage folder names still read as their new stage (never created). */
const LEGACY_STAGE_NAMES: readonly { name: string; stage: StageFolder }[] = [{ name: 'Applied', stage: 'Submitted' }];

/** Where a newly tracked bid's folder is made. */
export const NEW_FOLDER_STAGE: StageFolder = 'To Be Decided';

/**
 * App stage -> stage folder (null: Passed, which has no folder). Only a recorded result (Won, Lost, Cancelled)
 * goes to Closed; a submitted bid or one past its deadline stays in Submitted until the result is known.
 */
const STATUS_STAGE: Record<OpportunityStatus, StageFolder | null> = {
  'New Opportunity': 'To Be Decided',
  Watching: 'To Be Decided',
  'Under Review': 'To Be Decided',
  Planned: 'Planned',
  'Preparing Bid': 'In Progress',
  Submitted: 'Submitted',
  Won: 'Closed',
  Lost: 'Closed',
  Cancelled: 'Closed',
  Passed: null
};

/** Stage folder -> the app stage a folder moved there by hand means. Closed is a result: never guessed. */
const STAGE_STATUS: Record<StageFolder, OpportunityStatus | null> = {
  'To Be Decided': 'Under Review',
  Planned: 'Planned',
  'In Progress': 'Preparing Bid',
  Submitted: 'Submitted',
  Closed: null
};

export function stageForStatus(status: OpportunityStatus): StageFolder | null {
  return STATUS_STAGE[status] ?? null;
}

export function statusForStage(stage: StageFolder): OpportunityStatus | null {
  return STAGE_STATUS[stage];
}

/** A stage folder's name (current or legacy) -> its stage, or null for any other folder. */
export function stageOfName(name: string): StageFolder | null {
  const lower = name.toLowerCase();
  return (
    STAGE_FOLDERS.find(s => s.toLowerCase() === lower) ??
    LEGACY_STAGE_NAMES.find(l => l.name.toLowerCase() === lower)?.stage ??
    null
  );
}

/** Normalises a stored stage (older records say "Applied") to today's name. */
export function normaliseStage(stage: string | null | undefined): StageFolder | null {
  return stage ? stageOfName(stage) : null;
}

/** The stage folder a bid folder sits directly inside, or null when it is elsewhere under the root. */
export function stageOfFolder(root: string, folder: string): StageFolder | null {
  const rel = path.relative(path.resolve(root), path.resolve(folder)).split(/[\\/]/);
  if (rel.length !== 2 || rel[0] === '..') return null;
  return stageOfName(rel[0]);
}

/** The folder names that may hold stage on disk: its own name first, then any legacy name. */
export function stageFolderNames(stage: StageFolder): string[] {
  return [stage, ...LEGACY_STAGE_NAMES.filter(l => l.stage === stage).map(l => l.name)];
}
