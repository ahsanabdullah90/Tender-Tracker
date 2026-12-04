import type { ScraperErrorCode } from '../../shared/types';

/**
 * Plain-language explanations of scraper error codes for the Portals page. The raw code and the
 * scraper's own message stay available in a tooltip for troubleshooting.
 */
export const PORTAL_ERROR_TEXT: Record<ScraperErrorCode, string> = {
  NETWORK_UNREACHABLE: "Couldn't reach the website",
  TIMEOUT: 'The website took too long to respond',
  TLS_ERROR: 'Secure connection handshake failed with this server',
  WAF_BLOCKED: "The website's firewall blocked automated access — open it in your regular browser",
  CLOUDFLARE_HITL: 'The website wants a person to confirm before showing tenders',
  LOGIN_REQUIRED: 'The website needs you to sign in',
  HTTP_4XX_5XX: 'The website returned an error page',
  PARSE_EMPTY: 'The page loaded but no tenders were found'
};

/** Friendly text for a portal's last error, or the raw message when there is no known code. */
export function friendlyPortalError(code?: string | null, message?: string | null): string | null {
  if (code && code in PORTAL_ERROR_TEXT) return PORTAL_ERROR_TEXT[code as ScraperErrorCode];
  const raw = message?.trim();
  return raw ? raw : code ? `Unexpected problem (${code})` : null;
}

/** Tooltip with the technical detail behind the friendly text. */
export function portalErrorDetail(code?: string | null, message?: string | null): string {
  return [code, message?.trim()].filter(Boolean).join(' · ');
}
