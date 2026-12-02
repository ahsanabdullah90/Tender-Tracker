import * as cheerio from 'cheerio';
import { BidBrief } from '../../shared/types.js';

export interface EpmsDetailMetadata {
  description?: string;
  location?: string;
  bidBrief?: BidBrief;
}

/**
 * Deterministically extracts structured BidBrief fields, city, and full tender description
 * from an EPMS PPRA `/public/tenders/tender-details/<TS_ID>` page with zero AI API calls.
 */
export function parseEpmsDetailHtml(html: string): EpmsDetailMetadata | null {
  const $ = cheerio.load(html);
  const fields: Record<string, string> = {};

  $('.list-group-item').each((_, item) => {
    const label = $(item).find('.detail-label').first().text().replace(/\s+/g, ' ').trim().toLowerCase();
    if (!label) return;
    const valEl = $(item).find('.flex-grow-1').first();
    const val = (valEl.length ? valEl.text() : $(item).text()).replace(/\s+/g, ' ').trim();
    if (val && val !== '-') {
      fields[label] = val;
    }
  });

  if (Object.keys(fields).length === 0) return null;

  const bidSecRaw = fields['bid security'];
  const bidSecNormalized = bidSecRaw ? bidSecRaw.replace(/(?:PKR|Rs\.?|[, \t])/gi, '') : '';
  const bidSecurityAmount =
    bidSecRaw && !/^0+(?:\.0+)?$/i.test(bidSecNormalized)
      ? /^(?:PKR|Rs)/i.test(bidSecRaw)
        ? bidSecRaw
        : `PKR ${bidSecRaw}`
      : null;
  const bidMethod = fields['procurement procedure'] || null;
  const bidValidity = fields['bid validity'] || null;
  const inquiryRef = fields['tender no / reference no / tender inquiry no'] || null;
  const contactPerson = fields['contact person'] || null;
  const contactEmail = fields['contact email'] || null;
  const contactPhone = fields['contact phone'] || null;

  const contactBits = [contactPerson, contactPhone, contactEmail].filter(Boolean).join(' · ');
  const summaryParts = [
    inquiryRef ? `Inquiry Ref: ${inquiryRef}` : '',
    bidValidity ? `Bid Validity: ${bidValidity}` : '',
    contactBits ? `Contact: ${contactBits}` : ''
  ].filter(Boolean);

  const deliverablesSummary =
    summaryParts.length > 0 ? summaryParts : fields['description'] ? [fields['description'].slice(0, 220)] : [];

  const bidBrief: BidBrief | undefined =
    bidSecurityAmount || bidMethod || deliverablesSummary.length > 0
      ? {
          bidSecurityAmount,
          tenderFee: null,
          requiredRegistrations: [],
          requiredExperience: null,
          deliverablesSummary,
          bidMethod
        }
      : undefined;

  return {
    description: fields['description'] || undefined,
    location: fields['city'] || undefined,
    bidBrief
  };
}
