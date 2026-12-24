import { Router } from 'express';
import { getValidatedBody, sendError, v, validateBody, type InferSchema, type Schema } from './routeUtils.js';
import {
  getPortalById,
  confirmSuggestedSources,
  getClientQuietDays,
  listClients,
  listFoundViaPrompts,
  removeClient,
  saveFoundVia,
  seedClients,
  setClientQuietDays,
  updateClient
} from '../db/index.js';
import type { ClientsResponse } from '../../shared/clientTypes.js';

/** Client list (EX-4a): which organisations issue the operator's tenders, where each is found, and the quiet ones. */

const sourceSchema = v.object({
  kind: v.oneOf(['portal', 'own_site'] as const),
  portal_id: v.optional(v.nonEmptyString()),
  url: v.optional(v.externalHttpUrl())
});

const updateClientSchema = v.object({
  newspaper_only: v.boolean(),
  sources: v.array(sourceSchema, { maxLength: 20 })
});

const quietDaysSchema = v.object({ days: v.number({ min: 7, max: 365, integer: true }) });

const optionalText: Schema<string | undefined> = v.optional(v.string({ trim: true }));

const foundViaSchema = v.object({
  tender_id: v.nonEmptyString(),
  answer: v.oneOf(['portal', 'own_site', 'newspaper', 'other'] as const),
  portal_id: v.optional(v.nonEmptyString()),
  url: v.optional(v.externalHttpUrl()),
  note: optionalText
});

export function buildClientsResponse(): ClientsResponse {
  seedClients();
  const clients = listClients();
  return {
    clients,
    quietDays: getClientQuietDays(),
    summary: {
      total: clients.length,
      covered: clients.filter(c => c.coverage === 'covered').length,
      quiet: clients.filter(c => c.quiet).length
    },
    prompts: listFoundViaPrompts(clients)
  };
}

export function createClientsRouter(): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json(buildClientsResponse());
  });

  router.put('/quiet-days', validateBody(quietDaysSchema), (_req, res) => {
    const body = getValidatedBody<InferSchema<typeof quietDaysSchema>>(res);
    setClientQuietDays(body.days);
    res.json({ success: true, ...buildClientsResponse() });
  });

  router.post('/confirm-suggested', (_req, res) => {
    const confirmed = confirmSuggestedSources();
    res.json({ success: true, confirmed, ...buildClientsResponse() });
  });

  router.delete('/:clientId', (req, res) => {
    const id = Number(req.params.clientId);
    if (!Number.isInteger(id)) return sendError(res, 400, 'Invalid client id.', 'VALIDATION_ERROR');
    if (!removeClient(id)) return sendError(res, 404, 'Client not found.', 'NOT_FOUND');
    res.json({ success: true, ...buildClientsResponse() });
  });

  // The operator's answer for a tender: where was it found? Also teaches the client list.
  router.post('/found-via', validateBody(foundViaSchema), (_req, res) => {
    const body = getValidatedBody<InferSchema<typeof foundViaSchema>>(res);
    if (body.answer === 'portal' && (!body.portal_id || !getPortalById(body.portal_id))) {
      return sendError(res, 400, 'Choose a portal from the list.', 'VALIDATION_ERROR');
    }
    if (body.answer === 'own_site' && !body.url) {
      return sendError(res, 400, 'Enter the client website address.', 'VALIDATION_ERROR');
    }
    const saved = saveFoundVia(body.tender_id, {
      answer: body.answer,
      portalId: body.portal_id,
      url: body.url,
      note: body.note
    });
    if (!saved) return sendError(res, 404, 'Tender not found.', 'NOT_FOUND');
    res.json({ success: true, ...buildClientsResponse() });
  });

  router.put('/:clientId', validateBody(updateClientSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof updateClientSchema>>(res);
    const id = Number(req.params.clientId);
    if (!Number.isInteger(id)) return sendError(res, 400, 'Invalid client id.', 'VALIDATION_ERROR');
    for (const s of body.sources) {
      if (s.kind === 'portal' && (!s.portal_id || !getPortalById(s.portal_id))) {
        return sendError(res, 400, 'Choose a portal from the list.', 'VALIDATION_ERROR');
      }
      if (s.kind === 'own_site' && !s.url) {
        return sendError(res, 400, 'Enter the client website address.', 'VALIDATION_ERROR');
      }
    }
    const saved = updateClient(id, {
      newspaperOnly: body.newspaper_only,
      sources: body.sources.map(s => ({ kind: s.kind, portal_id: s.portal_id, url: s.url }))
    });
    if (!saved) return sendError(res, 404, 'Client not found.', 'NOT_FOUND');
    res.json({ success: true, ...buildClientsResponse() });
  });

  return router;
}
