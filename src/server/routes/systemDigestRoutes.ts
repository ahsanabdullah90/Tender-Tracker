import { Request, Response, Router } from 'express';
import { getValidatedQuery, validateQuery, type InferSchema } from './routeUtils.js';
import { getAlertsDigestAllProfiles } from '../services/profileDigest.js';
import { digestQuerySchema } from './systemSchemas.js';

/** Closing alerts summary route for the desktop tray toast notifications. */
export function registerDigestRoutes(router: Router): void {
  const handleGetDigest = (_req: Request, res: Response) => {
    const query = getValidatedQuery<InferSchema<typeof digestQuerySchema>>(res);
    const summary = getAlertsDigestAllProfiles(query.hours ?? 48);
    res.json(summary);
  };

  router.get('/system/digest', validateQuery(digestQuerySchema), handleGetDigest);
}
