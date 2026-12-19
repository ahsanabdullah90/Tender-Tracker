import { describe, it, expect } from 'vitest';
import { isDetailPageDiscoveryUrl, isEpadsFederalDetailDiscoveryUrl } from '../../src/shared/detailDiscovery.js';

describe('federal EPADS tender pages are queued for document discovery', () => {
  const tenderPage = 'https://epads.gov.pk/opportunities/federal/procurements/241404';

  it('treats a federal EPADS tender page as a detail page to inspect', () => {
    expect(isDetailPageDiscoveryUrl(tenderPage, 'epads_federal')).toBe(true);
    expect(isDetailPageDiscoveryUrl(`${tenderPage}/`, 'epads_federal')).toBe(true);
    expect(isDetailPageDiscoveryUrl(`${tenderPage}?tab=documents`, null)).toBe(true);
    expect(isEpadsFederalDetailDiscoveryUrl('https://www.epads.gov.pk/opportunities/federal/procurements/1')).toBe(
      true
    );
  });

  it('leaves listing pages, other portals and direct files alone', () => {
    expect(isDetailPageDiscoveryUrl('https://epads.gov.pk/', 'epads_federal')).toBe(false);
    expect(isDetailPageDiscoveryUrl('https://epads.gov.pk/opportunities/federal/procurements', 'epads_federal')).toBe(
      false
    );
    expect(isDetailPageDiscoveryUrl('https://epads.gov.pk/opportunities/federal/procurements/abc', null)).toBe(false);
    expect(isDetailPageDiscoveryUrl(tenderPage, 'sppra')).toBe(false);
    expect(
      isDetailPageDiscoveryUrl(
        'https://pa.epads.gov.pk/procurement/SBD/p241404/bidding-document.pdf?download=true',
        'epads_federal'
      )
    ).toBe(false);
  });
});
