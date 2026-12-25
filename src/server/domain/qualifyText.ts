import { parseAmountPkr } from './eligibilityParsing.js';

/**
 * Reading the figures in an RFP line (EX-1b). The rule for all of it: when the wording is not plain, read nothing,
 * and the page says to check by hand.
 */

const WORDS = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');

/** Lower case, "five (5)" and "five" as 5, and no thousands commas, so figures can be matched. */
export function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/\b[a-z]+\s*\((\d+)\)/g, '$1')
    .replace(new RegExp(`\\b(${WORDS.join('|')})\\b`, 'g'), w => String(WORDS.indexOf(w) + 1));
}

/** Clause, section and phase numbers are never counts or marks. */
export function withoutSectionNumbers(line: string): string {
  return line.replace(
    /\b(clause|section|sec\.|phase|para(graph)?|annex(ure)?|item|form|schedule|rule|part|article|serial|sr\.|no\.)\s*[-#]?\s*\d+(\.\d+)*/g,
    '$1'
  );
}

export type Currency = 'PKR' | 'USD' | 'other';

export interface Money {
  value: number;
  currency: Currency;
  /** A floor to reach, or a ceiling not to pass. */
  role: 'min' | 'max';
}

export interface Amounts {
  list: Money[];
  /** The line talks about money but no figure could be read from it. */
  unread: boolean;
  /** The figure is for all the projects together, not for each one. */
  combined: boolean;
}

const CODE = 'pkr|rupees|rs\\.?|usd|eur|gbp|aed|sar';
const UNIT = 'billion|bn|crore|cr|million|mn|m|lakh|lac|thousand|k';
const MONEY = new RegExp(
  `(?:\\b(${CODE})|(us\\s?\\$|\\$|€|£))\\s*(\\d+(?:\\.\\d+)?)(?:\\s*(${UNIT})\\b)?` +
    `|(\\d+(?:\\.\\d+)?)\\s*(billion|crore|million|lakh)\\b(?:\\s*(usd|us dollars?|dollars?|euros?|pounds?|rupees|pkr))?`,
  'g'
);
const FOREIGN = /\b(usd|dollars?|eur|euros?|gbp|pounds?|aed|sar|riyals?|yen|jpy|cny|rmb)\b|[$€£¥]/;
const MONEY_TALK = /\b(pkr|rupees|usd|dollars?|euros?|million|billion|crore|lakh)\b|\brs\.|[$€£]/;
const CEILING = /(max(imum)?\.?|up ?to|upto|not more than|no more than|not exceed\w*|below|under)\s*(of\s*)?$/;
const LOWER_THAN = /(?<!\b(not|no) )less than\s*$/;

export function currencyOf(word: string): Currency {
  if (/^(pkr|rupees|rs)/.test(word)) return 'PKR';
  return /usd|dollar|\$/.test(word) ? 'USD' : 'other';
}

/** A record or a line that names foreign money; its figure is never read as rupees. */
export const namesForeignMoney = (text: string): boolean => FOREIGN.test(text.toLowerCase());

/** Every amount a line names, in the currency it is written in. A year is never an amount. */
export function amountsOf(text: string): Amounts {
  const line = plain(text);
  const list: Money[] = [];
  for (const m of line.matchAll(MONEY)) {
    const word = m[1] ?? m[2] ?? m[7] ?? '';
    const figure = m[3] ?? m[5];
    const unit = m[4] ?? m[6] ?? '';
    if (!unit && /^(19|20)\d\d$/.test(figure)) continue;
    const value = parseAmountPkr(`${figure} ${unit}`);
    if (value == null) continue;
    const currency = word ? currencyOf(word) : FOREIGN.test(line) ? 'other' : 'PKR';
    const before = line.slice(Math.max(0, m.index - 30), m.index);
    list.push({ value, currency, role: CEILING.test(before) || LOWER_THAN.test(before) ? 'max' : 'min' });
  }
  return {
    list,
    unread: list.length === 0 && MONEY_TALK.test(line),
    combined: /\b(combined|cumulative|aggregate|totall?ing|in total|total (value|worth|cost))\b/.test(line)
  };
}

/** Wording that sets a ceiling or counts something that is not finished work, so no minimum can be read from it. */
export const LIMIT_WORDS =
  /(?<!\b(not|no) )\bless than\b|\b(not more than|no more than|not exceed\w*|maximum|max|up ?to|upto|at most|ongoing|on-going|litigation|in hand|under execution|under implementation|pending|blacklist\w*|terminat\w*|abandon\w*|disput\w*|arbitration)\b/;
