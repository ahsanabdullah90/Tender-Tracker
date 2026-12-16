/** Automated RFP eligibility and JV gate (`POST /api/tenders/:id/eligibility`), registered on the tenders router. */
import { Router } from 'express';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import { getTenderById } from '../db/index.js';
import { checkTenderEligibility, EligibilityError } from '../services/eligibilityService.js';

const eligibilitySchema = v.object({
  refresh: v.optional(v.boolean())
});

export function registerEligibilityRoutes(router: Router): void {
  router.post(
    '/:id/eligibility',
    validateBody(eligibilitySchema),
    asyncHandler(async (req, res) => {
      const body = getValidatedBody<InferSchema<typeof eligibilitySchema>>(res, req);
      try {
        const report = await checkTenderEligibility(req.params.id, { refreshRules: body.refresh === true });
        res.json({ success: true, eligibility_report: report, tender: getTenderById(req.params.id) });
      } catch (err) {
        if (err instanceof EligibilityError) {
          return err.code === 'NOT_FOUND'
            ? sendError(res, 404, err.message, 'NOT_FOUND')
            : sendError(res, 422, err.message, 'UNPROCESSABLE_ENTITY');
        }
        throw err;
      }
    })
  );
}
