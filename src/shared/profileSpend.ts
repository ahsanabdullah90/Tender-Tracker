/**
 * Fit-check spend per profile (P-4a, R-0 section 8). The fit check runs once for each profile that matched a listing,
 * so a second profile adds cost; the app only warns when one profile passes this much in a day and never stops a check.
 */
export const FIT_SPEND_WARNING_USD = 1;

export interface ProfileFitSpend {
  profileId: string;
  profileName: string;
  /** The profile's fit-check spend today (Pakistan date), in US dollars. */
  todayUsd: number;
  /** True when `todayUsd` is over {@link FIT_SPEND_WARNING_USD}. */
  overWarning: boolean;
}

export interface FitSpendReport {
  /** Pakistan date the figures are for (YYYY-MM-DD). */
  date: string;
  warningUsd: number;
  /** The profile the request ran for, so the Inbox can warn about the profile on screen only. */
  activeProfileId: string;
  profiles: ProfileFitSpend[];
}
