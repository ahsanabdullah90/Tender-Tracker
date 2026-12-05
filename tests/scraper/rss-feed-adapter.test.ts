import { describe, it, expect } from 'vitest';
import type { PortalDefinition } from '../../src/server/domain/portalList.js';
import {
  isRssOrAtomFeed,
  parseRssOrAtomFeed,
  unwrapFeedLink
} from '../../src/server/scrapers/adapters/rssFeedAdapter.js';
import { parseWithAdapters } from '../../src/server/scrapers/adapters/registry.js';

const rssPortal: PortalDefinition = {
  id: 'custom_google_alert',
  name: 'Google Alerts — Pakistan Solar & TVET',
  category: 'Aggregator',
  tier: 'http',
  baseUrl: 'https://www.google.com',
  tendersUrl: 'https://www.google.com/alerts/feeds/12345/67890',
  description: 'Google Alerts Atom RSS feed',
  defaultKeywords: ['solar', 'tvet'],
  accessMode: 'rss',
  verifiedStatus: 'RSS feed'
};

const GOOGLE_ALERTS_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>tag:google.com,2005:reader/user/123/state/com.google/alerts/1</id>
  <title>Google Alert - site:gov.pk tender solar</title>
  <updated>2026-12-03T10:00:00Z</updated>
  <entry>
    <id>tag:google.com,2013:googlealerts/feed:1001</id>
    <title type="html">Tender Notice for &lt;b&gt;Solarization&lt;/b&gt; of 20 Schools (NIT No. EDU-SOLAR-2026-09)</title>
    <link href="https://www.google.com/url?rct=j&amp;sa=t&amp;url=https://education.kp.gov.pk/tenders/solar-nit-2026.pdf&amp;ct=ga&amp;cd=CAIy" />
    <published>2026-12-03T08:30:00Z</published>
    <updated>2026-12-03T08:30:00Z</updated>
    <content type="html">Last date for submission is 28-12-2026 at 11:00 AM. Download &lt;a href="https://education.kp.gov.pk/docs/boq.pdf"&gt;BOQ&lt;/a&gt;.</content>
    <author><name>Google Alerts</name></author>
  </entry>
  <entry>
    <id>tag:google.com,2013:googlealerts/feed:1002</id>
    <title type="html">Technical Evaluation Report for IT Equipment</title>
    <link href="https://www.google.com/url?rct=j&amp;sa=t&amp;url=https://hec.gov.pk/eval-report&amp;ct=ga" />
    <published>2026-12-03T09:00:00Z</published>
    <content type="html">Evaluation report posted.</content>
  </entry>
</feed>`;

const WORDPRESS_RSS_20 = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Pakistan NGO Procurement Feed</title>
    <link>https://ngoprocurement.org.pk</link>
    <item>
      <title>RFP-2026-44: Vocational Training Delivery in Swat &amp; Chitral</title>
      <link>https://ngoprocurement.org.pk/tenders/rfp-2026-44/</link>
      <pubDate>Thu, 03 Dec 2026 09:00:00 +0500</pubDate>
      <dc:creator>Mountain Youth Foundation</dc:creator>
      <description><![CDATA[<p>Proposals must be submitted on or before 30 December 2026.</p>]]></description>
      <enclosure url="https://ngoprocurement.org.pk/wp-content/uploads/tor-rfp-44.pdf" type="application/pdf" />
    </item>
  </channel>
</rss>`;

describe('Google Alerts Atom & RSS 2.0 Feed Adapter', () => {
  it('detects Atom and RSS XML payloads accurately', () => {
    expect(isRssOrAtomFeed(GOOGLE_ALERTS_ATOM, rssPortal)).toBe(true);
    expect(isRssOrAtomFeed(WORDPRESS_RSS_20)).toBe(true);
    expect(isRssOrAtomFeed('<!DOCTYPE html><html><body><table></table></body></html>')).toBe(false);
  });

  it('unwraps Google Alerts /url?url= redirects and blocks private IPs (SEC-5)', () => {
    expect(
      unwrapFeedLink(
        'https://www.google.com/url?rct=j&sa=t&url=https://education.kp.gov.pk/tenders/solar.pdf&ct=ga',
        rssPortal
      )
    ).toBe('https://education.kp.gov.pk/tenders/solar.pdf');

    expect(unwrapFeedLink('https://www.google.com/url?url=http://127.0.0.1:8080/admin', rssPortal)).toBe(
      rssPortal.tendersUrl
    );
  });

  it('parses Google Alerts Atom entries, strips HTML, extracts dates/refs/PDFs, and skips evaluation reports', () => {
    const items = parseRssOrAtomFeed(GOOGLE_ALERTS_ATOM, rssPortal);
    expect(items).toHaveLength(1);

    const [first] = items;
    expect(first.title).toBe('Tender Notice for Solarization of 20 Schools (NIT No. EDU-SOLAR-2026-09)');
    expect(first.directUrl).toBe('https://education.kp.gov.pk/tenders/solar-nit-2026.pdf');
    expect(first.organization).toBe('education.kp.gov.pk');
    expect(first.referenceNo).toBe('EDU-SOLAR-2026-09');
    expect(first.publishDate).toBe('2026-12-03T08:30:00.000Z');
    expect(first.closingDate).toBeTruthy();
    expect(first.attachmentUrls).toContain('https://education.kp.gov.pk/tenders/solar-nit-2026.pdf');
    expect(first.attachmentUrls).toContain('https://education.kp.gov.pk/docs/boq.pdf');
  });

  it('parses RSS 2.0 feeds via parseWithAdapters without requiring custom portal code', () => {
    const res = parseWithAdapters(WORDPRESS_RSS_20, {
      ...rssPortal,
      baseUrl: 'https://ngoprocurement.org.pk',
      tendersUrl: 'https://ngoprocurement.org.pk/feed/',
      accessMode: 'public',
      sessionCookies: undefined
    });

    expect(res.hitlRequired).toBe(false);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].title).toContain('Vocational Training Delivery');
    expect(res.items[0].organization).toBe('Mountain Youth Foundation');
    expect(res.items[0].directUrl).toBe('https://ngoprocurement.org.pk/tenders/rfp-2026-44/');
    expect(res.items[0].attachmentUrls).toContain('https://ngoprocurement.org.pk/wp-content/uploads/tor-rfp-44.pdf');
  });
});
