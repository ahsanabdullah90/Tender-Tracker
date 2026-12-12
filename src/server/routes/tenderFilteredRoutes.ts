/** Filtered out list endpoints of the tenders router: the listings the keyword rules kept out of the Inbox. */
import { Router } from 'express';
import { getValidatedBody, getValidatedQuery, v, validateBody, validateQuery, type InferSchema } from './routeUtils.js';
import {
  getCommonIgnoreWords,
  getMatchTracks,
  getFilteredTender,
  getTenderById,
  listFilteredTenders,
  restoreFilteredTender
} from '../db/index.js';
import { FILTERED_REASONS, type FilteredRecoverySuggestion } from '../../shared/filteredTypes.js';
import { suggestRecoveryForFilteredListing } from '../domain/filteredRecovery.js';
import { matchTracks } from '../domain/trackMatcher.js';

const listSchema = v.object({
  search: v.optional(v.string({ trim: true, maxLength: 200 })),
  portal: v.optional(v.string({ trim: true, maxLength: 80 })),
  reason: v.optional(v.oneOf(FILTERED_REASONS)),
  wantedOnly: v.optional(v.queryBoolean()),
  limit: v.optional(v.string({ trim: true, maxLength: 6 })),
  offset: v.optional(v.string({ trim: true, maxLength: 9 }))
});

const restoreSchema = v.object({
  ids: v.array(v.string({ trim: true, maxLength: 120 }), { maxLength: 200 })
});

const toInt = (raw: string | undefined, fallback: number): number => {
  const n = parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** Registers the Filtered out routes. Call before the router's `/:id` routes so `/filtered` is not read as an id. */
export function registerFilteredTenderRoutes(router: Router): void {
  router.get('/filtered', validateQuery(listSchema), (_req, res) => {
    const query = getValidatedQuery<InferSchema<typeof listSchema>>(res);
    res.json(
      listFilteredTenders({
        search: query.search,
        portalId: query.portal || undefined,
        reason: query.reason,
        wantedOnly: query.wantedOnly,
        limit: toInt(query.limit, 50),
        offset: toInt(query.offset, 0)
      })
    );
  });

  // "Bring back": the listing returns to the Inbox and is never filtered out again (MATCH-6).
  router.post('/filtered/restore', validateBody(restoreSchema), (req, res) => {
    const { ids } = getValidatedBody<InferSchema<typeof restoreSchema>>(res, req);
    const activeTracks = getMatchTracks();
    const commonIgnoreWords = getCommonIgnoreWords();
    const restored = [];
    const suggestions: FilteredRecoverySuggestion[] = [];
    for (const id of Array.from(new Set(ids.filter(Boolean)))) {
      const row = getFilteredTender(id);
      if (!row) continue;
      const match = matchTracks(
        {
          title: row.title,
          organization: row.organization || '',
          description: row.description || '',
          referenceNo: row.reference_no || ''
        },
        activeTracks.map(t => ({ ...t, preparedSemantic: null })),
        { preparedTenderVector: null }
      );
      const tenderId = restoreFilteredTender(id, {
        byOperator: true,
        tracks: match.matchedTracks,
        keywords: match.matchedKeywords,
        matchScore: match.matchScore
      });
      const tender = tenderId ? getTenderById(tenderId) : null;
      if (tender) {
        restored.push(tender);
        suggestions.push({
          ...suggestRecoveryForFilteredListing(row, activeTracks, commonIgnoreWords),
          tenderId: tender.id
        });
      }
    }
    res.json({ success: true, restored, suggestions });
  });
}
