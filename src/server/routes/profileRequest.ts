import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { runWithProfile } from '../db/profileContext.js';
import { countProfiles, getProfileById } from '../db/repositories/profilesRepo.js';
import { sendError } from './httpErrors.js';

/** The header that names the profile a request is for. The client sends it with every call from P-3 on. */
export const PROFILE_HEADER = 'x-profile-id';

/**
 * Where a request that cannot set a header names its profile instead (`?profile=<id>`): the links and downloads a
 * browser opens by itself (the calendar export, proposal drafts and snippets).
 */
export const PROFILE_QUERY = 'profile';

/**
 * Routes that carry nothing per-profile, so they work with no profile named: the health check, the profile list the
 * switcher reads, the shared scanner and its live stream (an EventSource cannot send headers), the tray's polls (the
 * tray shows the union of every profile), document files, backups and sync, and log files.
 */
const NO_PROFILE_NEEDED: RegExp[] = [
  /^\/health$/,
  /^\/profiles(\/|$)/,
  /^\/scan\/(status|start|stream)$/,
  /^\/system\/(shutdown|digest|logs)(\/|$)/,
  /^\/system\/network(\/check)?$/,
  /^\/dossiers(\/|$)/,
  /^\/backups(\/|$)/,
  /^\/sync(\/|$)/
];

function queryProfile(req: Request): string | undefined {
  const raw = req.query[PROFILE_QUERY];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

/**
 * Puts every request in the context of one profile (P-2a, PR-6). The profile comes from the `X-Profile-Id` header (or
 * the `?profile=` query for links the browser opens itself) and must exist. With one profile a missing one means that
 * profile, so today's app keeps working unchanged; with two or more it is refused instead of silently using the
 * default, so one profile's work can never land in another's by mistake.
 */
export function profileRequestContext(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const named = req.header(PROFILE_HEADER)?.trim() || queryProfile(req);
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
