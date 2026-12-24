import { describe, expect, it } from 'vitest';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { getPortalAdapter } from '../../src/server/scrapers/adapters/registry.js';
import { parsePortalHtml } from '../../src/server/scrapers/portalParsers.js';

const portal = PORTAL_DEFINITIONS.find(p => p.id === 'navttc')!;

const card = (opts: { type: string; title: string; href: string; win?: string; expired?: boolean }) => `
  <article class="notice-card${opts.expired ? ' is-expired' : ''}" data-notice-item data-type="${opts.type}">
    <div class="notice-card__top"><span class="notice-card__date">
      <time datetime="2026-12-18T08:18:04+00:00">18 Dec 2026</time></span></div>
    <h3 class="notice-card__title"><a href="${opts.href}">
      ${opts.title}   </a></h3>
    ${opts.win ? `<p class="notice-card__window"><span class="notice-card__win notice-card__win--end">${opts.win}</span></p>` : ''}
  </article>`;

const page = (cards: string) => `<html><body><div class="ntc-grid">${cards}</div></body></html>`;

describe('NAVTTC own-site adapter (EX-4b)', () => {
  it('is the registered adapter for the portal', () => {
    expect(getPortalAdapter('navttc').portalIds).toContain('navttc');
  });

  it('reads tender cards and procurement notices, with the closing date and the advert file', () => {
    const { items } = parsePortalHtml(
      page(
        card({ type: 'tender', title: 'Supply of Computer Lab Equipment', href: '/wp-content/uploads/a.pdf' }) +
          card({
            type: 'notice',
            title: 'EOI for Industry Led Training Programme',
            href: 'https://navttc.gov.pk/Resources/EOI%20Training.pdf',
            win: '<i></i> Ends 01 Jan 2027'
          })
      ),
      portal
    );
    expect(items.map(i => i.title)).toEqual([
      'Supply of Computer Lab Equipment',
      'EOI for Industry Led Training Programme'
    ]);
    expect(items[0]).toMatchObject({
      directUrl: 'https://navttc.gov.pk/wp-content/uploads/a.pdf',
      attachmentUrls: ['https://navttc.gov.pk/wp-content/uploads/a.pdf'],
      publishDate: '2026-12-18T08:18:04+00:00',
      closingDate: null
    });
    expect(items[1].closingDate).toMatch(/^2027-01-01T/); // explicit-now: compared with the card text above
  });

  it('skips expired cards and notices that are not calls for bids, and does not fall back to other parsers', () => {
    const { items } = parsePortalHtml(
      page(
        card({ type: 'tender', title: 'Hiring of Security Services', href: '/a.pdf', expired: true }) +
          card({ type: 'notice', title: 'Office Timings During Ramazan', href: '/b.pdf' })
      ),
      portal
    );
    expect(items).toEqual([]);
  });
});
