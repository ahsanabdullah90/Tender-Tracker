import { Request, Response, Router } from 'express';
import { getValidatedBody, v, validateBody, type InferSchema } from './routeUtils.js';
import { getActiveProfileRules, setRulesForProfile } from '../db/index.js';
import { currentProfileId } from '../db/profileContext.js';

/**
 * The active profile's own exclusion rules (P-4a), mounted at `/api/profile-rules`: M&R works on or off and the
 * value floor in PKR (0 turns the value rule off). Each profile has its own; nothing is inherited.
 */

const rulesSchema = v.object({
  excludeRepairMaintenance: v.optional(v.boolean()),
  minTenderValuePkr: v.optional(v.number({ integer: true, min: 0, max: 1_000_000_000_000 }))
});

export function createProfileRulesRouter(): Router {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    res.json({ profileId: currentProfileId(), rules: getActiveProfileRules() });
  });

  router.put('/', validateBody(rulesSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof rulesSchema>>(res, req);
    const rules = setRulesForProfile(currentProfileId(), body);
    res.json({
      success: true,
      profileId: currentProfileId(),
      rules,
      message: 'Rules saved. They apply to new listings and to the next clean-up.'
    });
  });

  return router;
}
