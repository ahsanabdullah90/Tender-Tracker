/** Tender document chat endpoints (`/api/tenders/:id/chat`), registered on the tenders router. */
import { Router } from 'express';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import { clearTenderChatMessages, getTenderById, listTenderChatMessages } from '../db/index.js';
import { TENDER_CHAT_QUESTION_MAX_CHARS, type TenderChatThread } from '../../shared/tenderChat.js';
import { askTenderChat, TenderChatError, tenderChatErrorStatus } from '../services/tenderChat.js';

const questionSchema = v.object({
  question: v.string({ trim: true, minLength: 1, maxLength: TENDER_CHAT_QUESTION_MAX_CHARS })
});

export function registerTenderChatRoutes(router: Router): void {
  router.get('/:id/chat', (req, res) => {
    const tender = getTenderById(req.params.id);
    if (!tender) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const thread: TenderChatThread = {
      messages: listTenderChatMessages(tender.id),
      hasDocuments: (tender.cached_dossiers || []).length > 0
    };
    res.json(thread);
  });

  router.post(
    '/:id/chat',
    validateBody(questionSchema),
    asyncHandler(async (req, res) => {
      const body = getValidatedBody<InferSchema<typeof questionSchema>>(res, req);
      try {
        const message = await askTenderChat(req.params.id, body.question);
        res.json({ message });
      } catch (err) {
        if (err instanceof TenderChatError) {
          return sendError(res, tenderChatErrorStatus(err.code), err.message);
        }
        throw err;
      }
    })
  );

  router.delete('/:id/chat', (req, res) => {
    const tender = getTenderById(req.params.id);
    if (!tender) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json({ success: true, deleted: clearTenderChatMessages(tender.id) });
  });
}
