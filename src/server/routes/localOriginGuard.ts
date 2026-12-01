import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { sendError } from './httpErrors.js';

/**
 * Loopback hostnames the single-operator console may be addressed by.
 * Extra hostnames can be allowed via the comma-separated `TT_ALLOWED_HOSTS` env var.
 */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** `Sec-Fetch-Site` values a same-origin browser request (or a typed URL) can carry. */
const ALLOWED_FETCH_SITES = new Set(['same-origin', 'none']);

function allowedHosts(): Set<string> {
  const extra = (process.env.TT_ALLOWED_HOSTS ?? '')
    .split(',')
    .map(h => h.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...LOOPBACK_HOSTS, ...extra]);
}

/** Extracts the lowercase hostname (without port) from a `Host` header value. */
export function hostnameFromHostHeader(hostHeader: string): string {
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? value : value.slice(0, end + 1);
  }
  const colon = value.lastIndexOf(':');
  return colon === -1 ? value : value.slice(0, colon);
}

export type GuardVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Pure decision function for {@link localOriginGuard}. Exported for unit tests.
 *
 * Rules (all must pass):
 *  1. `Host` must be a loopback hostname (defeats DNS-rebinding).
 *  2. If `Origin` is present it must equal `http(s)://<Host>` exactly (defeats CSRF from
 *     other sites *and* other localhost ports).
 *  3. If `Sec-Fetch-Site` is present it must be `same-origin` or `none` (blocks cross-site
 *     top-level navigations such as a hostile `<a href=".../backups/x/download">`).
 *
 * Non-browser local clients (curl, tests, scripts) send no Origin/Sec-Fetch headers and
 * are accepted as long as they address a loopback host.
 */
export function evaluateLocalRequest(headers: {
  host?: string;
  origin?: string;
  secFetchSite?: string;
}): GuardVerdict {
  const host = headers.host?.trim();
  if (!host) return { ok: false, reason: 'Missing Host header' };
  const hostname = hostnameFromHostHeader(host);
  if (!allowedHosts().has(hostname)) {
    return { ok: false, reason: `Host "${hostname}" is not allowed` };
  }

  const origin = headers.origin?.trim();
  if (origin) {
    const lowerHost = host.toLowerCase();
    if (origin.toLowerCase() !== `http://${lowerHost}` && origin.toLowerCase() !== `https://${lowerHost}`) {
      return { ok: false, reason: 'Cross-origin request rejected' };
    }
  }

  const fetchSite = headers.secFetchSite?.trim().toLowerCase();
  if (fetchSite && !ALLOWED_FETCH_SITES.has(fetchSite)) {
    return { ok: false, reason: 'Cross-site request rejected' };
  }

  return { ok: true };
}

/**
 * Express middleware that confines the console to same-origin loopback traffic.
 * Mounted first in `createApp()` so it protects the API, the SPA and backup downloads.
 */
export const localOriginGuard: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  const verdict = evaluateLocalRequest({
    host: req.headers.host,
    origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
    secFetchSite: typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : undefined
  });
  if (!verdict.ok) {
    console.warn(`[Security] Rejected ${req.method} ${req.originalUrl}: ${verdict.reason}`);
    sendError(res, 403, verdict.reason, 'FORBIDDEN');
    return;
  }
  next();
};
