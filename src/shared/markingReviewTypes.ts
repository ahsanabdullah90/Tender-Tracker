/** Marking-scheme review (S2): the draft proposal scored against the RFP's evaluation criteria that carry marks. */

/** One evaluation criterion with the marks the draft earns for it and what would earn more. */
export interface MarkingCriterionResult {
  /** Id of the `tender_requirements` line the criterion came from. */
  requirement_id: string;
  text: string;
  /** Marks the RFP gives the criterion. */
  max: number;
  /** Marks the review gives the draft, never above `max`. */
  score: number;
  /** Where the draft loses marks on this criterion. */
  lost: string;
  /** What to add to earn them. */
  add: string;
}

/** One saved review of one set of draft versions. */
export interface MarkingReview {
  id: string;
  tender_id: string;
  /** The draft versions that were scored, such as "Technical proposal v2, Declarations v1". */
  draft_label: string;
  model: string;
  total_score: number;
  total_max: number;
  /** True when the draft was longer than the review can read, so the end of it was not scored. */
  truncated: boolean;
  created_at: string;
  results: MarkingCriterionResult[];
}

export interface MarkingReviewHistoryItem {
  id: string;
  created_at: string;
  draft_label: string;
  total_score: number;
  total_max: number;
}

export interface MarkingReviewState {
  tender_id: string;
  /** Evaluation criteria with marks, read from the RFP (compliance matrix); the review needs at least one. */
  criteria_count: number;
  criteria_marks: number;
  /** False until a proposal draft exists. */
  has_draft: boolean;
  /** The newest saved review, or null. */
  latest: MarkingReview | null;
  /** False when the drafts or the criteria changed since `latest` was made. */
  current: boolean;
  /** Earlier reviews of this tender, newest first (without `latest`). */
  history: MarkingReviewHistoryItem[];
}
