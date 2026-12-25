import { Router } from 'express';
import { getDefaultRuntimeContext, type RuntimeContext } from '../runtime/context.js';
import { sendError } from './httpErrors.js';
import { createTendersRouter } from './tenders.routes.js';
import { createPortalsRouter } from './portals.routes.js';
import { createTracksRouter, createKpisRouter, createCorrigendaRouter } from './tracks.routes.js';
import { createScanRouter } from './scan.routes.js';
import { createSystemRouter } from './system.routes.js';
import { createProfileRulesRouter } from './profileRules.routes.js';
import { createFirmVaultRouter } from './firmVault.routes.js';
import { createFirmProjectsRouter } from './firmProjects.routes.js';
import { createContentBlocksRouter } from './contentBlocks.routes.js';
import { createFirmPersonnelRouter } from './firmPersonnel.routes.js';
import { createTenderRequirementsRouter } from './tenderRequirements.routes.js';
import { createMarkingReviewRouter } from './markingReview.routes.js';
import { createProfilesRouter } from './profiles.routes.js';
import { createProposalsRouter } from './proposals.routes.js';
import { createProposalDraftActionsRouter } from './proposalDraftActionsRoutes.js';
import { createAlertsRouter } from './alerts.routes.js';
import { createFitScorecardRouter } from './fitScorecard.routes.js';
import { createClientsRouter } from './clients.routes.js';
import { createHealthRouter } from './health.routes.js';
import { createDateCheckRouter } from './dateCheck.routes.js';
import { profileRequestContext } from './profileRequest.js';
import { trackOperatorChanges } from './operatorChangeTracker.js';

export function createApiRouter(ctx: RuntimeContext = getDefaultRuntimeContext()): Router {
  const router = Router();

  router.use(profileRequestContext());
  router.use(trackOperatorChanges());

  router.use('/tenders', createTendersRouter(ctx));
  router.use('/portals', createPortalsRouter(ctx));
  router.use('/tracks', createTracksRouter());
  router.use('/profile-rules', createProfileRulesRouter());
  router.use('/kpis', createKpisRouter());
  router.use('/corrigenda', createCorrigendaRouter());
  router.use('/alerts', createAlertsRouter(ctx));
  router.use('/scan', createScanRouter(ctx));
  router.use('/vault/projects', createFirmProjectsRouter());
  router.use('/vault/blocks', createContentBlocksRouter());
  router.use('/vault', createFirmVaultRouter());
  router.use('/personnel', createFirmPersonnelRouter());
  router.use('/compliance', createTenderRequirementsRouter());
  router.use('/marking-review', createMarkingReviewRouter());
  router.use('/profiles', createProfilesRouter());
  router.use('/proposals', createProposalsRouter());
  router.use('/proposals', createProposalDraftActionsRouter());
  router.use('/fit', createFitScorecardRouter());
  router.use('/clients', createClientsRouter());
  router.use('/health', createHealthRouter());
  router.use('/dates-to-check', createDateCheckRouter());
  router.use('/', createSystemRouter(ctx));

  router.use((_req, res) => {
    sendError(res, 404, 'Endpoint not found', 'NOT_FOUND');
  });

  return router;
}
