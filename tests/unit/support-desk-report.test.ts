import { describe, expect, it } from 'vitest';
import { supportProblemSummary, supportReportText, type SupportProblemPortal } from '../../src/shared/supportDesk.js';

const portal = (over: Partial<SupportProblemPortal> = {}): SupportProblemPortal => ({
  portalId: 'sppra',
  portalName: 'SPPRA',
  total: 2,
  items: [
    {
      tenderId: 't1',
      reference: 'REF-1',
      title: 'Road works',
      state: 'failed',
      detail: 'HTTP 500 from the portal',
      since: '2026-12-18T06:00:00.000Z'
    },
    { tenderId: 't2', reference: null, title: 'Bridge', state: 'failed', detail: '', since: null }
  ],
  ...over
});

const NOW = new Date('2026-12-20T10:30:00.000Z');

describe('Support Desk report (DR-6)', () => {
  it('names the portal, each tender, what failed, since when and the last error, plus the contact', () => {
    const text = supportReportText([portal()], 'Hira, 0300 1234567', NOW);
    expect(text).toContain('Created: 2026-12-20 10:30 UTC');
    expect(text).toContain('Support Desk: Hira, 0300 1234567');
    expect(text).toContain('Portal: SPPRA (sppra)');
    expect(text).toContain('- REF-1: Road works');
    expect(text).toContain('What failed: The documents could not be downloaded after all retries');
    expect(text).toContain('Since: 2026-12-18');
    expect(text).toContain('Last error: HTTP 500 from the portal');
    expect(text).toContain('- Bridge');
    expect(text).toContain('Since: unknown');
    expect(text).toContain('Last error: none recorded');
    expect(text).toContain('holds no passwords, keys or documents');
  });

  it('limits the report to one portal and says how many tenders are not listed', () => {
    const other = portal({ portalId: 'kppra', portalName: 'KPPRA', total: 1, items: [portal().items[0]] });
    const only = supportReportText([portal({ total: 5 }), other], '', NOW, 'sppra');
    expect(only).toContain('Portal: SPPRA');
    expect(only).not.toContain('KPPRA');
    expect(only).toContain('...and 3 more.');
    expect(only).toContain('Support Desk: (not set in Settings & data)');
  });

  it('says so when nothing is open, and summarises a portal in one line', () => {
    expect(supportReportText([], '', NOW)).toContain('No document problems are open.');
    expect(supportProblemSummary(portal())).toBe(
      '2 tenders at SPPRA: the documents could not be downloaded after all retries'
    );
    const mixed = portal({ items: [portal().items[0], { ...portal().items[1], state: 'portal_blocked' }] });
    expect(supportProblemSummary(mixed)).toBe('2 tenders at SPPRA: documents could not be downloaded');
  });
});
