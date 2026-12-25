import { Router, Request, Response } from 'express';
import { confirmTenderDate, getDateReadings, listDatesToCheck } from '../db/repositories/dateReadingsRepo.js';
import { getTenderById } from '../db/repositories/tendersRepo.js';
import { findDateProblem } from '../domain/dateReadings.js';
import { sendError } from './httpErrors.js';

/** UP-6: the "dates to check" list and where each closing date came from. */
export function createDateCheckRouter(): Router {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    res.json({ items: listDatesToCheck() });
  });

  router.get('/:id', (req: Request, res: Response) => {
    const tender = getTenderById(req.params.id);
    if (!tender) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const readings = getDateReadings(tender.id);
    const problem = findDateProblem(tender.closing_date ?? null, readings, tender.deadline_source);
    res.json({ readings, problem });
  });

  router.post('/:id/confirm', (req: Request, res: Response) => {
    if (!getTenderById(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    confirmTenderDate(req.params.id);
    res.json({ success: true });
  });

  return router;
}
