import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  initDatabase,
  queueKeywordRescore,
  hasPendingKeywordRescore,
  closeDatabase,
  recoverInterruptedRestore,
  isRestoreInProgress
} from './src/server/db/index.js';
import {
  PRE_UPGRADE_EXIT_CODE,
  PreUpgradeBackupError,
  enablePreUpgradeBackup
} from './src/server/db/repositories/preUpgradeBackupRepo.js';
import { installCrashGuard } from './src/server/services/crashGuard.js';
import { getDefaultRuntimeContext, type RuntimeContext } from './src/server/runtime/context.js';
import { startBidFolderWorker, stopBidFolderWorker } from './src/server/runtime/bidFolderWorker.js';
import { startAlertScreenshots, stopAlertScreenshots } from './src/server/runtime/alertScreenshots.js';
import { startAutoShutdown, stopAutoShutdown } from './src/server/runtime/autoShutdown.js';
import { initEmbeddingModel } from './src/server/domain/embeddingService.js';
import { backfillModelEmbeddings, type EmbeddingBackfillReport } from './src/server/services/embeddingBackfill.js';
import { createApiRouter } from './src/server/routes/index.js';
import { errorHandler } from './src/server/routes/httpErrors.js';
import { localOriginGuard } from './src/server/routes/localOriginGuard.js';
import { initSessionLogger, closeSessionLogger, requestLoggerMiddleware } from './src/server/services/logger.js';
import { terminateLocalOcrWorker } from './src/server/services/localOcrService.js';
import { startOpenNote, syncOnClose, syncOnLaunch } from './src/server/services/onedriveSync.js';
import { NewerDatabaseError } from './src/server/db/migrations.js';
import { startNewerDatabaseScreen } from './src/server/routes/newerDatabaseScreen.js';
import { reportIgnoredError } from './src/shared/errors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.basename(__dirname) === 'dist-server' ? path.resolve(__dirname, '..') : __dirname;

export function createApp(ctx: RuntimeContext = getDefaultRuntimeContext()): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // Reject DNS-rebinding, cross-site and cross-port requests before anything else runs.
  app.use(localOriginGuard);
  app.use(express.json({ limit: '15mb' }));
  app.use(requestLoggerMiddleware);

  // Mount modular API domain routers
  const apiRouter = createApiRouter(ctx);
  app.use('/api', apiRouter);

  app.use(errorHandler);

  return app;
}

