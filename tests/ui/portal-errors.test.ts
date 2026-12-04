import { describe, expect, it } from 'vitest';
import { friendlyPortalError, PORTAL_ERROR_TEXT, portalErrorDetail } from '../../src/client/utils/portalErrors.js';

describe('portal error text (3.4)', () => {
  it('maps every scraper error code to plain language', () => {
    expect(friendlyPortalError('NETWORK_UNREACHABLE', 'ENOTFOUND')).toBe("Couldn't reach the website");
    expect(friendlyPortalError('TLS_ERROR', 'ERR_TLS')).toBe('Secure connection handshake failed with this server');
    expect(friendlyPortalError('WAF_BLOCKED', '403')).toBe(
      "The website's firewall blocked automated access — open it in your regular browser"
    );
    expect(friendlyPortalError('PARSE_EMPTY', null)).toBe('The page loaded but no tenders were found');
    for (const text of Object.values(PORTAL_ERROR_TEXT)) expect(text).not.toMatch(/[A-Z]{3,}_/);
  });

  it('falls back to the raw message, then to the unknown code', () => {
    expect(friendlyPortalError(null, '  Healed URL  ')).toBe('Healed URL');
    expect(friendlyPortalError('SOMETHING_NEW', null)).toBe('Unexpected problem (SOMETHING_NEW)');
    expect(friendlyPortalError(null, null)).toBeNull();
  });

  it('keeps the technical detail for the tooltip', () => {
    expect(portalErrorDetail('TIMEOUT', 'Timed out')).toBe('TIMEOUT · Timed out');
    expect(portalErrorDetail(null, 'Only message')).toBe('Only message');
  });
});
