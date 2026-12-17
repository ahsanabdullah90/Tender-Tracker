import type { OpportunityStatus } from './tenderStatus.js';

export const CHECKLIST_ITEM_STATUSES = ['needed', 'in_progress', 'ready', 'na'] as const;
export type ChecklistItemStatus = (typeof CHECKLIST_ITEM_STATUSES)[number];

export const CHECKLIST_ITEM_CATEGORIES = ['form', 'compliance', 'financial', 'custom'] as const;
export type ChecklistItemCategory = (typeof CHECKLIST_ITEM_CATEGORIES)[number];

export interface TenderChecklistItem {
  id: string;
  tender_id: string;
  category: ChecklistItemCategory;
  title: string;
  source_ref: string | null;
  status: ChecklistItemStatus;
  linked_file: string | null;
  due_at: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ChecklistSummary {
  total: number;
  ready: number;
  inProgress: number;
  needed: number;
  na: number;
}

export const MILESTONE_KINDS = [
  'pre_bid_meeting',
  'clarification_deadline',
  'bid_security_due',
  'bid_opening',
  'custom'
] as const;
export type MilestoneKind = (typeof MILESTONE_KINDS)[number];

export interface TenderMilestone {
  id: string;
  tender_id: string;
  kind: MilestoneKind;
  title: string;
  due_at: string;
  location_or_note: string | null;
  source: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UpcomingMilestoneItem {
  milestone: TenderMilestone;
  tender_title: string;
  organization: string;
  pipeline_status: OpportunityStatus;
}

export interface OneDriveDeliverableMatch {
  itemId: string;
  title: string;
  filename: string;
}

export interface ProposalOneDriveExportResult {
  folderPath: string;
  exported: Array<{
    kind: 'docx' | 'xlsx';
    filename: string;
    targetPath: string;
  }>;
}
/** Which file of a Proposal Studio draft an action works on (S-2). The server picks the path from the draft id. */
export type ProposalDraftFileKind = 'docx' | 'working' | 'xlsx';

export interface ProposalDraftPreview {
  kind: ProposalDraftFileKind;
  filename: string;
  /** `docx` previews carry `html` (rebuilt from a short list of safe tags); `xlsx` previews carry `sheets`. */
  format: 'docx' | 'xlsx';
  html?: string;
  sheets?: Array<{ name: string; rows: string[][] }>;
  /** True when the preview was cut short (long document or big sheet). */
  truncated: boolean;
}

export interface ProposalDraftDeleteResult {
  /** Names of the draft's own files sent to the Recycle Bin. */
  removedLocal: string[];
  /** Names of unchanged copies of them removed from the OneDrive bid folder. */
  removedOneDrive: string[];
}
