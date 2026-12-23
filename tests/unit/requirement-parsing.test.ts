import { describe, expect, it } from 'vitest';
import {
  planRequirementReading,
  requirementsFromAiJson,
  sourceFromCitation
} from '../../src/server/domain/requirementParsing.js';
import { cleanRequirementInputs } from '../../src/server/db/repositories/tenderRequirementsRepo.js';

describe('choosing the pages to read', () => {
  const corpus = [
    '[RFP.pdf p.1]\nGeneral background of the project and the agency history.',
    '[RFP.pdf p.2]\nThe bidder shall submit audited accounts. Evaluation criteria: technical 70 marks.',
    '[RFP.pdf p.3]\nMap of the district and photographs.',
    '[RFP.pdf p.4]\nThe technical proposal must include a methodology and work plan.'
  ].join('\n\n');

  it('keeps only pages with requirement wording, in document order, with their tags', () => {
    const { batches: parts, pagesTotal } = planRequirementReading(corpus);
    const batches = parts.map(p => p.text);
    expect(parts).toHaveLength(1);
    expect(parts[0].pages).toBe(2);
    expect(pagesTotal).toBe(4);
    expect(batches[0]).toContain('[RFP.pdf p.2]');
    expect(batches[0]).toContain('[RFP.pdf p.4]');
    expect(batches[0]).not.toContain('p.3');
    expect(batches[0].indexOf('p.2]')).toBeLessThan(batches[0].indexOf('p.4]'));
  });

  it('splits a long pack into batches and caps their number', () => {
    const long = Array.from(
      { length: 40 },
      (_, i) => `[RFP.pdf p.${i + 1}]\n${'The bidder shall comply. '.repeat(400)}`
    ).join('\n\n');
    const plan = planRequirementReading(long, 10_000, 2);
    expect(plan.batches.length).toBeLessThanOrEqual(2);
    expect(plan.batches.every(b => b.text.length <= 10_000 + 6_100)).toBe(true);
    expect(plan.pagesTotal).toBe(40);
    expect(plan.batches.reduce((n, b) => n + b.pages, 0)).toBeLessThan(40);
  });

  it('gives nothing for a text with no requirement wording', () => {
    expect(planRequirementReading('[a p.1]\nhello world').batches).toEqual([]);
  });
});

describe('reading the model answer', () => {
  it('turns tags into plain sources', () => {
    expect(sourceFromCitation('[RFP.pdf p.12]')).toBe('RFP.pdf p.12');
    expect(sourceFromCitation(null)).toBe('');
  });

  it('reads an object or a bare list and drops unusable lines', () => {
    const parsed = {
      requirements: [
        { text: 'Submit three copies', kind: 'requirement', category: 'submission', citation: '[RFP.pdf p.9]' },
        { text: 'Methodology', kind: 'criterion', category: 'technical', points: '30', citation: 'RFP.pdf p.20' },
        { nothing: true },
        'junk'
      ]
    };
    const items = requirementsFromAiJson(parsed);
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ kind: 'criterion', points: 30, source: 'RFP.pdf p.20' });
    expect(requirementsFromAiJson([{ text: 'x y z' }])).toHaveLength(1);
    expect(requirementsFromAiJson('nope')).toEqual([]);
  });

  it('cleans lines: no repeats, safe kinds, marks make a criterion', () => {
    const cleaned = cleanRequirementInputs([
      { text: 'Submit   three copies.', category: 'bogus' },
      { text: 'submit three copies' },
      { text: 'Technical approach', points: 25 },
      { text: '   ' }
    ]);
    expect(cleaned).toHaveLength(2);
    expect(cleaned[0]).toMatchObject({ text: 'Submit three copies.', category: 'other', kind: 'requirement' });
    expect(cleaned[1]).toMatchObject({ kind: 'criterion', points: 25 });
  });
});
