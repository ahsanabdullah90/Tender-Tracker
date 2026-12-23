import { Request, Response, Router } from 'express';
import { currentProfileId } from '../db/profileContext.js';
import {
  ProfileAdminError,
  countKeywordGroups,
  createProfile,
  getProfileRules,
  listAlsoInOtherProfiles,
  listProfileSummaries,
  renameProfile,
  setProfileRules
} from '../db/repositories/profileAdminRepo.js';
import { getDefaultProfileId } from '../db/repositories/profilesRepo.js';
import {
  BackfillError,
  applyProfileBackfill,
  previewProfileBackfill,
  skipProfileBackfill
} from '../services/profileBackfill.js';
import { DEFAULT_PROFILE_ID } from '../../shared/profiles.js';
import type { NewProfileDefaults, ProfileList } from '../../shared/profileAdmin.js';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';

const rulesSchema = v.object({
  excludeRepairMaintenance: v.boolean(),
  minTenderValuePkr: v.number()
});
const createSchema = v.object({
  name: v.string(),
  fit_description: v.optional(v.string()),
  opportunities_folder: v.optional(v.string()),
  rules: v.optional(rulesSchema),
  copy_keywords_from: v.optional(v.string())
});
const renameSchema = v.object({ name: v.string() });
const backfillSchema = v.object({ action: v.string() });

function fail(res: Response, err: unknown) {
  if (err instanceof ProfileAdminError) {
    const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'DUPLICATE' ? 409 : 400;
    return status === 400 ? sendError(res, 400, err.message, 'VALIDATION_ERROR') : sendError(res, status, err.message);
  }
  if (err instanceof BackfillError) {
    return err.code === 'NOT_FOUND' ? sendError(res, 404, err.message, 'NOT_FOUND') : sendError(res, 409, err.message);
  }
  throw err;
}

/**
 * Profiles (P-3): the list the sidebar switcher reads, adding and renaming a profile, the "Also in" tags, and the
 * question about taking old tenders up for a new profile. The list needs no profile named (it is how the browser learns
 * which one to name); the rest follow the usual profile rules.
 */
export function createProfilesRouter(): Router {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    const body: ProfileList = { profiles: listProfileSummaries(), default_id: getDefaultProfileId() };
    res.json(body);
  });

  /** What the dialog starts from: Profile 1's rules and the profiles whose keyword groups can be copied. */
  router.get('/new-defaults', (_req: Request, res: Response) => {
    const body: NewProfileDefaults = {
      rules: getProfileRules(DEFAULT_PROFILE_ID),
      keyword_sources: listProfileSummaries().map(p => ({
        id: p.id,
        name: p.name,
        group_count: countKeywordGroups(p.id)
      }))
    };
    res.json(body);
  });

  /** Tenders the active profile holds that another profile also works on, for the "Also in <profile>" tag. */
  router.get('/also-in', (_req: Request, res: Response) => {
    res.json(listAlsoInOtherProfiles(currentProfileId()));
  });

  router.post('/', validateBody(createSchema), (req: Request, res: Response) => {
    try {
      const body = getValidatedBody<InferSchema<typeof createSchema>>(res, req);
      const id = createProfile({ ...body, copy_keywords_from: body.copy_keywords_from || null });
      res.status(201).json({ id, profiles: listProfileSummaries() });
    } catch (err) {
      fail(res, err);
    }
  });

  router.patch('/:id', validateBody(renameSchema), (req: Request, res: Response) => {
    try {
      renameProfile(req.params.id, getValidatedBody<InferSchema<typeof renameSchema>>(res, req).name);
      res.json({ profiles: listProfileSummaries() });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/:id/rules', (req: Request, res: Response) => {
    res.json(getProfileRules(req.params.id));
  });

  router.put('/:id/rules', validateBody(rulesSchema), (req: Request, res: Response) => {
    if (!listProfileSummaries().some(p => p.id === req.params.id))
      return sendError(res, 404, 'Profile not found.', 'NOT_FOUND');
    setProfileRules(req.params.id, getValidatedBody<InferSchema<typeof rulesSchema>>(res, req));
    res.json(getProfileRules(req.params.id));
  });

  /** Count and rough fit-check cost of taking up the old tenders the profile's keyword groups match; changes nothing. */
  router.get(
    '/:id/backfill-preview',
    asyncHandler(async (req: Request, res: Response) => {
      try {
        res.json(await previewProfileBackfill(req.params.id));
      } catch (err) {
        fail(res, err);
      }
    })
  );

  /** `{ action: 'apply' }` takes the old tenders up (only after the operator saw the preview); `{ action: 'skip' }` says not now. */
  router.post(
    '/:id/backfill',
    validateBody(backfillSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const { action } = getValidatedBody<InferSchema<typeof backfillSchema>>(res, req);
      try {
        if (action === 'apply') return void res.json(await applyProfileBackfill(req.params.id));
        if (action === 'skip') {
          skipProfileBackfill(req.params.id);
          return void res.json({ profiles: listProfileSummaries() });
        }
        sendError(res, 400, 'action must be "apply" or "skip".', 'VALIDATION_ERROR');
      } catch (err) {
        fail(res, err);
      }
    })
  );

  return router;
}
