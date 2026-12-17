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
  /** Other portal listings sharing this folder (one opportunity); Pass then only detaches this listing. */
  sharedWith?: number;
  /** A different folder already holding one of this bid's documents: "Looks like the same opportunity as …". */
  suggestion?: { path: string; name: string } | null;
}

/** A bid folder the operator can attach a listing to ("Use an existing opportunity folder"). */
export interface BidFolderCandidate {
  path: string;
  name: string;
  stage: string | null;
  listings: { title: string; reference: string | null; portal: string | null }[];
  /** Same organisation and the folder name ends in "(EOI)" or "(PQ)": likely the earlier round of this bid. */
  suggested: boolean;
}

/** A folder the Settings panel lists as needing the operator's attention. */
export interface BidFolderProblem {
  path: string;
  name: string;
  tenderId: string;
}

export interface BidFolderSettings {
  enabled: boolean;
  root: string;
  rootExists: boolean;
  /** Fixed stage folders (`To Be Decided`, `Planned`, `In Progress`, `Submitted`, `Closed`) missing under `root`. */
  missingStageFolders?: string[];
}

export interface BrowseFolderResult {
  path: string | null;
  cancelled: boolean;
  unsupported?: boolean;
}

export interface BidFolderSummary {
  settings: BidFolderSettings;
  folders: number;
  pending: number;
  errors: BidFolderStatus[];
  /** App folders not directly inside a stage folder. */
  misplaced?: BidFolderProblem[];
  /** Folders whose marker carries a tender id another folder also carries. */
  duplicates?: BidFolderProblem[];
}
