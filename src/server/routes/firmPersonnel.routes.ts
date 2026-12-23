import { Request, Response, Router } from 'express';
import {
  deleteFirmPerson,
  getCompanyById,
  getFirmPersonById,
  getTenderById,
  getTenderKeyPositions,
  listFirmPersonnel,
  saveFirmPerson,
  saveTenderKeyPositions,
  setFirmPersonConfirmed
} from '../db/index.js';
import { cleanKeyPositions } from '../db/repositories/tenderKeyPositionsRepo.js';
import { extractTenderKeyPositions } from '../services/personnel/keyPositionExtractor.js';
import { matchTenderPersonnel, suggestPersonnelFromCards } from '../services/personnel/personnelService.js';
import {
  DEGREE_LEVELS,
  PERSON_AVAILABILITIES,
  type PersonDegree,
  type PersonRoleInput
} from '../../shared/personnelTypes.js';
import { degreeLevelFromText } from '../domain/personnelMatcher.js';
import {
  asyncHandler,
  getValidatedBody,
  getValidatedQuery,
  sendError,
  v,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';

const listQuerySchema = v.object({
  companyId: v.optional(v.string({ trim: true })),
  confirmedOnly: v.optional(v.queryBoolean())
});

const suggestionsQuerySchema = v.object({
  companyId: v.nonEmptyString('companyId is required')
});

const savePersonSchema = v.object({
  id: v.optional(v.string({ trim: true })),
  company_id: v.nonEmptyString('company_id is required'),
  full_name: v.nonEmptyString('Full name is required'),
  degrees: v.optional(v.array(v.anyObject(), { maxLength: 12 })),
  total_years: v.nullish(v.number({ min: 0, max: 70 })),
  languages: v.optional(v.array(v.string(), { maxLength: 12 })),
  availability: v.optional(v.oneOf(PERSON_AVAILABILITIES)),
  cv_item_id: v.nullish(v.string({ trim: true })),
  source_card_id: v.nullish(v.string({ trim: true })),
  confirmed: v.optional(v.boolean()),
  notes: v.optional(v.string()),
  roles: v.optional(v.array(v.anyObject(), { maxLength: 40 }))
});

const confirmSchema = v.object({ confirmed: v.boolean() });

const keyPositionsSchema = v.object({
  positions: v.array(v.anyObject(), { maxLength: 40 })
});

const extractSchema = v.object({ force: v.optional(v.boolean()) });

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function createFirmPersonnelRouter(): Router {
  const router = Router();

  router.get('/', validateQuery(listQuerySchema), (_req: Request, res: Response) => {
    const q = getValidatedQuery<InferSchema<typeof listQuerySchema>>(res);
    res.json(
      listFirmPersonnel({
        ...(q.companyId ? { companyIds: [q.companyId] } : {}),
        ...(q.confirmedOnly ? { confirmedOnly: true } : {})
      })
    );
  });

  // Drafts from the company's CV cards. Nothing is saved until the operator confirms a record.
  router.get('/suggestions', validateQuery(suggestionsQuerySchema), (_req: Request, res: Response) => {
    const q = getValidatedQuery<InferSchema<typeof suggestionsQuerySchema>>(res);
    if (!getCompanyById(q.companyId)) return sendError(res, 404, 'Company not found', 'NOT_FOUND');
    res.json(suggestPersonnelFromCards(q.companyId));
  });

  router.post('/', validateBody(savePersonSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof savePersonSchema>>(res, req);
    if (!getCompanyById(body.company_id)) return sendError(res, 404, 'Company not found', 'NOT_FOUND');
    if (body.id && !getFirmPersonById(body.id)) return sendError(res, 404, 'Person not found', 'NOT_FOUND');
    const person = saveFirmPerson({
      ...(body.id ? { id: body.id } : {}),
      company_id: body.company_id,
      full_name: body.full_name,
      degrees: (body.degrees ?? []).map((d): PersonDegree => ({
        title: str(d.title),
        level: DEGREE_LEVELS.find(l => l === d.level) ?? degreeLevelFromText(str(d.title)),
        ...(str(d.institution) ? { institution: str(d.institution) } : {})
      })),
      total_years: body.total_years ?? null,
      languages: body.languages ?? [],
      availability: body.availability ?? 'available',
      cv_item_id: body.cv_item_id || null,
      source_card_id: body.source_card_id || null,
      confirmed: body.confirmed ?? false,
      notes: body.notes ?? '',
      roles: (body.roles ?? []).map((r): PersonRoleInput => ({
        title: str(r.title),
        organization: str(r.organization),
        project: str(r.project),
        start_date: str(r.start_date) || null,
        end_date: str(r.end_date) || null
      }))
    });
    res.status(body.id ? 200 : 201).json(person);
  });

  router.post('/:id/confirm', validateBody(confirmSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof confirmSchema>>(res, req);
    const person = setFirmPersonConfirmed(req.params.id, body.confirmed);
    if (!person) return sendError(res, 404, 'Person not found', 'NOT_FOUND');
    res.json(person);
  });

  router.delete('/:id', (req: Request, res: Response) => {
    if (!deleteFirmPerson(req.params.id)) return sendError(res, 404, 'Person not found', 'NOT_FOUND');
    res.json({ success: true });
  });

  // Key positions the RFP asks for, and the matching of confirmed people to them.
  router.get('/tender/:tenderId/key-positions', (req: Request, res: Response) => {
    if (!getTenderById(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(
      getTenderKeyPositions(req.params.tenderId) ?? { tender_id: req.params.tenderId, positions: [], source: 'manual' }
    );
  });

  router.put('/tender/:tenderId/key-positions', validateBody(keyPositionsSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof keyPositionsSchema>>(res, req);
    if (!getTenderById(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(saveTenderKeyPositions(req.params.tenderId, cleanKeyPositions(body.positions), 'manual'));
  });

  router.post(
    '/tender/:tenderId/key-positions/extract',
    validateBody(extractSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = getValidatedBody<InferSchema<typeof extractSchema>>(res, req);
      if (!getTenderById(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      const result = await extractTenderKeyPositions(req.params.tenderId, { force: body.force === true });
      if (!result) {
        return sendError(
          res,
          422,
          'The key positions could not be read: the RFP text is missing or the AI is off. Add them by hand.',
          'UNPROCESSABLE_ENTITY'
        );
      }
      res.json(result);
    })
  );

  router.get('/tender/:tenderId/match', (req: Request, res: Response) => {
    if (!getTenderById(req.params.tenderId)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(matchTenderPersonnel(req.params.tenderId));
  });

  return router;
}
