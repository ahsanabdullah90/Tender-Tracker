import { describe, it, expect } from 'vitest';
import { prepareSemanticVector } from '../../src/server/domain/embeddingService.js';
import {
  containsKeyword,
  matchTracks,
  prepareActiveTracks,
  type MatchableItem
} from '../../src/server/domain/trackMatcher.js';
import {
  applyDocumentScopeToTracks,
  describeTrackMiss,
  explainTrackMiss,
  isGenericListing
} from '../../src/server/domain/trackMatcher.js';

describe('trackMatcher (Domain Track Matching & Word Boundary Logic)', () => {
  describe('containsKeyword', () => {
    it('returns false on empty text or empty keyword', () => {
      expect(containsKeyword('', 'solar')).toBe(false);
      expect(containsKeyword('some text', '')).toBe(false);
      expect(containsKeyword('', '')).toBe(false);
      expect(containsKeyword('   ', '   ')).toBe(false);
    });

    it('matches exact whole words case-insensitively', () => {
      expect(containsKeyword('Procurement of Solar Panels', 'solar')).toBe(true);
      expect(containsKeyword('procurement of SOLAR panels', 'solar')).toBe(true);
      expect(containsKeyword('procurement of solar panels', 'SOLAR')).toBe(true);
    });

    it('strictly enforces word boundaries (no substring false positives)', () => {
      // "care" must not match "car"
      expect(containsKeyword('Healthcare and medical supplies', 'car')).toBe(false);
      // "audit" must not match "it"
      expect(containsKeyword('Annual financial audit for FY 2026', 'it')).toBe(false);
      // "station" must not match "stationery"
      expect(containsKeyword('Railway station construction', 'stationery')).toBe(false);
      // "tar" must not match "target"
      expect(containsKeyword('Annual target achievement report', 'tar')).toBe(false);
    });

    it('supports bidirectional singular/plural and -y/-ies inflections (F7)', () => {
      expect(containsKeyword('Supply of high performance laptops', 'laptop')).toBe(true);
      expect(containsKeyword('Procurement of commercial buses for transit', 'bus')).toBe(true);
      expect(containsKeyword('Installation of solar panel units', 'solar panel')).toBe(true);
      expect(containsKeyword('Installation of solar panel units', 'solar panels')).toBe(true);
      expect(containsKeyword('Procurement of lithium batteries', 'battery')).toBe(true);
      expect(containsKeyword('Replacement of backup battery', 'batteries')).toBe(true);
      expect(containsKeyword('Hiring of consulting firms and consultancies', 'consultancy')).toBe(true);
      expect(containsKeyword('School supply distribution', 'school supplies')).toBe(true);
      expect(containsKeyword('Enterprise network switches for data centers', 'switch')).toBe(true);
      expect(containsKeyword('Network switch procurement', 'switches')).toBe(true);
      expect(containsKeyword('Wireless campus network', 'wireles')).toBe(false);
    });

    it('matches hyphenated and punctuation-adjacent words', () => {
      expect(containsKeyword('Solar-powered street light system', 'solar')).toBe(true);
      expect(containsKeyword('Supply of IT/network equipment', 'it')).toBe(true);
      expect(containsKeyword('(Solar) electrification of schools', 'solar')).toBe(true);
      expect(containsKeyword('High-end laptops/desktops', 'laptop')).toBe(true);
    });

    it('handles multi-word phrases with variable whitespace', () => {
      expect(containsKeyword('Procurement of civil   works and renovation', 'civil works')).toBe(true);
      expect(containsKeyword('Supply of computer hardware and peripherals', 'computer hardware')).toBe(true);
      expect(containsKeyword('Supply of computer and hardware peripherals', 'computer hardware')).toBe(false);
      expect(containsKeyword('Civil engineer for road works', 'civil works')).toBe(false);
    });
  });

  describe('matchTracks', () => {
    const mockTracks = [
      {
        id: 1,
        name: 'IT & Software',
        positive_keywords: ['software', 'laptop', 'computer hardware', 'server'],
        negative_keywords: ['furniture', 'janitorial']
      },
      {
        id: 2,
        name: 'Solar & Energy',
        positive_keywords: ['solar', 'inverter', 'photovoltaic'],
        negative_keywords: ['generator']
      }
    ];

    it('matches tenders with positive track keywords', () => {
      const item: MatchableItem = {
        title: 'Procurement of High End Laptops and Servers',
        organization: 'Punjab Information Technology Board',
        description: 'Supply and installation of branded core i7 laptops'
      };

      const result = matchTracks(item, mockTracks);
      expect(result.matchedTracks).toContain('IT & Software');
      expect(result.matchedKeywords).toContain('laptop');
      expect(result.matchedKeywords).toContain('server');
      expect(result.matchScore).toBeGreaterThanOrEqual(40);
    });

    it('strictly applies hard negative keyword gate (negative words veto match)', () => {
      const item: MatchableItem = {
        title: 'Supply of Office Furniture and Laptops',
        organization: 'Higher Education Commission',
        description: 'Package includes executive chairs, wooden tables and desks with janitorial services'
      };

      const result = matchTracks(item, mockTracks);
      // Even though "laptop" is present, "furniture" and "janitorial" veto IT & Software
      expect(result.matchedTracks).not.toContain('IT & Software');
    });

    it('is case-insensitive for text, organization, referenceNo, and keywords', () => {
      const itemWithMixedCase: MatchableItem = {
        title: 'rFp fOr cLoUd HoStInG',
        organization: 'NADRA Tech',
        referenceNo: 'NADRA-CLOUD-99'
      };

      const tracks = [
        {
          id: 'track-cloud',
          name: 'Cloud Services',
          positive_keywords: ['CLOUD HOSTING', 'nadra'],
          negative_keywords: ['HARDWARE']
        }
      ];

      const result = matchTracks(itemWithMixedCase, tracks);
      expect(result.matchedTracks).toEqual(['Cloud Services']);
      expect(result.matchedKeywords).toEqual(['CLOUD HOSTING', 'nadra']);
      expect(result.matchScore).toBe(40);
    });

    it('matches wanted words in referenceNo but never in the buyer name (MATCH-9)', () => {
      const itemMinimal: MatchableItem = {
        title: 'Annual General Supplies',
        organization: 'Pakistan Software Export Board',
        referenceNo: 'PSEB-ERP-05'
      };

      const tracks = [
        {
          id: 'track-erp',
          name: 'ERP Track',
          positive_keywords: ['ERP', 'Software Export'],
          negative_keywords: []
        }
      ];

      const result = matchTracks(itemMinimal, tracks);
      expect(result.matchedTracks).toEqual(['ERP Track']);
      expect(result.matchedKeywords).toEqual(['ERP']);
      expect(result.matchScore).toBe(30);
    });

    it('supports multiple matching tracks and aggregates keywords', () => {
      const baseItem: MatchableItem = {
        title: 'Enterprise Server and Microgrid Project',
        organization: 'NUST',
        description: 'High performance servers and solar inverters for campus.'
      };

      const tracks = [
        {
          id: 't1',
          name: 'Track 1',
          positive_keywords: ['servers'],
          negative_keywords: []
        },
        {
          id: 't2',
          name: 'Track 2',
          positive_keywords: ['solar', 'inverters'],
          negative_keywords: []
        }
      ];

      const result = matchTracks(baseItem, tracks);
      expect(result.matchedTracks).toEqual(['Track 1', 'Track 2']);
      expect(result.matchedKeywords).toEqual(['servers', 'solar', 'inverters']);
      expect(result.matchScore).toBe(60);
    });

    it('clamps minimum matchScore to 30 for single keyword hit', () => {
      const baseItem: MatchableItem = {
        title: 'Supply of Servers',
        organization: 'Org'
      };
      const tracks = [
        {
          id: 't1',
          name: 'Track 1',
          positive_keywords: ['servers'],
          negative_keywords: []
        }
      ];

      const result = matchTracks(baseItem, tracks);
      // 1 keyword * 20 = 20, clamped to min 30
      expect(result.matchScore).toBe(30);
    });

    it('clamps maximum matchScore to 100 for 5+ keyword hits', () => {
      const baseItem: MatchableItem = {
        title: 'Procurement of laptops, servers, software, network, hardware, switches',
        organization: 'PITB'
      };
      const tracks = [
        {
          id: 't1',
          name: 'Track 1',
          positive_keywords: ['laptops', 'servers', 'software', 'network', 'hardware', 'switches'],
          negative_keywords: []
        }
      ];

      const result = matchTracks(baseItem, tracks);
      expect(result.matchScore).toBe(100);
    });

    it('gracefully handles tracks with missing or empty keyword arrays', () => {
      const baseItem: MatchableItem = {
        title: 'General Supplies',
        organization: 'Org'
      };
      const tracks = [{ id: 'empty', name: 'Empty Track' }];

      const result = matchTracks(baseItem, tracks);
      expect(result.matchedTracks).toEqual([]);
      expect(result.matchedKeywords).toEqual([]);
      expect(result.matchScore).toBe(0);
    });

    it('suppresses generic portal organization name to prevent 100% false-positives', () => {
      // If organization matches portal name (e.g. National Disaster Management Authority),
      // organization name itself should not trigger false track matches
      const item: MatchableItem = {
        title: 'Construction of warehouse shelter',
        organization: 'National Disaster Management Authority (NDMA)',
        description: 'Civil construction of earthquake resistant shelter'
      };

      const result = matchTracks(item, mockTracks);
      expect(result.matchedTracks).toHaveLength(0);
    });

    it('returns empty matches when neither positive keywords nor semantic similarity meet thresholds', () => {
      const item: MatchableItem = {
        title: 'Supply of fresh milk and bakery items',
        organization: 'District Jail Lahore',
        description: 'Daily dietary provisions for inmates'
      };

      const result = matchTracks(item, mockTracks);
      expect(result.matchedTracks).toHaveLength(0);
      expect(result.matchedKeywords).toHaveLength(0);
      expect(result.matchScore).toBe(0);
    });
  });

  describe('Priority Education & Skills Organizations watchlist (Workstream F)', () => {
    const priorityOrgTrack = {
      id: 'track-priority-orgs',
      name: 'Priority Education & Skills Organizations',
      positive_keywords: [],
      // A buyers list: looked for in the buyer's name only (MATCH-9).
      buyer_keywords: [
        'PEF',
        'Punjab Education Foundation',
        'PEIMA',
        'Sindh Education Foundation',
        'SEF',
        'PSDF',
        'NAVTTC',
        'TEVTA',
        'STEVTA',
        'KPTEVTA',
        'BTEVTA',
        'KPITB',
        'Elementary & Secondary Education',
        'School Education Department',
        'BEF',
        'NCHD',
        'FDE',
        'MOFEPT',
        'Ignite',
        'PSEB',
        'HEC',
        'Reform Support Unit',
        'SE&LD',
        'School Education Dept',
        'BBSYDP',
        'ESEF',
        'KPE&SED',
        'KP-TEVTA',
        'Sindh Higher Education Commission'
      ],
      negative_keywords: [
        'supply of',
        'purchase of',
        'printing of',
        'lab equipment',
        'furniture',
        'stationery',
        'civil works',
        'building construction',
        'construction of',
        'rehabilitation of',
        'renovation of',
        'solar',
        'solarization',
        'gas',
        'ssgc',
        'uniform',
        'vehicle',
        'food',
        'catering',
        'canteen',
        'auction',
        'scrap'
      ],
      is_active: 1
    };

    it('matches education, PPP, and TVET service tenders from all priority organization watch targets', () => {
      const targetOrgs = [
        'PEF',
        'Punjab Education Foundation',
        'PEIMA',
        'Sindh Education Foundation',
        'SEF',
        'PSDF',
        'NAVTTC',
        'TEVTA',
        'STEVTA',
        'KPTEVTA',
        'BTEVTA',
        'KPITB',
        'Elementary & Secondary Education Department',
        'School Education Department',
        'BEF',
        'NCHD',
        'FDE',
        'MOFEPT',
        'Ignite',
        'PSEB',
        'HEC',
        'Reform Support Unit',
        'SE&LD',
        'School Education Dept',
        'BBSYDP',
        'ESEF',
        'KPE&SED',
        'KP-TEVTA',
        'Sindh Higher Education Commission'
      ];

      for (const org of targetOrgs) {
        const res = matchTracks(
          {
            title: 'Hiring of Training Service Providers and Third-Party Academic Evaluation',
            organization: org,
            description: 'Public-private partnership skills delivery and institutional assessment services'
          },
          [priorityOrgTrack]
        );
        expect(res.matchedTracks, `org ${org}`).toEqual(['Priority Education & Skills Organizations']);
        expect(res.matchScore).toBeGreaterThanOrEqual(30);
      }
    });

    it('matches real Sindh and KP education/skills agency variants with punctuation and abbreviations', () => {
      const sindhKpVariants = [
        'Reform Support Unit School Education Dept',
        'SE&LD Sindh',
        'School Education Dept Government of Sindh',
        'BBSYDP Sindh',
        'ESEF Peshawar',
        'KPE&SED',
        'KP-TEVTA',
        'Sindh Higher Education Commission'
      ];

      for (const org of sindhKpVariants) {
        const res = matchTracks(
          {
            title: 'Hiring of Third-Party Monitoring and Institutional Capacity Assessment Services',
            organization: org
          },
          [priorityOrgTrack]
        );
        expect(res.matchedTracks, `variant ${org}`).toEqual(['Priority Education & Skills Organizations']);
        expect(res.matchScore).toBeGreaterThanOrEqual(30);
      }

      const streamEvents = matchTracks(
        {
          title: 'Organization of Sindh Stream Events 2027 for SE&LD Schools',
          organization: 'Reform Support Unit School Education Dept'
        },
        [priorityOrgTrack]
      );
      expect(streamEvents.matchedTracks).toEqual(['Priority Education & Skills Organizations']);
      expect(streamEvents.matchScore).toBeGreaterThanOrEqual(30);
    });

    it('strictly excludes supply, civil construction, solar, gas, uniforms, vehicles, and food/catering even from priority organizations', () => {
      const blockedCases: Array<[string, string]> = [
        ['Punjab Education Foundation', 'Supply of Office Stationery and Printing Paper'],
        ['School Education Department', 'Rehabilitation of Dangerous School Buildings and Boundary Wall'],
        ['TEVTA Punjab', 'Construction of New Workshop Block and Civil Works'],
        ['FDE Islamabad', 'Solarization of Federal Public Schools and Solar Panels'],
        ['KPTEVTA Peshawar', 'Installation of Natural Gas Heating Pipeline'],
        ['PEIMA Lahore', 'Purchase of School Uniforms and Shoes for Students'],
        ['NAVTTC Islamabad', 'Procurement of Operational Vehicles and Vans'],
        ['Higher Education Commission (HEC)', 'Hiring of Catering and Food Services for Annual Conference'],
        [
          'Reform Support Unit School Education Dept',
          'Printing of Textbooks and Supply of Stationery for SE&LD Schools'
        ],
        ['SE&LD Sindh', 'Printing of Examination Answer Sheets for Secondary Schools'],
        ['KP-TEVTA', 'Supply of Lab Equipment and Workshop Machinery'],
        ['KPE&SED', 'Construction of Additional Classrooms and Civil Works'],
        ['ESEF Peshawar', 'Purchase of School Furniture and Stationery'],
        ['BBSYDP Sindh', 'Supply of Training Kits and Lab Equipment']
      ];

      for (const [org, title] of blockedCases) {
        const res = matchTracks({ title, organization: org }, [priorityOrgTrack]);
        expect(res.matchedTracks, `blocked: ${org} - ${title}`).toEqual([]);
      }
    });
  });

  describe('applyDocumentScopeToTracks (AUD-014)', () => {
    it('drops disproven semantic-only tracks and strips disproven track keywords when another track wins', () => {
      const solarTrack = {
        name: 'Solar Energy',
        positive_keywords: ['photovoltaic', 'inverter', 'solar panel'],
        negative_keywords: ['textile']
      };
      const trainingTrack = {
        name: 'Vocational Training',
        positive_keywords: ['curriculum development', 'training'],
        negative_keywords: []
      };

      // Case 1: Only semantic match on listing, document text describes unrelated civil/plumbing work -> drops to []
      const droppedAll = applyDocumentScopeToTracks(
        { matchedTracks: ['Solar Energy'], matchedKeywords: ['✨ Semantic (62%)'] },
        { title: 'General Works Package', organization: 'Department of Works' },
        'Scope of work covers municipal sewerage pipes and road paving works.',
        [solarTrack]
      );
      expect(droppedAll.tracks).toEqual([]);
      expect(droppedAll.keywords).toEqual([]);
      expect(droppedAll.changed).toBe(true);

      // Case 2: Solar was semantic in listing, document matches Training exact keyword -> Solar keywords/semantic stripped
      const replaced = applyDocumentScopeToTracks(
        { matchedTracks: ['Solar Energy'], matchedKeywords: ['photovoltaic', '✨ Semantic (61%)'] },
        { title: 'Institutional Support Package', organization: 'TEVTA' },
        'Detailed TOR focuses on curriculum development and faculty training modules.',
        [solarTrack, trainingTrack]
      );
      expect(replaced.tracks).toEqual(['Vocational Training']);
      expect(replaced.keywords).not.toContain('photovoltaic');
      expect(replaced.keywords).not.toContain('✨ Semantic (61%)');
      expect(replaced.keywords).toContain('training');
    });

    it('deduplicates matchedKeywords across tracks and matches prepareActiveTracks identically', () => {
      const sharedTracks = [
        { name: 'Domain A', positive_keywords: ['solar'], negative_keywords: [] },
        { name: 'Domain B', positive_keywords: ['Solar', 'inverter'], negative_keywords: [] }
      ];
      const item: MatchableItem = {
        title: 'Supply of solar system',
        organization: 'WAPDA'
      };
      const direct = matchTracks(item, sharedTracks);
      const prepared = matchTracks(item, prepareActiveTracks(sharedTracks));
      expect(direct.matchedTracks).toEqual(['Domain A', 'Domain B']);
      expect(direct.matchedKeywords).toEqual(['solar']);
      expect(direct.matchScore).toBe(30);
      expect(prepared).toEqual(direct);
    });
  });
});

