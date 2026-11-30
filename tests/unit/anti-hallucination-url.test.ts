import { describe, it, expect } from 'vitest';
import {
  extractMarkdownLinks,
  tokenizeWords,
  resolveAntiHallucinatedUrl,
  CandidateLink
} from '../../src/server/domain/detailDiscovery.js';

describe('Sentinel Feature E: Anti-Hallucination URL Resolver', () => {
  describe('extractMarkdownLinks', () => {
    it('extracts [Label](URL) markdown links correctly', () => {
      const markdown = `
        # Tender Notices
        Here are the latest notices:
        - [Supply of IT Equipment](https://portal.gov.pk/tenders/it-equipment.pdf)
        - [Solar Panels Installation](https://portal.gov.pk/downloads/solar.pdf)
        - Regular text without link
        - [Procurement Rules](https://ppra.org.pk/rules.pdf)
      `;
      const links = extractMarkdownLinks(markdown);
      expect(links).toHaveLength(3);
      expect(links[0]).toEqual({
        text: 'Supply of IT Equipment',
        url: 'https://portal.gov.pk/tenders/it-equipment.pdf'
      });
      expect(links[1]).toEqual({
        text: 'Solar Panels Installation',
        url: 'https://portal.gov.pk/downloads/solar.pdf'
      });
    });

    it('returns empty array when text has no markdown links', () => {
      expect(extractMarkdownLinks('')).toEqual([]);
      expect(extractMarkdownLinks('No links here')).toEqual([]);
    });
  });

  describe('tokenizeWords', () => {
    it('extracts lowercase words >= 3 chars, filtering out pure numbers', () => {
      const words = tokenizeWords('Supply of 500 Laptops & Desktops at Lahore-2026');
      expect(words.has('supply')).toBe(true);
      expect(words.has('laptops')).toBe(true);
      expect(words.has('desktops')).toBe(true);
      expect(words.has('lahore')).toBe(true);
      expect(words.has('500')).toBe(false);
      expect(words.has('of')).toBe(false); // length < 3
    });
  });

  describe('resolveAntiHallucinatedUrl', () => {
    const candidateLinks: CandidateLink[] = [
      {
        text: 'Supply and Installation of Solar Inverters in Gujranwala',
        url: 'https://gepco.com.pk/uploads/solar-inverters-notice.pdf'
      },
      {
        text: 'Procurement of Core Network Hardware and Switches',
        url: 'https://gepco.com.pk/tenders/core-network-switches.pdf'
      },
      {
        text: 'Download Document',
        url: 'https://gepco.com.pk/files/fiber-optic-cables-tender.pdf'
      },
      {
        text: 'Home',
        url: 'https://gepco.com.pk/'
      }
    ];

    it('replaces a hallucinated URL with the real document link via substring match', () => {
      const hallucinated = 'https://gepco.com.pk/tender/solar-inverters-fake-123';
      const title = 'Supply and Installation of Solar Inverters in Gujranwala Division';
      const resolved = resolveAntiHallucinatedUrl(title, hallucinated, candidateLinks, 0.3);
      expect(resolved).toBe('https://gepco.com.pk/uploads/solar-inverters-notice.pdf');
    });

    it('replaces a hallucinated URL with the real document link via word overlap', () => {
      const hallucinated = 'https://gepco.com.pk/fake/hardware-404';
      const title = 'Tender for Acquisition of High-End Core Network Switches and Routers';
      const resolved = resolveAntiHallucinatedUrl(title, hallucinated, candidateLinks, 0.3);
      expect(resolved).toBe('https://gepco.com.pk/tenders/core-network-switches.pdf');
    });

    it('resolves using URL slug tokens when candidate text is generic (e.g. Download Document)', () => {
      const hallucinated = 'https://gepco.com.pk/not-found';
      const title = 'Supply of Fiber Optic Cables';
      const resolved = resolveAntiHallucinatedUrl(title, hallucinated, candidateLinks, 0.3);
      expect(resolved).toBe('https://gepco.com.pk/files/fiber-optic-cables-tender.pdf');
    });

    it('upgrades a generic root URL to a specific opportunity link', () => {
      const genericUrl = 'https://gepco.com.pk/';
      const title = 'Supply and Installation of Solar Inverters in Gujranwala';
      const resolved = resolveAntiHallucinatedUrl(title, genericUrl, candidateLinks, 0.3);
      expect(resolved).toBe('https://gepco.com.pk/uploads/solar-inverters-notice.pdf');
    });

    it('preserves a valid, verified non-generic candidate URL when already correct', () => {
      const genuineUrl = 'https://gepco.com.pk/uploads/solar-inverters-notice.pdf';
      const title = 'Supply and Installation of Solar Inverters';
      const resolved = resolveAntiHallucinatedUrl(title, genuineUrl, candidateLinks, 0.3);
      expect(resolved).toBe(genuineUrl);
    });

    it('falls back to proposed URL when no candidate meets threshold', () => {
      const unresolvable = 'https://gepco.com.pk/unrelated-tender';
      const title = 'Catering and Canteen Services Contract';
      const resolved = resolveAntiHallucinatedUrl(title, unresolvable, candidateLinks, 0.3);
      expect(resolved).toBe(unresolvable);
    });

    it('returns proposed URL when candidate list is empty', () => {
      const url = 'https://example.com/item';
      expect(resolveAntiHallucinatedUrl('Any title', url, [])).toBe(url);
    });
  });
});
