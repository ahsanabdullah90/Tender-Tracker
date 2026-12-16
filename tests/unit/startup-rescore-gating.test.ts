import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type http from 'http';
import type { EmbeddingBackfillReport } from '../../src/server/services/embeddingBackfill.js';
import type { RuntimeContext } from '../../src/server/runtime/context.js';

const mockInitEmbeddingModel = vi.fn<() => Promise<boolean>>();
const mockBackfillModelEmbeddings = vi.fn<(limit?: number) => Promise<EmbeddingBackfillReport>>();
const mockReScoreAsync = vi.fn<(batchSize?: number) => Promise<unknown>>();
let pendingRescore = false;

vi.mock('../../src/server/domain/embeddingService.js', () => ({
  initEmbeddingModel: () => mockInitEmbeddingModel()
}));

vi.mock('../../src/server/services/embeddingBackfill.js', () => ({
  backfillModelEmbeddings: (limit?: number) => mockBackfillModelEmbeddings(limit)
}));

vi.mock('../../src/server/db/index.js', () => ({
  initDatabase: vi.fn(),
  closeDatabase: vi.fn(),
  recoverInterruptedRestore: vi.fn().mockResolvedValue(false),
  queueKeywordRescore: (batchSize?: number) => mockReScoreAsync(batchSize),
  hasPendingKeywordRescore: () => pendingRescore
}));

vi.mock('../../src/server/runtime/context.js', () => ({
  getDefaultRuntimeContext: vi.fn()
}));

vi.mock('../../src/server/runtime/bidFolderWorker.js', () => ({
  startBidFolderWorker: vi.fn(),
  stopBidFolderWorker: vi.fn()
}));

vi.mock('../../src/server/runtime/alertScreenshots.js', () => ({
  startAlertScreenshots: vi.fn(),
  stopAlertScreenshots: vi.fn()
}));

vi.mock('../../src/server/services/logger.js', () => ({
  initSessionLogger: vi.fn(),
  closeSessionLogger: vi.fn(),
  requestLoggerMiddleware: (_req: unknown, _res: unknown, next: () => void) => next()
}));

vi.mock('../../src/server/services/localOcrService.js', () => ({
  terminateLocalOcrWorker: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('../../src/server/routes/index.js', () => ({
  createApiRouter: () => (_req: unknown, _res: unknown, next: () => void) => next()
}));

const flushAsyncStartup = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
};

function makeMockContext(): RuntimeContext {
  return {
    scheduler: { start: vi.fn(), stop: vi.fn() },
    playwright: {
      migrateLegacyHitlProfiles: vi.fn().mockResolvedValue(undefined),
      closeAllHitlSessions: vi.fn().mockResolvedValue(undefined)
    },
    setShutdownHandler: vi.fn()
  } as unknown as RuntimeContext;
}

describe('startServer startup rescoring gating', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevPort = process.env.PORT;
  let activeServer: http.Server | null = null;

  beforeEach(() => {
    process.env.NODE_ENV = 'production';
    process.env.PORT = '0';
    mockInitEmbeddingModel.mockReset().mockResolvedValue(true);
    mockBackfillModelEmbeddings.mockReset();
    pendingRescore = false;
    mockReScoreAsync.mockReset().mockResolvedValue({
      hidden: 0,
      returned: 0,
      leaving: [],
      returning: [],
      keptEngaged: 0
    });
  });

  afterEach(async () => {
    process.env.NODE_ENV = prevNodeEnv;
    process.env.PORT = prevPort;
    if (activeServer) {
      await new Promise<void>(resolve => activeServer!.close(() => resolve()));
      activeServer = null;
    }
    vi.restoreAllMocks();
  });

  async function launchWithMockCtx() {
    const { startServer } = await import('../../server.js');
    activeServer = await startServer(makeMockContext());
    await flushAsyncStartup();
  }

  it('skips reScoreTendersAgainstTracksAsync when backfill updates 0 tenders and 0 tracks', async () => {
    mockBackfillModelEmbeddings.mockResolvedValue({
      skipped: false,
      tendersUpdated: 0,
      tracksUpdated: 0,
      chunksUpdated: 0
    });
    await launchWithMockCtx();

    expect(mockBackfillModelEmbeddings).toHaveBeenCalledWith(1000);
    expect(mockReScoreAsync).not.toHaveBeenCalled();
  });

  it('skips reScoreTendersAgainstTracksAsync when backfill is skipped', async () => {
    mockBackfillModelEmbeddings.mockResolvedValue({
      skipped: true,
      tendersUpdated: 0,
      tracksUpdated: 0,
      chunksUpdated: 0
    });
    await launchWithMockCtx();

    expect(mockBackfillModelEmbeddings).toHaveBeenCalledWith(1000);
    expect(mockReScoreAsync).not.toHaveBeenCalled();
  });

  it('runs reScoreTendersAgainstTracksAsync(100) when backfill updates tenders', async () => {
    mockBackfillModelEmbeddings.mockResolvedValue({
      skipped: false,
      tendersUpdated: 3,
      tracksUpdated: 0,
      chunksUpdated: 0
    });
    await launchWithMockCtx();

    expect(mockBackfillModelEmbeddings).toHaveBeenCalledWith(1000);
    expect(mockReScoreAsync).toHaveBeenCalledWith(100);
  });

  it('runs reScoreTendersAgainstTracksAsync(100) when backfill updates tracks', async () => {
    mockBackfillModelEmbeddings.mockResolvedValue({
      skipped: false,
      tendersUpdated: 0,
      tracksUpdated: 1,
      chunksUpdated: 0
    });
    await launchWithMockCtx();

    expect(mockBackfillModelEmbeddings).toHaveBeenCalledWith(1000);
    expect(mockReScoreAsync).toHaveBeenCalledWith(100);
  });

  it('runs the re-score when a keyword save left its pending marker, even if nothing was backfilled', async () => {
    pendingRescore = true;
    mockBackfillModelEmbeddings.mockResolvedValue({
      skipped: false,
      tendersUpdated: 0,
      tracksUpdated: 0,
      chunksUpdated: 0
    });
    await launchWithMockCtx();

    expect(mockReScoreAsync).toHaveBeenCalledWith(100);
  });

  it('skips reScoreTendersAgainstTracksAsync if backfill throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockBackfillModelEmbeddings.mockRejectedValue(new Error('model offline'));
    await launchWithMockCtx();

    expect(mockReScoreAsync).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });
});
