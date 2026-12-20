import { Router } from 'express';
import { getValidatedBody, v, validateBody, type InferSchema } from './routeUtils.js';
import { getSupportDesk, setSupportContact } from '../services/supportDesk.js';
import { SUPPORT_CONTACT_MAX } from '../../shared/supportDesk.js';

const supportContactSchema = v.object({
  contact: v.string({ trim: true, maxLength: SUPPORT_CONTACT_MAX })
});

/** "Contact the Support Desk" (DR-6): document problems the app cannot fix, and the saved contact text. */
export function registerSupportRoutes(router: Router): void {
  router.get('/system/support-desk', (_req, res) => {
    res.json(getSupportDesk());
  });

  router.put('/system/support-desk', validateBody(supportContactSchema), (req, res) => {
    const { contact } = getValidatedBody<InferSchema<typeof supportContactSchema>>(res, req);
    res.json({ success: true, contact: setSupportContact(contact) });
  });
}
