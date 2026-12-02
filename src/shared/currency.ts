/**
 * Pure currency & magnitude parsing for tender `estimated_value` strings (Upgrade 4.2).
 *
 * Pakistani notices quote values as `PKR 25,000,000`, `Rs. 2.5 Million`, `Rs 3 Crore`, `15 Lac`,
 * `1,20,00,000` (lakh grouping) or, for multilateral portals, `USD 1.2M` / `$450,000`. The parser
 * returns an approximate PKR amount, or `null` when the string is empty, unparseable or ambiguous
 * (ranges such as `10 - 20 Million`, percentages, multiple currencies).
 */

export const DEFAULT_USD_TO_PKR_RATE = 278;

export interface ParsedEstimatedValue {
  /** Rounded PKR amount. */
  pkr: number;
  /** Currency the notice was quoted in. */
  currency: 'PKR' | 'USD';
  /** `true` when an FX conversion was applied, so the PKR amount is approximate. */
  approx: boolean;
}

const MAGNITUDES: { pattern: RegExp; factor: number }[] = [
  { pattern: /^(?:billion|bn|b)\b/i, factor: 1e9 },
  { pattern: /^(?:crores?|cr)\b/i, factor: 1e7 },
  { pattern: /^(?:million|mn|mil|m)\b/i, factor: 1e6 },
  { pattern: /^(?:lakhs?|lacs?|lac)\b/i, factor: 1e5 },
  { pattern: /^(?:thousand|k)\b/i, factor: 1e3 }
];

const NUMBER = /(\d{1,3}(?:,\d{2,3})+|\d+)(\.\d+)?/;
const USD_MARKER = /\bUSD\b|US\s?\$|\$/i;
const PKR_MARKER = /\bPKR\b|\bRs\.?(?=[\s\d]|$)|\brupees?\b/i;
const RANGE =
  /\d[\d,.]*\s*(?:million|mn|m|billion|bn|b|crores?|cr|lakhs?|lacs?|k)?\s*(?:-|–|—|\bto\b|~)\s*(?:PKR|Rs\.?|USD|US\$|\$)?\s*\d/i;

/** Parses an `estimated_value` string into PKR with currency + approximation metadata. */
export function parseEstimatedValue(
  rawValue: string | null | undefined,
  usdToPkrRate: number = DEFAULT_USD_TO_PKR_RATE
): ParsedEstimatedValue | null {
  if (typeof rawValue !== 'string') return null;
  const text = rawValue.replace(/\s+/g, ' ').trim();
  if (!text || text.length > 200) return null;
  if (/\bbetween\b/i.test(text) || RANGE.test(text)) return null;

  const isUsd = USD_MARKER.test(text);
  const isPkr = PKR_MARKER.test(text);
  if (isUsd && isPkr) return null; // mixed currencies are ambiguous

  const match = NUMBER.exec(text);
  if (!match) return null;
  const after = text.slice(match.index + match[0].length).trimStart();
  if (after.startsWith('%')) return null;

  let amount = Number(match[1].replace(/,/g, '') + (match[2] ?? ''));
  if (!Number.isFinite(amount) || amount <= 0) return null;

  let hasMagnitude = false;
  for (const m of MAGNITUDES) {
    if (m.pattern.test(after)) {
      amount *= m.factor;
      hasMagnitude = true;
      break;
    }
  }

  // Bare numbers without a currency marker or magnitude word are only trusted when clearly monetary.
  if (!isUsd && !isPkr && !hasMagnitude && amount < 10000) return null;

  if (isUsd) {
    const rate = Number.isFinite(usdToPkrRate) && usdToPkrRate > 0 ? usdToPkrRate : DEFAULT_USD_TO_PKR_RATE;
    return { pkr: Math.round(amount * rate), currency: 'USD', approx: true };
  }
  return { pkr: Math.round(amount), currency: 'PKR', approx: false };
}

/** Approximate PKR value of an `estimated_value` string, or `null` when unparseable or ambiguous. */
export function parseEstimatedValueToPkr(
  rawValue: string | null | undefined,
  usdToPkrRate: number = DEFAULT_USD_TO_PKR_RATE
): number | null {
  return parseEstimatedValue(rawValue, usdToPkrRate)?.pkr ?? null;
}

/** Compact PKR display: `PKR 950K`, `PKR 12.5M`, `PKR 1.25B`. */
export function formatPkrCompact(value: number, opts: { approx?: boolean } = {}): string {
  const prefix = opts.approx ? 'approx. PKR ' : 'PKR ';
  const abs = Math.abs(value);
  const trim = (n: number, digits: number) => n.toFixed(digits).replace(/\.0+$|(\.\d*?)0+$/, '$1');
  if (abs >= 1e9) return `${prefix}${trim(value / 1e9, 2)}B`;
  if (abs >= 1e6) return `${prefix}${trim(value / 1e6, 1)}M`;
  if (abs >= 1e3) return `${prefix}${trim(value / 1e3, 0)}K`;
  return `${prefix}${Math.round(value)}`;
}
