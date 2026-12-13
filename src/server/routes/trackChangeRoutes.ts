/** Keyword change endpoints of the tracks router: preview, apply several changes, history and undo. */
import { Router, type NextFunction, type Response } from 'express';
import {
  getValidatedBody,
  getValidatedQuery,
  sendError,
  v,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';
import {
  KeywordChangeError,
  applyKeywordChanges,
  getCommonIgnoreWords,
  getKeywordHealth,
  listKeywordChanges,
  previewKeywordChanges,
  undoKeywordChange
} from '../db/index.js';
import type { KeywordChangeRequest, KeywordChangeResult, KeywordGroupInput } from '../../shared/keywordChangeTypes.js';

const word = v.string({ trim: true, maxLength: 120 });
const wordList = v.optional(v.array(word, { maxLength: 500 }));
const flag = v.optional(v.number({ integer: true, min: 0, max: 1 }));

/** The fields of one keyword group, shared by `POST /api/tracks` and the change endpoints. */
export const keywordGroupFields = {
  id: v.optional(v.string({ trim: true, maxLength: 80 })),
  name: v.nonEmptyString('Track name is required'),
  positive_keywords: wordList,
  negative_keywords: wordList,
  buyer_keywords: wordList,
  required_keywords: wordList,
  always_keep_keywords: wordList,
  use_common_ignore: flag,
  is_active: flag
};
const groupSchema = v.object(keywordGroupFields);

/** A validated group body as a change request; rule lists and switches left out keep their stored values. */
export function toGroupInput(body: InferSchema<typeof groupSchema>): KeywordGroupInput {
  return {
    id: body.id || undefined,
    name: body.name.trim(),
    positive_keywords: body.positive_keywords || [],
    negative_keywords: body.negative_keywords || [],
    buyer_keywords: body.buyer_keywords,
    required_keywords: body.required_keywords,
    always_keep_keywords: body.always_keep_keywords,
    use_common_ignore: body.use_common_ignore,
    is_active: body.is_active
  };
}

const changeSchema = v.object({
  type: v.oneOf(['save', 'delete', 'common_ignore'] as const),
  id: v.optional(v.string({ trim: true, maxLength: 80 })),
  track: v.optional(groupSchema),
  words: v.optional(v.array(word, { maxLength: 1000 }))
});
const changesSchema = v.object({ changes: v.array(changeSchema, { maxLength: 50 }) });
const historyQuerySchema = v.object({ limit: v.optional(v.string({ trim: true, maxLength: 4 })) });

type RawChange = InferSchema<typeof changeSchema>;

/** Turns validated bodies into change requests; null when a change lacks its group or id. */
function toRequests(raw: RawChange[]): KeywordChangeRequest[] | null {
  const out: KeywordChangeRequest[] = [];
  for (const change of raw) {
    if (change.type === 'delete') {
      if (!change.id) return null;
      out.push({ type: 'delete', id: change.id });
    } else if (change.type === 'common_ignore') {
      if (!change.words) return null;
      out.push({ type: 'common_ignore', words: change.words });
    } else {
      if (!change.track) return null;
      out.push({ type: 'save', track: toGroupInput(change.track) });
    }
  }
  return out;
}

/** Runs a keyword change and answers a name clash or a refused undo with its own status. */
export async function respondWithKeywordChange(
  res: Response,
  run: () => Promise<KeywordChangeResult>,
  onApplied: () => void,
  next: NextFunction
): Promise<void> {
  try {
    const result = await run();
    onApplied();
    res.json(result);
  } catch (err) {
    if (!(err instanceof KeywordChangeError)) return next(err);
    sendError(res, err.statusCode, err.message, err.statusCode === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR');
  }
}

/** Registers the keyword change routes. `onApplied` runs after every saved change (embedding refresh). */
export function registerTrackChangeRoutes(router: Router, onApplied: () => void): void {
  // What the changes would do to the Inbox, without saving anything.
  // Async and chunked, so a preview over a large database never stalls the server (DA-2).
  router.post('/preview', validateBody(changesSchema), async (req, res, next) => {
    const requests = toRequests(getValidatedBody<InferSchema<typeof changesSchema>>(res, req).changes);
    if (!requests) return sendError(res, 400, 'Each change needs its domain, id or words.', 'VALIDATION_ERROR');
    try {
      res.json(await previewKeywordChanges(requests));
    } catch (err) {
      if (!(err instanceof KeywordChangeError)) return next(err);
      sendError(res, err.statusCode, err.message, 'VALIDATION_ERROR');
    }
  });

  // Several group changes saved together, re-scored once and recorded as one history entry.
  router.post('/apply', validateBody(changesSchema), (req, res, next) => {
    const requests = toRequests(getValidatedBody<InferSchema<typeof changesSchema>>(res, req).changes);
    if (!requests) return sendError(res, 400, 'Each change needs its domain, id or words.', 'VALIDATION_ERROR');
    void respondWithKeywordChange(
      res,
      () => applyKeywordChanges(requests, { source: requests.length > 1 ? 'import' : 'operator' }),
      onApplied,
      next
    );
  });

  // The shared common ignore list; change it through /preview and /apply with type "common_ignore".
  router.get('/common-ignore', (_req, res) => {
    res.json({ words: getCommonIgnoreWords() });
  });

  // Warnings for the Keywords page: quiet groups, words that flood the Inbox, filtered tenders to check.
  router.get('/health', (_req, res) => {
    res.json(getKeywordHealth());
  });

  router.get('/history', validateQuery(historyQuerySchema), (_req, res) => {
    const limit = parseInt(getValidatedQuery<InferSchema<typeof historyQuerySchema>>(res).limit ?? '', 10);
    res.json({ items: listKeywordChanges(Number.isFinite(limit) && limit > 0 ? limit : 30) });
  });

  router.post('/history/:id/undo', (req, res, next) => {
    void respondWithKeywordChange(res, () => undoKeywordChange(req.params.id), onApplied, next);
  });
}
