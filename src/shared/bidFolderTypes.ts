/** OneDrive bid folder API shapes, shared by `services/bidFolderSync.ts` and the client. */

export type BidFolderState = 'none' | 'ok' | 'pending' | 'error' | 'disabled';

export interface BidFolderStatus {
  tenderId: string;
  state: BidFolderState;
  path: string | null;
  message: string | null;
  updatedAt: string;
}

export interface BidFolderSettings {
  enabled: boolean;
  root: string;
  inboxSubfolder: string;
  rootExists: boolean;
}

export interface BidFolderSummary {
  settings: BidFolderSettings;
  folders: number;
  pending: number;
  errors: BidFolderStatus[];
}
