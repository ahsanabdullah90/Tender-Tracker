import { Request, Response, Router } from 'express';
import {
  addTenderRequirement,
  deleteTenderRequirement,
  getTenderById,
  getTenderRequirement,
  setRequirementScoring,
  updateTenderRequirement
} from '../db/index.js';
import { parseBandLines } from '../../shared/bandLines.js';
import { RequirementError, extractTenderRequirements } from '../services/compliance/requirementExtractor.js';
import { buildComplianceMatrix } from '../services/compliance/complianceMatrixService.js';
import { buildQualifyPage } from '../services/qualify/qualifyService.js';
import { ComplianceExportError, exportComplianceMatrix } from '../services/compliance/complianceMatrixExport.js';
import {
  COVERAGE_STATUSES,
  REQUIREMENT_CATEGORIES,
  REQUIREMENT_KINDS,
  SCORING_KINDS
} from '../../shared/requirementTypes.js';
import { FACT_UNITS } from '../../shared/factTypes.js';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';

const extractSchema = v.object({ force: v.optional(v.boolean()) });

const addSchema = v.object({
  text: v.nonEmptyString('text is required'),
  kind: v.optional(v.oneOf(REQUIREMENT_KINDS)),
  category: v.optional(v.oneOf(REQUIREMENT_CATEGORIES)),
  mandatory: v.optional(v.boolean()),
  points: v.nullish(v.number({ min: 0, max: 1000 }))
});

const updateSchema = v.object({
  status_override: v.nullish(v.oneOf(COVERAGE_STATUSES)),
  note: v.optional(v.string()),
  /** How the criterion is scored; null clears it. */
  scoring: v.nullish(v.oneOf(SCORING_KINDS)),
  /** Marking bands or a per-item rule typed by hand, one per line, such as "5-10 = 3" or "2 per contract, up to 10". */
  band_lines: v.optional(v.string()),
  /** What the bands count. */
  score_unit: v.nullish(v.oneOf(FACT_UNITS))
});

/** Compliance matrix (S1): the RFP's requirements, how well the proposal and the Vault answer them, Excel export. */
export function createTenderRequirementsRouter(): Router {
  const router = Router();

  router.get('/tender/:tenderId', (req: Request, res: Response) => {
    if (!getTenderById(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(buildComplianceMatrix(req.params.tenderId));
  });

  /** The qualify page (EX-1b): conditions, marks, totals and a recommendation. */
  router.get('/tender/:tenderId/qualify', (req: Request, res: Response) => {
    const report = buildQualifyPage(req.params.tenderId);
    if (!report) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(report);
  });

  router.post(
    '/tender/:tenderId/extract',
    validateBody(extractSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = getValidatedBody<InferSchema<typeof extractSchema>>(res, req);
      try {
        await extractTenderRequirements(req.params.tenderId, { force: body.force === true });
      } catch (err) {
        if (err instanceof RequirementError) {
          return err.code === 'NOT_FOUND'
            ? sendError(res, 404, err.message, 'NOT_FOUND')
            : sendError(res, 422, err.message, 'UNPROCESSABLE_ENTITY');
        }
        throw err;
      }
      res.json(buildComplianceMatrix(req.params.tenderId));
    })
  );

  router.post('/tender/:tenderId/requirements', validateBody(addSchema), (req: Request, res: Response) => {
    if (!getTenderById(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const body = getValidatedBody<InferSchema<typeof addSchema>>(res, req);
    const created = addTenderRequirement(req.params.tenderId, body);
    if (!created) return sendError(res, 400, 'Write the requirement first.', 'BAD_REQUEST');
    res.status(201).json(buildComplianceMatrix(req.params.tenderId));
  });

  router.patch('/requirements/:id', validateBody(updateSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof updateSchema>>(res, req);
    const parsed = body.band_lines === undefined ? null : parseBandLines(body.band_lines);
    if (parsed?.errors.length) {
      return sendError(res, 400, `These band lines could not be read: ${parsed.errors.join('; ')}`, 'VALIDATION_ERROR');
    }
    let updated = updateTenderRequirement(req.params.id, {
      status_override: body.status_override,
      note: body.note
    });
    if (updated && (body.scoring !== undefined || body.score_unit !== undefined || parsed)) {
      updated = setRequirementScoring(req.params.id, {
        scoring: body.scoring,
        // A unit written in the lines wins over the menu.
        score_unit: parsed?.unit ?? body.score_unit,
        ...(parsed && {
          bands: parsed.bands,
          per_item_marks: parsed.perItem,
          per_item_cap: parsed.cap,
          bands_unread: []
        })
      });
    }
    if (!updated) return sendError(res, 404, 'Requirement not found', 'NOT_FOUND');
    res.json(buildComplianceMatrix(updated.tender_id));
  });

  router.delete('/requirements/:id', (req: Request, res: Response) => {
    const current = getTenderRequirement(req.params.id);
    if (!current) return sendError(res, 404, 'Requirement not found', 'NOT_FOUND');
    deleteTenderRequirement(current.id);
    res.json(buildComplianceMatrix(current.tender_id));
  });

  router.post(
    '/tender/:tenderId/export',
    asyncHandler(async (req: Request, res: Response) => {
      try {
        const result = await exportComplianceMatrix(req.params.tenderId);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${result.filename.replace(/"/g, '')}"`);
        res.setHeader('X-Saved-To', result.savedTo ? encodeURIComponent(result.savedTo) : '');
        res.send(result.buffer);
      } catch (err) {
        if (err instanceof ComplianceExportError) {
          return err.status === 404
            ? sendError(res, 404, err.message, 'NOT_FOUND')
            : sendError(res, 400, err.message, 'BAD_REQUEST');
        }
        throw err;
      }
    })
  );

  return router;
}
