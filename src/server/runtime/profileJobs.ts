import { reportIgnoredError } from '../../shared/errors.js';
import { runWithProfile } from '../db/profileContext.js';
import { listProfiles } from '../db/repositories/profilesRepo.js';

/**
 * Background jobs and profiles (PR-5, P-2a). Work that is shared by every profile (the scan, the document queue, tender
 * summaries, backups, portal health, embeddings) runs once with no profile. Work that reads or writes per-profile state
 * (retention and expiry, the eligibility checks, the fit check) runs once for each profile, one after another, so jobs
 * never overlap and a failure in one profile does not stop the next. With one profile this is a single plain call.
 */

export interface ProfileJobResult<T> {
  profileId: string;
  ok: boolean;
  value?: T;
  error?: unknown;
}

function profileIds(): string[] {
  return listProfiles().map(p => p.id);
}

/** Runs `job` for each profile in turn; a failing profile is reported and the rest still run. */
export async function runForEachProfile<T>(
  label: string,
  job: (profileId: string) => Promise<T> | T
): Promise<ProfileJobResult<T>[]> {
  const results: ProfileJobResult<T>[] = [];
  for (const profileId of profileIds()) {
    try {
      results.push({ profileId, ok: true, value: await runWithProfile(profileId, () => job(profileId)) });
    } catch (error) {
      reportIgnoredError(`${label} (${profileId})`, error);
      results.push({ profileId, ok: false, error });
    }
  }
  return results;
}

/** The synchronous form of {@link runForEachProfile}, for jobs that do not await anything. */
export function runForEachProfileSync<T>(label: string, job: (profileId: string) => T): ProfileJobResult<T>[] {
  const results: ProfileJobResult<T>[] = [];
  for (const profileId of profileIds()) {
    try {
      results.push({ profileId, ok: true, value: runWithProfile(profileId, () => job(profileId)) });
    } catch (error) {
      reportIgnoredError(`${label} (${profileId})`, error);
      results.push({ profileId, ok: false, error });
    }
  }
  return results;
}

/**
 * The first failure among the results, rethrown. Used where a caller expects a rejected promise when its work failed
 * (the fit check chain), so one profile's failure still shows up after every profile has had its turn.
 */
export function throwFirstFailure<T>(results: ProfileJobResult<T>[]): void {
  const failed = results.find(r => !r.ok);
  if (failed) throw failed.error;
}
