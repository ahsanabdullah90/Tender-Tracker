/** OneDrive bid folder API shapes, shared by `services/bidFolderSync.ts` and the client. */

/** `mismatch`: the folder and the bid disagree (for example a passed bid whose folder is still there); the sweep only reports it. */
export type BidFolderState = 'none' | 'ok' | 'pending' | 'error' | 'mismatch' | 'disabled';

export interface BidFolderStatus {
  tenderId: string;
  state: BidFolderState;
  path: string | null;
  message: string | null;
  updatedAt: string;
  /** Files in the folder outside `01 Tender Documents` (the operator's own work), when the folder exists. */
  ownFiles?: number;
}

export interface BidFolderSettings {
  enabled: boolean;
  root: string;
  rootExists: boolean;
}

export interface BidFolderSummary {
  settings: BidFolderSettings;
  folders: number;
  pending: number;
  errors: BidFolderStatus[];
}
