import type * as cheerio from 'cheerio';
import { parseDateString } from '../../domain/dateParser.js';
import { toEpadsFederalReference } from '../../domain/epadsReference.js';
import type { PortalDefinition } from '../../domain/portalList.js';
import { isNonBidEvaluationOrPlanTitle, resolvePortalUrl, type RawScrapedItem } from '../parserHelpers.js';

const DETAIL_HREF = 'a[href*="/opportunities/federal/procurements/"]';
const clean = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim();

/** "Capital Development Authority (CDA) (Capital Development Authority (CDA))" -> "Capital Development Authority (CDA)". */
export function collapseDoubledOrganization(raw: string): string {
  const text = clean(raw);
  const half = (text.length - 3) / 2;
  if (Number.isInteger(half) && half > 2 && text.slice(half, half + 2) === ' (' && text.endsWith(')')) {
    const head = text.slice(0, half);
    if (text.slice(half + 2, -1) === head) return head;
  }
  return text;
}
/**
 * Parses one page of the federal EPADS home listing (`epads.gov.pk/?page=N`): one table row per open
 * procurement, with the full title and organization in tooltip attributes, the EPADS reference badge,
 * Published/Closing dates, procurement type and procedure.
 */
export function parseEpadsFederalListing($: cheerio.CheerioAPI, portal: PortalDefinition): RawScrapedItem[] {
  const items: RawScrapedItem[] = [];
  $('table tbody tr').each((_, el) => {
    const row = $(el);
    const link = row.find(DETAIL_HREF).first();
    if (!link.length) return;
    const directUrl = resolvePortalUrl(link.attr('href'), portal);

    const title = clean(link.find('span[title]').first().attr('title') || link.text());
    if (title.length <= 5 || isNonBidEvaluationOrPlanTitle(title, directUrl)) return;

    const firstCell = row.find('td').eq(1);
    const orgSpan = firstCell.children('span[title]').first();
    const organization = collapseDoubledOrganization(orgSpan.attr('title') || orgSpan.text()) || portal.name;
    const badgeText = clean(firstCell.find('.badge.bg-primary-subtle').first().text());
    const cellText = clean(firstCell.text());
    const underCorrigendum = /under corrigendum/i.test(cellText);
    const grievance = /grievance raised/i.test(cellText);

    const dateOf = (label: RegExp): string | undefined => {
      let value: string | undefined;
      row
        .find('td')
        .eq(2)
        .find('div.mb-1, div.mb-0')
        .each((__, d) => {
          const label$ = clean($(d).find('span').first().text());
          if (label.test(label$)) value = clean($(d).find('.badge').first().text());
        });
      return value;
    };
    const published = dateOf(/published/i);
    const closing = dateOf(/closing/i);

    const typeCell = row.find('td').eq(3);
    const procType = clean(typeCell.find('.badge').first().text());
    const procedure = clean(typeCell.find('span.d-block').first().text());
    const prequal = /with pre-?qualification/i.test(clean(typeCell.text()));

    const description = [
      [procType, procedure].filter(Boolean).join(' · '),
      prequal ? 'With prequalification' : '',
      grievance ? 'Grievance raised' : '',
      badgeText ? `EPADS ${badgeText}` : ''
    ]
      .filter(Boolean)
      .join(' — ');

    items.push({
      referenceNo: toEpadsFederalReference(badgeText) ?? (badgeText || undefined),
      title,
      organization,
      directUrl,
      publishDate: (published && parseDateString(published)) || undefined,
      closingDate: closing ? parseDateString(closing) : undefined,
      description,
      isCorrigendum: underCorrigendum
    });
  });
  return items;
}
