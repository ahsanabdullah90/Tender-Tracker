import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { runWithProfile } from '../db/profileContext.js';
import { countProfiles, getProfileById } from '../db/repositories/profilesRepo.js';
import { sendError } from './httpErrors.js';

/** The header that names the profile a request is for. The client sends it with every call from P-3 on. */
export const PROFILE_HEADER = 'x-profile-id';

/**
 * Routes that carry nothing per-profile, so they work with no profile named: the health check, the profile list the
 * switcher reads, the shared scanner and the tray's polls (the tray shows the union of every profile, P-2b).
 */
const NO_PROFILE_NEEDED: RegExp[] = [
  /^\/health$/,
  /^\/profiles(\/|$)/,
  /^\/scan\/(status|start)$/,
  /^\/system\/(shutdown|digest)$/,
  /^\/system\/network(\/check)?$/
];

/**
 * Puts every request in the context of one profile (P-2a, PR-6). The profile comes from the `X-Profile-Id` header and
 * must exist. With one profile a missing header means that profile, so today's app keeps working unchanged; with two
 * or more a missing header is refused instead of silently using the default, so one profile's work can never land in
 * another's by mistake.
 */
export function profileRequestContext(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const named = req.header(PROFILE_HEADER)?.trim();
    if (named) {
      if (!getProfileById(named)) {
        sendError(res, 400, `Unknown profile "${named}".`, 'PROFILE_UNKNOWN');
        return;
      }
      runWithProfile(named, () => next());
      return;
    }
    if (NO_PROFILE_NEEDED.some(rule => rule.test(req.path)) || countProfiles() <= 1) {
      next();
      return;
    }
    sendError(res, 400, 'This request needs a profile: send the X-Profile-Id header.', 'PROFILE_REQUIRED');
  };
}
