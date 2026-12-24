import { Request, Response, Router } from 'express';
import {
  countProvenProjects,
  createFirmFact,
  deleteFirmFact,
  FirmFactError,
  listFirmFacts,
  updateFirmFact
} from '../db/index.js';
import { FACT_COMPLETIONS, FACT_KEYS } from '../../shared/factTypes.js';
import { getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';

const factFields = {
  fact_key: v.oneOf(FACT_KEYS, { invalidMessage: () => 'Choose a fact from the list.' }),
  value_number: v.nullish(v.number()),
  value_text: v.nullish(v.string({ trim: true })),
  period_year: v.nullish(v.number({ integer: true })),
  period_start: v.nullish(v.string({ trim: true })),
  completion: v.optional(v.oneOf(FACT_COMPLETIONS)),
  proof_item_id: v.nullish(v.string({ trim: true })),
  proof_page: v.nullish(v.string({ trim: true }))
};

const createSchema = v.object({ company_id: v.nonEmptyString('company_id is required'), ...factFields });
const updateSchema = v.object(factFields);

function fail(res: Response, err: unknown): boolean {
  if (!(err instanceof FirmFactError)) return false;
  sendError(res, err.status, err.message, err.status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR');
  return true;
}

/** The fact register (EX-1a), under `/api/vault/facts`. Facts stay on this PC; none is sent to an AI. */
export function registerFirmFactRoutes(router: Router): void {
  router.get('/facts', (req: Request, res: Response) => {
    const companyId = typeof req.query.companyId === 'string' ? req.query.companyId : undefined;
    res.json(listFirmFacts(companyId));
  });

  /** Projects with a completion certificate per company: what similar contracts are counted from. */
  router.get('/facts/project-counts', (req: Request, res: Response) => {
    const companyId = typeof req.query.companyId === 'string' ? req.query.companyId : undefined;
    res.json(countProvenProjects(companyId));
  });

  router.post('/facts', validateBody(createSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof createSchema>>(res, req);
    try {
      res.status(201).json(createFirmFact(body));
    } catch (err) {
      if (!fail(res, err)) throw err;
    }
  });

  router.put('/facts/:id', validateBody(updateSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof updateSchema>>(res, req);
    try {
      res.json(updateFirmFact(req.params.id, body));
    } catch (err) {
      if (!fail(res, err)) throw err;
    }
  });

  router.delete('/facts/:id', (req: Request, res: Response) => {
    if (!deleteFirmFact(req.params.id)) return sendError(res, 404, 'Fact not found', 'NOT_FOUND');
    res.json({ success: true });
  });
}
