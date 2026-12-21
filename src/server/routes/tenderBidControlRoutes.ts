import { Router } from 'express';
import { CHECKLIST_ITEM_CATEGORIES, CHECKLIST_ITEM_STATUSES, MILESTONE_KINDS } from '../../shared/bidControlTypes.js';
import {
  createChecklistItem,
  createMilestone,
  deleteChecklistItem,
  deleteMilestone,
  getChecklistItemById,
  getChecklistSummary,
  getMilestoneById,
  listChecklistItems,
  listMilestones,
  listUpcomingMilestones,
  tenderExists,
  updateChecklistItem,
  updateMilestone
} from '../db/index.js';
import {
  getTenderExpiryWarnings,
  seedTenderChecklist,
  syncOneDriveDeliverablesToChecklist
} from '../services/bidChecklistService.js';
import { seedTenderMilestones } from '../services/bidMilestonesService.js';
import {
  getValidatedBody,
  getValidatedQuery,
  sendError,
  v,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';

const upcomingQuerySchema = v.object({
  days: v.optional(v.number({ coerce: true, integer: true, min: 1, max: 365 }))
});

const createChecklistSchema = v.object({
  title: v.nonEmptyString('Checklist item title is required'),
  category: v.optional(v.oneOf(CHECKLIST_ITEM_CATEGORIES)),
  source_ref: v.optional(v.nullable(v.string({ trim: true }))),
  status: v.optional(v.oneOf(CHECKLIST_ITEM_STATUSES)),
  linked_file: v.optional(v.nullable(v.string({ trim: true }))),
  due_at: v.optional(v.nullable(v.string({ trim: true })))
});

const updateChecklistSchema = v.object({
  status: v.optional(v.oneOf(CHECKLIST_ITEM_STATUSES)),
  title: v.optional(v.nonEmptyString('Title cannot be empty')),
  linked_file: v.optional(v.nullable(v.string({ trim: true }))),
  due_at: v.optional(v.nullable(v.string({ trim: true })))
});

const createMilestoneSchema = v.object({
  title: v.nonEmptyString('Milestone title is required'),
  kind: v.optional(v.oneOf(MILESTONE_KINDS)),
  due_at: v.nonEmptyString('due_at is required'),
  location_or_note: v.optional(v.nullable(v.string({ trim: true })))
});

const updateMilestoneSchema = v.object({
  title: v.optional(v.nonEmptyString('Title cannot be empty')),
  due_at: v.optional(v.nonEmptyString('due_at cannot be empty')),
  location_or_note: v.optional(v.nullable(v.string({ trim: true }))),
  completed_at: v.optional(v.nullable(v.string({ trim: true })))
});

/** Registers Bid Checklist and Milestone routes. Call before `/:id` routes! */
export function registerBidControlRoutes(router: Router): void {
  router.get('/milestones/upcoming', validateQuery(upcomingQuerySchema), (_req, res) => {
    const query = getValidatedQuery<InferSchema<typeof upcomingQuerySchema>>(res);
    res.json({ milestones: listUpcomingMilestones(query.days ?? 30) });
  });

  router.get('/:id/checklist', (req, res) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json({
      items: listChecklistItems(req.params.id),
      summary: getChecklistSummary(req.params.id),
      expiryWarnings: getTenderExpiryWarnings(req.params.id)
    });
  });

  router.post('/:id/checklist', validateBody(createChecklistSchema), (req, res) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const body = getValidatedBody<InferSchema<typeof createChecklistSchema>>(res, req);
    const item = createChecklistItem({
      tender_id: req.params.id,
      category: body.category ?? 'custom',
      title: body.title,
      source_ref: body.source_ref ?? null,
      status: body.status ?? 'needed',
      linked_file: body.linked_file ?? null,
      due_at: body.due_at ?? null
    });
    res.status(201).json({ item, summary: getChecklistSummary(req.params.id) });
  });

  router.post('/:id/checklist/seed', (req, res) => {
    const result = seedTenderChecklist(req.params.id);
    if (!result) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json({ success: true, ...result });
  });

  router.post('/:id/checklist/sync-onedrive', (req, res) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const matchedFromOneDrive = syncOneDriveDeliverablesToChecklist(req.params.id);
    res.json({
      success: true,
      matchedFromOneDrive,
      items: listChecklistItems(req.params.id),
      summary: getChecklistSummary(req.params.id)
    });
  });

  router.patch('/:id/checklist/:itemId', validateBody(updateChecklistSchema), (req, res) => {
    const existing = getChecklistItemById(req.params.itemId);
    if (!existing || existing.tender_id !== req.params.id) {
      return sendError(res, 404, 'Checklist item not found', 'NOT_FOUND');
    }
    const body = getValidatedBody<InferSchema<typeof updateChecklistSchema>>(res, req);
    const item = updateChecklistItem(req.params.itemId, body);
    res.json({ item, summary: getChecklistSummary(req.params.id) });
  });

  router.delete('/:id/checklist/:itemId', (req, res) => {
    const existing = getChecklistItemById(req.params.itemId);
    if (!existing || existing.tender_id !== req.params.id) {
      return sendError(res, 404, 'Checklist item not found', 'NOT_FOUND');
    }
    deleteChecklistItem(req.params.itemId);
    res.json({ success: true, summary: getChecklistSummary(req.params.id) });
  });

  router.get('/:id/milestones', (req, res) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json({ milestones: listMilestones(req.params.id) });
  });

  router.post('/:id/milestones', validateBody(createMilestoneSchema), (req, res) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const body = getValidatedBody<InferSchema<typeof createMilestoneSchema>>(res, req);
    const milestone = createMilestone({
      tender_id: req.params.id,
      kind: body.kind ?? 'custom',
      title: body.title,
      due_at: body.due_at,
      location_or_note: body.location_or_note ?? null,
      source: 'manual'
    });
    res.status(201).json({ milestone });
  });

  router.post('/:id/milestones/seed', (req, res) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    const milestones = seedTenderMilestones(req.params.id);
    res.json({ success: true, milestones });
  });

  router.patch('/:id/milestones/:milestoneId', validateBody(updateMilestoneSchema), (req, res) => {
    const existing = getMilestoneById(req.params.milestoneId);
    if (!existing || existing.tender_id !== req.params.id) {
      return sendError(res, 404, 'Milestone not found', 'NOT_FOUND');
    }
    const body = getValidatedBody<InferSchema<typeof updateMilestoneSchema>>(res, req);
    const milestone = updateMilestone(req.params.milestoneId, body);
    res.json({ milestone });
  });

  router.delete('/:id/milestones/:milestoneId', (req, res) => {
    const existing = getMilestoneById(req.params.milestoneId);
    if (!existing || existing.tender_id !== req.params.id) {
      return sendError(res, 404, 'Milestone not found', 'NOT_FOUND');
    }
    deleteMilestone(req.params.milestoneId);
    res.json({ success: true });
  });
}
