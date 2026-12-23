import { Request, Response, Router } from 'express';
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
  createFirmProject,
  deleteFirmProject,
  FirmProjectError,
  getCompanyById,
  getKnowledgeItemById,
  listFirmProjects,
  updateFirmProject
} from '../db/index.js';
import { rankProjectsForTender, suggestProjectsFromCards } from '../services/projectSuggest.js';
import { asErrorLike } from '../../shared/errors.js';
import type { FirmProjectInput } from '../../shared/firmProjects.js';

/** The Firm Vault projects register (V1), mounted at `/api/vault/projects`. */

const ROLES = ['lead', 'jv_partner', 'subconsultant'] as const;

const projectFields = {
  title: v.nonEmptyString('Give the project a title.'),
  client: v.nullish(v.string({ trim: true })),
  funder: v.nullish(v.string({ trim: true })),
  sector: v.nullish(v.string({ trim: true })),
  province: v.nullish(v.string({ trim: true })),
  value_pkr: v.nullish(v.number({ min: 0 })),
  start_date: v.nullish(v.string({ trim: true })),
  end_date: v.nullish(v.string({ trim: true })),
  role: v.optional(v.oneOf(ROLES)),
  jv_share_pct: v.nullish(v.number({ min: 0, max: 100 })),
  reference_no: v.nullish(v.string({ trim: true })),
  description: v.nullish(v.string({ trim: true })),
  certificate_item_id: v.nullish(v.string({ trim: true }))
};

const createProjectSchema = v.object({
  company_id: v.nonEmptyString('company_id is required'),
  source_card_id: v.nullish(v.string({ trim: true })),
  ...projectFields
});

const updateProjectSchema = v.object(projectFields);

const listQuerySchema = v.object({ companyId: v.optional(v.string({ trim: true })) });

function failure(res: Response, err: unknown) {
  if (err instanceof FirmProjectError) {
    return sendError(res, err.status, err.message);
  }
  return sendError(res, 500, asErrorLike(err).message ?? 'Projects register failed', 'INTERNAL_ERROR');
}

export function createFirmProjectsRouter(): Router {
  const router = Router();

  router.get('/', validateQuery(listQuerySchema), (_req: Request, res: Response) => {
    const { companyId } = getValidatedQuery<InferSchema<typeof listQuerySchema>>(res);
    res.json({ projects: listFirmProjects(companyId || undefined) });
  });

  // Draft records from project cards; nothing is saved until the operator confirms one with POST /.
  router.get('/suggestions', validateQuery(listQuerySchema), (_req: Request, res: Response) => {
    const { companyId } = getValidatedQuery<InferSchema<typeof listQuerySchema>>(res);
    res.json({ suggestions: suggestProjectsFromCards(companyId || undefined) });
  });

  // The best confirmed projects for one tender's similar-assignment criterion, with reasons.
  router.get('/rank/:tenderId', (req: Request, res: Response) => {
    const result = rankProjectsForTender(req.params.tenderId, new Date().toISOString().slice(0, 10));
    if (!result) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(result);
  });

  router.post('/', validateBody(createProjectSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof createProjectSchema>>(res, req);
    if (!getCompanyById(body.company_id)) return sendError(res, 404, 'Company not found', 'NOT_FOUND');
    if (body.certificate_item_id && !getKnowledgeItemById(body.certificate_item_id))
      return sendError(res, 400, 'Certificate document not found', 'VALIDATION_ERROR');
    try {
      res.status(201).json({ success: true, project: createFirmProject(body as FirmProjectInput) });
    } catch (err) {
      failure(res, err);
    }
  });

  router.put('/:id', validateBody(updateProjectSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof updateProjectSchema>>(res, req);
    if (body.certificate_item_id && !getKnowledgeItemById(body.certificate_item_id))
      return sendError(res, 400, 'Certificate document not found', 'VALIDATION_ERROR');
    try {
      const project = updateFirmProject(req.params.id, body);
      if (!project) return sendError(res, 404, 'Project not found', 'NOT_FOUND');
      res.json({ success: true, project });
    } catch (err) {
      failure(res, err);
    }
  });

  router.delete('/:id', (req: Request, res: Response) => {
    if (!deleteFirmProject(req.params.id)) return sendError(res, 404, 'Project not found', 'NOT_FOUND');
    res.json({ success: true });
  });

  return router;
}
