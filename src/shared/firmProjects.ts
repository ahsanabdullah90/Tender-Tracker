/** Firm Vault projects register (V1): past projects as structured records, so the app can pick the best ones for an RFP. */

export type FirmProjectRole = 'lead' | 'jv_partner' | 'subconsultant';

export const FIRM_PROJECT_ROLE_LABELS: Record<FirmProjectRole, string> = {
  lead: 'Lead firm',
  jv_partner: 'JV partner',
  subconsultant: 'Sub-consultant'
};

/** What the operator types for one past project (all but the title and company are optional). */
export interface FirmProjectInput {
  company_id: string;
  title: string;
  client?: string | null;
  funder?: string | null;
  sector?: string | null;
  province?: string | null;
  /** Contract value in whole PKR. */
  value_pkr?: number | null;
  /** `YYYY-MM-DD`. */
  start_date?: string | null;
  end_date?: string | null;
  role?: FirmProjectRole;
  /** The firm's share of a joint venture, 0-100. */
  jv_share_pct?: number | null;
  reference_no?: string | null;
  description?: string | null;
  /** The Vault document that is the completion certificate. */
  certificate_item_id?: string | null;
  /** The project card this record was made from. */
  source_card_id?: string | null;
}

export interface FirmProject extends FirmProjectInput {
  id: string;
  role: FirmProjectRole;
  confirmed_at: string;
  created_at: string;
  updated_at: string;
}

/** A project card turned into a draft record. Nothing is saved until the operator confirms it. */
export interface FirmProjectSuggestion {
  source_card_id: string;
  card_title: string;
  draft: FirmProjectInput;
  /** Plain names of the facts the card did not hold, for the operator to fill in. */
  missing: string[];
}

/** What an RFP's "similar assignments" criterion asks for. Every part is optional. */
export interface ProjectRankCriteria {
  /** Sector words from the RFP and the tender title, lower case. */
  sectorWords: string[];
  /** How many projects the RFP asks for. */
  count?: number | null;
  /** Minimum value of each project, in PKR. */
  minValuePkr?: number | null;
  /** Funder named by the RFP, such as `World Bank`. */
  funder?: string | null;
  province?: string | null;
  /** Only projects finished within this many years count as recent. */
  recentYears?: number | null;
}

export interface RankedProject {
  project: FirmProject;
  /** 0-100. */
  score: number;
  /** False when the project is below the RFP's minimum value, so it cannot count for the criterion. */
  qualifies: boolean;
  /** False when the project has nothing in common with the RFP's subject. TECH-2 lists only similar, qualifying projects. */
  similar: boolean;
  /** Plain reasons for the rank, in order of weight. */
  reasons: string[];
}

export interface ProjectRankResult {
  /** The best 3 to 5 (or the RFP's own count), best first. */
  best: RankedProject[];
  /** How many confirmed projects were looked at. */
  considered: number;
  criteria: ProjectRankCriteria;
}
