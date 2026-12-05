import { describe, expect, it } from 'vitest';
import { evaluateGroup, matchesWanted, prepareTenderText, stemWord } from '../../src/server/domain/keywordRules.js';
import { explainTrackMiss, matchTracks } from '../../src/server/domain/trackMatcher.js';
import { canonicalizeSpelling, variantsOf } from '../../src/shared/keywordVariants.js';

const text = (title: string, buyer = '', extra = '') => prepareTenderText({ title, buyer, body: `${title} ${extra}` });

describe('keyword group rules (MATCH-9)', () => {
  it('does not let an ignore word in the buyer name or the documents cancel a title match', () => {
    const works = {
      name: 'School, college & university works',
      positive_keywords: ['renovation'],
      required_keywords: ['university', 'dentistry'],
      negative_keywords: ['medical']
    };
    const lumhs = matchTracks(
      {
        title: 'Repair & Renovation of Existing Building of Dentistry LUMHS Jamshoro',
        organization: 'Liaquat University of Medical & Health Sciences',
        description: 'Medical college block'
      },
      [works]
    );
    expect(lumhs.matchedTracks).toEqual(['School, college & university works']);
  });

  it('stops a group when an ignore word is in the title, and explains it', () => {
    const solar = { name: 'Solar', positive_keywords: ['solar'], negative_keywords: ['geyser'] };
    const item = { title: 'Supply of solar geyser units', organization: 'TMA' };
    expect(matchTracks(item, [solar]).matchedTracks).toEqual([]);
    expect(explainTrackMiss(item, [solar])).toEqual([{ track: 'Solar', wanted: 'solar', ignore: 'geyser' }]);
  });

  it('lets a starred always-keep word beat ignore words, including the common list', () => {
    const solar = {
      name: 'Solar',
      positive_keywords: ['solar'],
      always_keep_keywords: ['solarization'],
      negative_keywords: ['hospital'],
      common_ignore_keywords: ['furniture']
    };
    expect(evaluateGroup(solar, text('Solarization of DHQ hospital')).hits).toEqual(['solarization']);
    expect(evaluateGroup(solar, text('Solar lights and furniture')).blocked).toEqual({
      wanted: 'solar',
      ignore: 'furniture'
    });
  });

  it('needs an "only together with" word, found in the text or the buyer name', () => {
    const works = { name: 'Works', positive_keywords: ['construction'], required_keywords: ['school', 'university'] };
    expect(evaluateGroup(works, text('Construction of road')).hits).toEqual([]);
    expect(evaluateGroup(works, text('Construction of boundary wall at GBPS', '', 'primary school')).hits).toEqual([
      'construction'
    ]);
    expect(evaluateGroup(works, text('Construction of library block', 'air university')).hits).toEqual([
      'construction'
    ]);
  });

  it('matches a buyers list against the buyer name only', () => {
    const orgs = { name: 'Priority orgs', buyer_keywords: ['PSDF'] };
    expect(evaluateGroup(orgs, text('Hiring of training partners', 'psdf lahore')).hits).toEqual(['PSDF']);
    expect(evaluateGroup(orgs, text('PSDF scheme evaluation', 'planning department')).hits).toEqual([]);
  });

  it('matches wanted phrases in any word order within a short window, except phrases with joining words', () => {
    const t = text('Construction of Library and Classroom Block at H-11 Campus');
    expect(matchesWanted(t, 'classroom construction')).toBe(true);
    expect(
      matchesWanted(text('Classroom furniture for the new road construction site office'), 'classroom construction')
    ).toBe(false);
    expect(matchesWanted(text('Of supply chain audit'), 'supply of')).toBe(false);
  });

  it('matches common tender spellings: upgradation, M&R, const., maintainance', () => {
    expect(matchesWanted(text('Upgradation of GGHS Larkana'), 'upgrade')).toBe(true);
    expect(matchesWanted(text('M&R Programme 2026-27 @ GBPS Kotri'), 'maintenance and repair')).toBe(true);
    expect(matchesWanted(text('Maintenance and repair of schools'), 'M&R')).toBe(true);
    expect(matchesWanted(text('Maintenance and repair of schools'), 'maintenance')).toBe(true);
    expect(matchesWanted(text('Const. of exam hall'), 'construction')).toBe(true);
    expect(matchesWanted(text('Annual maintainance of IT lab'), 'maintenance')).toBe(true);
    expect(canonicalizeSpelling('Solarisation of BHU')).toBe('solarization of bhu');
  });

  it('keeps ignore words exact (variants never widen an exclusion)', () => {
    const g = { name: 'G', positive_keywords: ['school'], negative_keywords: ['upgrade'] };
    expect(evaluateGroup(g, text('Upgradation of school building')).hits).toEqual(['school']);
  });

  it('lists the spellings a wanted word also covers', () => {
    expect(variantsOf('upgrade')).toEqual(['upgradation', 'upgrading']);
    expect(variantsOf('school upgradation')).toContain('school upgrade');
    expect(variantsOf('classroom')).toEqual([]);
    expect(stemWord('classrooms')).toBe('classroom');
    expect(stemWord('facilities')).toBe('facility');
  });
});