// Vite Integration & Server Startup
export async function startServer(ctx: RuntimeContext = getDefaultRuntimeContext()) {
  initSessionLogger();
  // UP-1: a verified copy of the database is made before any pending migration runs; if it fails, start-up stops here.
  enablePreUpgradeBackup();
  try {
    initDatabase();
  } catch (err) {
    // UP-9: a database from a newer app is not an unexplained failed start: show what to do, and touch nothing.
    if (err instanceof NewerDatabaseError) return startNewerDatabaseScreen(err);
    throw err;
  }
  // D2-6: finish or undo a restore that was cut short before any background work starts.
  await recoverInterruptedRestore();
  // R-2: auto-pull newer OneDrive snapshot on launch when local DB is unchanged.
  try {
    await syncOnLaunch();
  } catch (err) {
    reportIgnoredError('LaunchSync', err);
  }
  // UP-9: say this PC has the app open, so the other one can warn.
  let stopOpenNote = () => {};
  try {
    stopOpenNote = startOpenNote();
  } catch (err) {
    reportIgnoredError('OpenNote', err); // A warning note must never stop the app from starting.
  }
  ctx.scheduler.start();
  startBidFolderWorker();
  startAlertScreenshots();
  // SEC-10: seal and remove any persistent Chromium profile left by an earlier version.
  void ctx.playwright.migrateLegacyHitlProfiles().catch(err => reportIgnoredError('Startup', err));

  let isShuttingDown = false;
  void initEmbeddingModel().then(async () => {
    if (isShuttingDown) return;
    // Upgrade legacy/fast vectors to MiniLM before re-scoring, so track matching compares
    // like with like.
    let report: EmbeddingBackfillReport | null = null;
    try {
      report = await backfillModelEmbeddings(1000);
    } catch (err) {
      console.warn('[Embedding Engine] Backfill failed:', err);
    }
    // A pending marker means a keyword save committed but its re-score never finished (crash).
    const changed = !!report && (report.tendersUpdated > 0 || report.tracksUpdated > 0);
    if (!isShuttingDown && (changed || hasPendingKeywordRescore())) {
      try {
        await queueKeywordRescore(100);
      } catch (err) {
        reportIgnoredError('Startup', err);
      }
    }
  });

  const app = createApp(ctx);
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  const HOST = process.env.HOST || '127.0.0.1';

  const isProduction = process.env.NODE_ENV === 'production' || process.argv.includes('--production');

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
      optimizeDeps: process.env.VITEST ? { noDiscovery: true } : undefined
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(projectRoot, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`[Tender Tracker] Solo-Operator Console online at http://${HOST}:${PORT}`);
  });

  // Graceful shutdown handling on Windows / Linux
  const handleExit = () => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    process.off('SIGINT', handleExit);
    process.off('SIGTERM', handleExit);
    ctx.setShutdownHandler(null);
    console.log('\n[Tender Tracker] Shutting down cleanly...');
    ctx.scheduler.stop();
    stopAutoShutdown();
    stopBidFolderWorker();
    stopAlertScreenshots();
    // R-2: auto-push local changes to OneDrive on close unless a remote conflict exists.
    try {
      syncOnClose();
    } catch (err) {
      reportIgnoredError('CloseSync', err);
    }
    stopOpenNote();

    const shutdownOcr = Promise.resolve(terminateLocalOcrWorker()).catch(() => {});
    const shutdownHitl = Promise.resolve(ctx.playwright.closeAllHitlSessions()).catch(() => {});
    const waitCleanup = Promise.race([
      Promise.all([shutdownOcr, shutdownHitl]),
      new Promise<void>(resolve => setTimeout(resolve, 2000))
    ]);
    void waitCleanup.finally(() => {
      let exited = false;
      const finalize = () => {
        if (exited) return;
        exited = true;
        try {
          closeDatabase();
          console.log('[Tender Tracker] Database closed cleanly.');
        } catch (err) {
          reportIgnoredError('Shutdown', err);
        }
        closeSessionLogger('Clean Shutdown');
        process.exit(0);
      };

      const closeTimer = setTimeout(finalize, 2000);
      closeTimer.unref?.();
      server.close(() => {
        clearTimeout(closeTimer);
        finalize();
      });
      try {
        server.closeAllConnections?.();
      } catch {
        /* closeAllConnections is optional on older Node versions */
      }
    });
  };

  ctx.setShutdownHandler(handleExit);
  startAutoShutdown({
    isBusy: () => ctx.scanState.isScanning() || ctx.scheduler.isBusy() || isRestoreInProgress(),
    onShutdown: () => {
      const handler = ctx.getShutdownHandler();
      if (handler) {
        console.log('[Tender Tracker] Scheduled auto-close time reached; shutting down cleanly...');
        handler();
      }
    }
  });
  process.on('SIGINT', handleExit);
  process.on('SIGTERM', handleExit);

  return server;
}

const isDirectRun = Boolean(
  process.argv[1] &&
  (fileURLToPath(import.meta.url) === path.resolve(process.argv[1]) ||
    process.argv[1].endsWith('server.ts') ||
    process.argv[1].endsWith('server.js') ||
    process.argv[1].endsWith('server.mjs'))
);

/* v8 ignore next 3 - direct execution branch is impossible by construction when imported by Vitest */
if (isDirectRun) {
  // UP-10: an error nothing caught is logged, recorded for the Health page, the database closed, then exit(1) so the tray restarts the app.
  installCrashGuard({ closeDatabase, closeLogger: closeSessionLogger, exit: code => process.exit(code) });
  startServer().catch(err => {
    if (err instanceof PreUpgradeBackupError) {
      // The launcher recognises this exit code and shows the message instead of restarting in a loop.
      console.error('[Tender Tracker] Not started: ' + err.message);
      process.exit(PRE_UPGRADE_EXIT_CODE);
    }
    console.error('[Tender Tracker] Failed to start:', err);
    process.exit(1);
  });
}