describe('"only together with" words ignore document text (construction false positives)', () => {
  const schoolWorks = [
    {
      name: 'School works',
      positive_keywords: ['construction', 'civil works', 'renovation'],
      negative_keywords: ['road'],
      required_keywords: ['school', 'college', 'university', 'GPS']
    }
  ];
  const boilerplate =
    'Bidder engineer must hold a degree from a recognised university. Site GPS coordinates attached. ' +
    'Construction of drainage lines, manholes and civil works as per BOQ.';

  it('rejects an unrelated construction tender whose documents mention "university" or "GPS"', () => {
    const item: MatchableItem = {
      title: 'Construction of Drainage & Sewerage System at District Hub (Large Civil Works)',
      organization: 'Local Government Department'
    };
    const base = matchTracks(item, schoolWorks);
    expect(base.matchedTracks).toEqual([]);
    const withDocs = applyDocumentScopeToTracks(base, item, boilerplate, schoolWorks);
    expect(withDocs.tracks).toEqual([]);
  });

  it('still matches a school construction tender, from the title or the buyer name', () => {
    const byTitle: MatchableItem = {
      title: 'Construction of Additional Classrooms at GPS Chak 12',
      organization: 'District Education Authority'
    };
    const base = matchTracks(byTitle, schoolWorks);
    expect(base.matchedTracks).toEqual(['School works']);
    expect(applyDocumentScopeToTracks(base, byTitle, boilerplate, schoolWorks).tracks).toEqual(['School works']);

    const byBuyer: MatchableItem = {
      title: 'Renovation of Washrooms (East Wing)',
      organization: 'National University of Sciences and Technology'
    };
    expect(matchTracks(byBuyer, schoolWorks).matchedTracks).toEqual(['School works']);
  });

  it('lets document text add a wanted word once the listing names the school', () => {
    const generic: MatchableItem = { title: 'Tender Notice: GPS Kasur', organization: 'C&W Department' };
    const base = matchTracks(generic, schoolWorks);
    expect(base.matchedTracks).toEqual([]);
    const withDocs = applyDocumentScopeToTracks(base, generic, 'Scope: renovation of classrooms.', schoolWorks);
    expect(withDocs.tracks).toEqual(['School works']);
    expect(withDocs.keywords).toEqual(['renovation']);
  });
});

