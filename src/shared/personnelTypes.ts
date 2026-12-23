/** Firm Vault personnel database (V2): people, their positions, and the RFP key positions they are matched to. */

export const DEGREE_LEVELS = ['none', 'diploma', 'bachelors', 'masters', 'phd'] as const;
export type DegreeLevel = (typeof DEGREE_LEVELS)[number];

export const DEGREE_LEVEL_LABELS: Record<DegreeLevel, string> = {
  none: 'No degree stated',
  diploma: 'Diploma',
  bachelors: "Bachelor's",
  masters: "Master's",
  phd: 'PhD'
};

export const PERSON_AVAILABILITIES = ['available', 'partly', 'unavailable'] as const;
export type PersonAvailability = (typeof PERSON_AVAILABILITIES)[number];

export const PERSON_AVAILABILITY_LABELS: Record<PersonAvailability, string> = {
  available: 'Available',
  partly: 'Partly available',
  unavailable: 'Not available'
};

export interface PersonDegree {
  level: DegreeLevel;
  /** As written on the CV, e.g. "MSc Environmental Engineering". */
  title: string;
  institution?: string;
  year?: number | null;
}

/** One position the person held (a row of `firm_personnel_roles`). `end_date` null means current. */
export interface PersonRole {
  id: string;
  personnel_id: string;
  title: string;
  organization: string;
  project: string;
  start_date: string | null;
  end_date: string | null;
}

export type PersonRoleInput = Omit<PersonRole, 'id' | 'personnel_id'> & { id?: string };

export interface FirmPerson {
  id: string;
  company_id: string;
  full_name: string;
  degrees: PersonDegree[];
  /** Total years of professional experience, as confirmed by the operator. */
  total_years: number | null;
  languages: string[];
  availability: PersonAvailability;
  /** The CV file in the Vault (`knowledge_base_items.id`). */
  cv_item_id: string | null;
  /** The `personnel_cv` card this record was drafted from, if any. */
  source_card_id: string | null;
  /** 0 = draft, 1 = confirmed by the operator. Only confirmed people are matched and used in forms. */
  confirmed: 0 | 1;
  notes: string;
  roles: PersonRole[];
  created_at: string;
  updated_at: string;
}

export interface FirmPersonInput {
  id?: string;
  company_id: string;
  full_name: string;
  degrees: PersonDegree[];
  total_years: number | null;
  languages: string[];
  availability: PersonAvailability;
  cv_item_id: string | null;
  source_card_id: string | null;
  confirmed: boolean;
  notes: string;
  roles: PersonRoleInput[];
}

/** A person record drafted from a `personnel_cv` card. Nothing is saved until the operator confirms it. */
export interface PersonnelDraft extends Omit<FirmPersonInput, 'id' | 'confirmed'> {
  card_title: string;
  card_verified: boolean;
}

/** A position the RFP asks for, with its minimum requirements. */
export interface KeyPosition {
  id: string;
  title: string;
  min_years: number | null;
  /** The lowest degree accepted; null when the RFP states none. */
  min_degree: DegreeLevel | null;
  /** Fields of study named by the RFP, if any (for the operator's eye, not matched). */
  field: string;
  /** Other titles that count as the same kind of work. */
  similar_roles: string[];
}

export interface TenderKeyPositions {
  tender_id: string;
  positions: KeyPosition[];
  source: 'ai' | 'manual';
  updated_at: string;
}

export type RoleFit = 'exact' | 'similar' | 'none';

export interface PersonCandidate {
  person_id: string;
  full_name: string;
  company_id: string;
  score: number;
  years: number | null;
  degree: DegreeLevel;
  meets_years: boolean | null;
  meets_degree: boolean | null;
  role_fit: RoleFit;
  available: boolean;
  /** Plain reasons the person fits. */
  reasons: string[];
  /** Plain problems: what is short against the RFP minimum. */
  flags: string[];
  /** All stated minimums are met and a similar role is on record. */
  fully_meets: boolean;
}

export interface PositionMatch {
  position: KeyPosition;
  candidates: PersonCandidate[];
  /** The person assigned to this position (each person is used once), or null for a gap. */
  assigned: PersonCandidate | null;
  /** Why the position is a gap or only partly covered. */
  gaps: string[];
}

/** One row of the TECH-5/TECH-6 team form: a key position and the confirmed person assigned to it. */
export interface TeamCvRow {
  position: string;
  /** Empty when nobody confirmed fits the position (the form shows an action-required cell). */
  full_name: string;
  qualification: string;
  experience: string;
  company_id: string;
  /** The firm's short or legal name, so the form never prints a raw id. */
  company_name: string;
  /** Plain reasons the assigned person (or nobody) falls short, e.g. "8 years, needs 10". */
  flags: string[];
}

export interface PersonnelMatchResult {
  tender_id: string;
  matches: PositionMatch[];
  /** Positions with nobody who fully meets the minimums. */
  gap_count: number;
}
