/** `/api/health`: the Health page's report and the tray's once-a-day claim on its red notice (UP-2). */
import { Router } from 'express';
import { buildHealthReport, claimHealthNotice } from '../services/healthReport.js';

export function createHealthRouter(): Router {
  const router = Router();
  router.get('/report', (_req, res) => {
    res.json(buildHealthReport());
  });
  router.post('/notice/claim', (_req, res) => {
    res.json({ claimed: claimHealthNotice() });
  });
  return router;
}