describe('documents add a group only to a listing that names no work (incidental words)', () => {
  const solar = [{ name: 'Solar', positive_keywords: ['solar', 'solar system'], negative_keywords: ['geyser'] }];
  // Keyword rules only: no similarity vector, so the test isolates the word rules.
  const curriculum = [
    { name: 'Curriculum', positive_keywords: ['curriculum'], negative_keywords: [], preparedSemantic: null }
  ];

  it('rejects a construction tender whose BOQ lists solar street lights', () => {
    const item: MatchableItem = {
      title: 'Construction of BT Road, Sewerage Line and Street Lights in District Kharan',
      organization: 'Local Government'
    };
    const base = matchTracks(item, solar);
    expect(base.matchedTracks).toEqual([]);
    const boq = 'Item 14: supply and fixing of solar street lights complete with solar system and battery.';
    expect(applyDocumentScopeToTracks(base, item, boq, solar).tracks).toEqual([]);
  });

  it('still matches a solar tender from its title, and a generic listing from its documents', () => {
    const titled: MatchableItem = { title: 'Solarization of Water Supply Scheme Duki', organization: 'PHE' };
    expect(matchTracks(titled, solar).matchedTracks).toEqual(['Solar']);
    const misspelt: MatchableItem = { title: 'Solariazation & Laying of Pipe Line', organization: 'PHE' };
    expect(matchTracks(misspelt, [{ name: 'Solar', positive_keywords: ['solarization'] }]).matchedTracks).toEqual([
      'Solar'
    ]);

    const generic: MatchableItem = { title: 'Tender Notice NIT No. 12/2026-27', organization: 'Works Department' };
    expect(isGenericListing(generic)).toBe(true);
    const scope = 'Scope of work: design, supply and installation of a 50 kW solar system.';
    expect(
      applyDocumentScopeToTracks({ matchedTracks: [], matchedKeywords: [] }, generic, scope, solar).tracks
    ).toEqual(['Solar']);
  });

  it('does not read "curriculum vitae" or "non-consultancy" as the wanted word', () => {
    const generic: MatchableItem = { title: 'General Works', organization: 'NTC' };
    const docs = 'Each key staff member shall attach a Curriculum Vitae signed by the candidate.';
    expect(
      applyDocumentScopeToTracks({ matchedTracks: [], matchedKeywords: [] }, generic, docs, curriculum).tracks
    ).toEqual([]);
    expect(containsKeyword('Request for Proposal · Non-consultancy Services', 'consultancy')).toBe(false);
    expect(containsKeyword('Type: Non Consulting Services', 'consulting')).toBe(false);
    expect(containsKeyword('Hiring of a consultancy firm', 'consultancy')).toBe(true);
  });
});

