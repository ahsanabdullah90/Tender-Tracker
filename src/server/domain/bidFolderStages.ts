/**
 * The fixed stage folders directly under the OneDrive Opportunities folder (the operator's folder rules,
 * `Folder Tracking Rules for Tender Tracker App.md`). The app never creates or renames these folders.
 */
import path from 'path';

export const STAGE_FOLDERS = ['To Be Decided', 'Planned', 'In Progress', 'Applied', 'Closed'] as const;
export type StageFolder = (typeof STAGE_FOLDERS)[number];

/** Where a newly tracked bid's folder is made. */
export const NEW_FOLDER_STAGE: StageFolder = 'To Be Decided';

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
