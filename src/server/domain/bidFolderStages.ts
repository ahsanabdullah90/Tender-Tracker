/**
 * The fixed stage folders directly under the OneDrive Opportunities folder (the operator's folder rules,
 * `Folder Tracking Rules for Tender Tracker App.md`) and how app stages map to them. The app never creates or
 * renames these folders.
 */
import path from 'path';
import type { OpportunityStatus } from '../../shared/types.js';

export const STAGE_FOLDERS = ['To Be Decided', 'Planned', 'In Progress', 'Applied', 'Closed'] as const;
export type StageFolder = (typeof STAGE_FOLDERS)[number];

/** Where a newly tracked bid's folder is made. */
export const NEW_FOLDER_STAGE: StageFolder = 'To Be Decided';

/** App stage -> stage folder (null: Passed, which has no folder). */
const STATUS_STAGE: Record<OpportunityStatus, StageFolder | null> = {
  'New Opportunity': 'To Be Decided',
  Watching: 'To Be Decided',
  'Under Review': 'To Be Decided',
  Planned: 'Planned',
  'Preparing Bid': 'In Progress',
  Submitted: 'Applied',
  Won: 'Closed',
  Lost: 'Closed',
  Passed: null
};

/** Stage folder -> the app stage a folder moved there by hand means. Closed is Won or Lost: never guessed. */
const STAGE_STATUS: Record<StageFolder, OpportunityStatus | null> = {
  'To Be Decided': 'Under Review',
  Planned: 'Planned',
  'In Progress': 'Preparing Bid',
  Applied: 'Submitted',
  Closed: null
};

export function stageForStatus(status: OpportunityStatus): StageFolder | null {
  return STATUS_STAGE[status] ?? null;
}

export function statusForStage(stage: StageFolder): OpportunityStatus | null {
  return STAGE_STATUS[stage];
}

export function isStageFolder(name: string): name is StageFolder {
  return (STAGE_FOLDERS as readonly string[]).includes(name);
}

/** The stage folder a bid folder sits directly inside, or null when it is elsewhere under the root. */
export function stageOfFolder(root: string, folder: string): StageFolder | null {
  const rel = path.relative(path.resolve(root), path.resolve(folder)).split(/[\\/]/);
  if (rel.length !== 2 || rel[0] === '..') return null;
  const match = STAGE_FOLDERS.find(s => s.toLowerCase() === rel[0].toLowerCase());
  return match ?? null;
}