describe('explainTrackMiss (why a listing matched no group)', () => {
  const tracks = [
    { name: 'Solar', positive_keywords: ['solar', 'solarization'], negative_keywords: ['medical', 'geyser'] },
    { name: 'Education', positive_keywords: ['school'], negative_keywords: ['furniture'] }
  ];

  it('names the wanted word, the group and the ignore word that stopped it', () => {
    const blocked = explainTrackMiss(
      { title: 'Solar system for Liaquat University of Medical Sciences', organization: 'LUMHS' },
      tracks
    );
    expect(blocked).toEqual([{ track: 'Solar', wanted: 'solar', ignore: 'medical' }]);
    expect(describeTrackMiss(blocked)).toEqual({
      reason: 'ignore_word',
      detail: '"solar" matched Solar, but the ignore word "medical" stopped it',
      hadWantedWord: true
    });
  });

  it('reports no wanted word when nothing matched or only an ignore word did', () => {
    expect(explainTrackMiss({ title: 'Purchase of medical equipment', organization: 'DHQ' }, tracks)).toEqual([]);
    expect(describeTrackMiss([])).toEqual({ reason: 'no_keyword', detail: null, hadWantedWord: false });
  });
});

describe('similarity-only matches follow the group rules (MATCH-9)', () => {
  const title = 'Rooftop plant for medical ward';
  const track = (extra: Record<string, string[]>) => ({
    name: 'Solar',
    positive_keywords: ['photovoltaic'],
    negative_keywords: [] as string[],
    ...extra,
    preparedSemantic: prepareSemanticVector(title, null)
  });
  const item = (organization = 'Works Department'): MatchableItem => ({ title, organization });

  it('matches by similarity when no rule says otherwise', () => {
    expect(matchTracks(item(), [track({})]).matchedTracks).toEqual(['Solar']);
  });

  it('never lets similarity override an ignore word in the title', () => {
    expect(matchTracks(item(), [track({ negative_keywords: ['medical'] })]).matchedTracks).toEqual([]);
    expect(matchTracks(item(), [track({ common_ignore_keywords: ['ward'] })]).matchedTracks).toEqual([]);
  });

  it('accepts the "only together with" list in the buyer name, as keyword matches do', () => {
    const t = track({ required_keywords: ['university'] });
    expect(matchTracks(item(), [t]).matchedTracks).toEqual([]);
    expect(matchTracks(item('University of Sindh'), [t]).matchedTracks).toEqual(['Solar']);
  });
});
