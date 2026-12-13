/** `/api/fit`: the read-only scorecard behind the Today "Finding good fits" card. */
import { Router } from 'express';
import { getFitScorecard } from '../db/index.js';

export function createFitScorecardRouter(): Router {
  const router = Router();
  router.get('/scorecard', (_req, res) => {
    res.json(getFitScorecard());
  });
  return router;
}
