/**
 * P4-8: adds the one keyword history entry that was missing for the 17 Dec 2026 06:45 UTC change to the keyword
 * groups (made by a script before every write path recorded itself). The word lists are the ones written down in
 * section 4 of `docs/plans/2026-12-17-priority-2b-2c-and-keywords.md`. Nothing is changed in the groups and
 * nothing is re-scored: it only adds a history entry, marked as recorded afterwards so it cannot be undone.
 * Dry run by default (prints the entry); `--apply` writes it once (a second run finds it and stops).
 * Take a safety copy first: `npm run backup:safety -- before-keyword-history-entry`.
 * Usage: `npm run record:keyword-history` (dry run), `npm run record:keyword-history -- --apply`.
 */
import { closeDatabase } from '../src/server/db/connection.js';
import type { KeywordChangeItem } from '../src/shared/keywordChangeTypes.js';
import {
  describeKeywordChange,
  listKeywordChanges,
  recordKeywordHistoryEntry
} from '../src/server/db/repositories/trackChangesRepo.js';
import { getAllDomainTracks } from '../src/server/db/repositories/tracksRepo.js';

const CHANGED_AT = '2026-12-17T06:45:00.000Z';
const SUMMARY = '7 groups: changed 7 (recorded afterwards from the 17 Dec plan; tender counts not recorded)';

interface Planned {
  name: string;
  switchedOff?: boolean;
  wordsAdded?: string[];
  wordsRemoved?: string[];
  ignoreAdded?: string[];
}

const PLANNED: Planned[] = [
  {
    name: 'Solar & Clean Energy',
    switchedOff: true,
    wordsRemoved: ['solarization', 'solar system', 'pv system', 'photovoltaic', 'net metering']
  },
  {
    name: 'School, college & university works',
    wordsRemoved: [
      'renovation',
      'repair',
      'M&R',
      'maintenance',
      'upgrade',
      'boundary wall',
      'missing facilities',
      'AR/SR',
      'building',
      'refurbishment',
      'whitewash',
      'roof treatment'
    ],
    wordsAdded: ['campus development', 'new building', 'school building'],
    ignoreAdded: [
      'repair',
      'M&R',
      'maintenance',
      'AR/SR',
      'whitewash',
      'roof treatment',
      'boundary wall',
      'water tank',
      'washroom',
      'toilet',
      'plumbing',
      'electrification',
      'supervision',
      'construction supervision',
      'design supervision',
      'painting',
      'tiling',
      'plaster'
    ]
  },
  {
    name: 'Education consultancy & services',
    wordsAdded: [
      'education reform',
      'foundational learning',
      'out of school children',
      'oosc',
      'literacy program',
      'numeracy',
      'school improvement',
      'education management',
      'early childhood education',
      'ece'
    ]
  },
  {
    name: 'Curriculum, teaching & assessment',
    wordsAdded: [
      'early childhood care and education',
      'ece',
      'ecce',
      'instructional design',
      'curriculum development',
      'online course',
      'course development',
      'short course',
      'training program',
      'capacity building',
      'courses'
    ]
  },
  {
    name: 'Technical education & skills training',
    wordsAdded: [
      'skills development',
      'vocational training',
      'workforce development',
      'cbt',
      'navttc',
      'tevta',
      'technical training'
    ]
  },
  {
    name: 'LMS, learning platforms & EdTech',
    wordsAdded: [
      'educational platform',
      'e-learning',
      'elearning',
      'moodle',
      'sis',
      'online course',
      'ai tutor',
      'ai learning'
    ]
  },
  {
    name: 'Technology services',
    wordsAdded: [
      'ai platform',
      'machine learning',
      'generative ai',
      'ai training',
      'ai literacy',
      'chatbot',
      'intelligent tutoring',
      'educational platform',
      'lms'
    ]
  }
];

/** `before` holds the words taken out and `after` the words put in, so the entry reads as the diff. */
function buildItems(): KeywordChangeItem[] {
  const groups = getAllDomainTracks();
  return PLANNED.map(p => {
    const group = groups.find(g => g.name === p.name);
    if (!group) throw new Error(`Keyword group "${p.name}" was not found; nothing was written.`);
    const wasActive = p.switchedOff ? 1 : group.is_active ? 1 : 0;
    const isActive = p.switchedOff ? 0 : group.is_active ? 1 : 0;
    return {
      action: 'update' as const,
      trackId: group.id,
      trackName: group.name,
      recorded: true,
      before: {
        id: group.id,
        name: group.name,
        positive_keywords: p.wordsRemoved ?? [],
        negative_keywords: [],
        is_active: wasActive
      },
      after: {
        id: group.id,
        name: group.name,
        positive_keywords: p.wordsAdded ?? [],
        negative_keywords: p.ignoreAdded ?? [],
        is_active: isActive
      }
    };
  });
}

const apply = process.argv.slice(2).includes('--apply');
try {
  const existing = listKeywordChanges(200).find(e => e.summary === SUMMARY);
  if (existing) {
    console.log(`Already recorded (${existing.id}, ${existing.changed_at}); nothing to do.`);
  } else {
    const items = buildItems();
    console.log(`${apply ? 'WRITING' : 'DRY RUN (nothing written)'}: ${SUMMARY}`);
    for (const item of items) console.log(`- ${describeKeywordChange(item)}`);
    if (apply) {
      const id = recordKeywordHistoryEntry({ changedAt: CHANGED_AT, summary: SUMMARY, items });
      console.log(`Recorded history entry ${id} at ${CHANGED_AT}.`);
    }
  }
} finally {
  closeDatabase();
}
