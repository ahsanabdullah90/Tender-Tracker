import { getTodayFitSpendByProfile, listProfiles } from '../db/index.js';
import { currentProfileId } from '../db/profileContext.js';
import { getPktDateKey } from '../../shared/pktDate.js';
import { FIT_SPEND_WARNING_USD, type FitSpendReport } from '../../shared/profileSpend.js';

/**
 * Each profile's fit-check spend today with a warning flag over $1 a day (P-4a). It only reports: nothing here, and
 * nothing that reads it, holds back a fit check (Claude stays uncapped, F2-25).
 */
export function buildFitSpendReport(pktDate: string = getPktDateKey()): FitSpendReport {
  const spend = getTodayFitSpendByProfile(pktDate);
  return {
    date: pktDate,
    warningUsd: FIT_SPEND_WARNING_USD,
    activeProfileId: currentProfileId(),
    profiles: listProfiles().map(p => {
      const todayUsd = spend.get(p.id) ?? 0;
      return { profileId: p.id, profileName: p.name, todayUsd, overWarning: todayUsd > FIT_SPEND_WARNING_USD };
    })
  };
}
