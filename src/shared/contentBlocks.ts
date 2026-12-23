/** Approved text library (S4): reviewed, reusable wording the proposal drafting uses before writing anything new. */

export const CONTENT_BLOCK_SECTION_TYPES = [
  'firm_background',
  'methodology',
  'work_plan',
  'quality',
  'team_management',
  'hse',
  'risk',
  'declaration',
  'other'
] as const;

export type ContentBlockSectionType = (typeof CONTENT_BLOCK_SECTION_TYPES)[number];

export const CONTENT_BLOCK_SECTION_LABELS: Record<ContentBlockSectionType, string> = {
  firm_background: 'Firm background',
  methodology: 'Methodology',
  work_plan: 'Work plan',
  quality: 'Quality assurance',
  team_management: 'Team and management',
  hse: 'Health, safety, environment',
  risk: 'Risk management',
  declaration: 'Declaration or undertaking',
  other: 'Other'
};

/** What the operator types: the text and the tags that decide when it is offered to the drafting. */
export interface ContentBlockInput {
  title: string;
  body: string;
  section_type: ContentBlockSectionType;
  /** Empty means the text suits any sector. */
  sector?: string | null;
  /** Empty means the text suits any buyer; a named buyer limits it to tenders of that buyer. */
  buyer?: string | null;
  company_id?: string | null;
  source_draft_id?: string | null;
}

export interface ContentBlock {
  id: string;
  company_id: string | null;
  title: string;
  body: string;
  section_type: ContentBlockSectionType;
  sector: string | null;
  buyer: string | null;
  /** Set only when the operator approved the text; any later edit to the wording clears it. */
  approved_by: string | null;
  approved_at: string | null;
  last_used_at: string | null;
  use_count: number;
  source_draft_id: string | null;
  created_at: string;
  updated_at: string;
}
