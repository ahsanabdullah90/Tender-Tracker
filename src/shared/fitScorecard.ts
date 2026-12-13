/** `GET /api/fit/scorecard`: the numbers on the Today "Finding good fits" card. */

/** Tracked tenders and Inbox decisions are counted over this many days. */
export const FIT_SCORECARD_DAYS = 30;
/** New Inbox tenders per day are averaged over this many days... */
export const FIT_SCORECARD_DAILY_DAYS = 7;
/** ...and compared with the operator's target. */
export const INBOX_TARGET_MIN = 10;
export const INBOX_TARGET_MAX = 15;

export interface FitScorecard {
  /** Tenders tracked in the window, by how they were found. */
  tracked: { keywords: number; aiOnly: number; manual: number };
  /** Inbox decisions in the window, bulk clean-ups and undone ones left out. */
  inbox: { passed: number; tracked: number };
  /** Average new Inbox tenders per day, one decimal. */
  newPerDay: number;
}
