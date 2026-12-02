import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * GOV-10: module size budget.
 *
 * Every TypeScript module under src/ stays at or below DEFAULT_MAX_LINES physical lines.
 * The files below are the only exceptions. Each has its own ceiling and the reason it has
 * not been split yet. The list may only shrink:
 *  - a file may never grow past its ceiling,
 *  - a ceiling may sit at most RATCHET_SLACK lines above the file's real size, so when a
 *    file shrinks its ceiling must come down with it,
 *  - an entry whose file is back under the default budget (or deleted) must be removed,
 *  - no ceiling may exceed HARD_MAX_LINES.
 */
const DEFAULT_MAX_LINES = 500;
const HARD_MAX_LINES = 850;
const RATCHET_SLACK = 25;

const ALLOWLIST: Record<string, { max: number; reason: string }> = {
  'src/client/App.tsx': {
    max: 821,
    reason: 'App shell state, routing and data loading; split once state moves into hooks.'
  },
  'src/client/components/InboxScreen.tsx': {
    max: 799,
    reason: 'Inbox list, filters and keyboard model share one state tree.'
  },
  'src/client/components/sources/VaultTab.tsx': {
    max: 751,
    reason: 'Vault documents and cards panels; company dialog already extracted.'
  },
  'src/client/components/sources/PortalsTab.tsx': {
    max: 737,
    reason: 'Portal table, health actions and credential flows in one screen.'
  },
  'src/server/scrapers/crawlerEngine.ts': {
    max: 729,
    reason: 'Scan orchestrator facade; per-portal pipeline already in ingestPipeline.'
  },
  'src/client/components/inbox/Detail.tsx': {
    max: 712,
    reason: 'Detail shell; sections already extracted to inbox/ submodules.'
  },
  'src/server/db/repositories/tendersRepo.ts': { max: 710, reason: 'Core tender queries and FTS search.' },
  'src/server/db/repositories/tenderIngestRepo.ts': {
    max: 682,
    reason: 'Ingest upsert and dossier merge transaction.'
  },
  'src/server/db/repositories/ingestJobsRepo.ts': { max: 679, reason: 'Document job queue state machine.' },
  'src/server/scrapers/tenderAnalysis.ts': { max: 670, reason: 'Detail page analysis pipeline.' },
  'src/server/scrapers/parserHelpers.ts': { max: 665, reason: 'Shared DOM extraction helpers used by every adapter.' },
  'src/server/domain/dateParser.ts': { max: 663, reason: 'Pakistani date formats and deadline reconciliation rules.' },
  'src/server/services/ocrService.ts': {
    max: 657,
    reason: 'Gemini and DeepSeek providers with shared prompt handling.'
  },
  'src/server/runtime/ingestWorker.ts': { max: 652, reason: 'Background document worker loop.' },
  'src/server/routes/system.routes.ts': {
    max: 650,
    reason: 'System router; request schemas already in systemSchemas.ts.'
  },
  'src/client/components/AppShell.tsx': { max: 625, reason: 'Navigation shell, status bar and announcements.' },
  'src/server/services/documentExtractor.ts': { max: 609, reason: 'PDF, DOCX and OCR fallback extraction.' },
  'src/server/runtime/scheduler.ts': { max: 583, reason: 'Startup cron orchestration.' },
  'src/server/db/repositories/systemRepo.ts': { max: 578, reason: 'App settings, backups and storage statistics.' },
  'src/server/routes/tenders.routes.ts': { max: 562, reason: 'Tender REST endpoints.' },
  'src/client/components/inbox/ProposalStudioSection.tsx': { max: 560, reason: 'Proposal Studio drafting panel.' },
  'src/server/scrapers/adapters/undpAdapter.ts': { max: 549, reason: 'UNDP listing and SharePoint detail adapter.' },
  'src/client/ui/overlays.tsx': { max: 549, reason: 'Overlay primitives that share the Escape stack and focus trap.' },
  'src/server/services/vaultCardExtractor.ts': { max: 531, reason: 'Vault card extraction prompts and parsers.' },
  'src/server/services/dossierManager.ts': { max: 508, reason: 'Dossier download and storage.' },
  'src/server/db/schema.ts': {
    max: 506,
    reason: 'Ordered schema migrations; seeders and audit cleanup already extracted.'
  },
  'src/server/scrapers/adapters/worldbankAdapter.ts': { max: 505, reason: 'World Bank API adapter.' }
};

const rootDir = path.resolve(__dirname, '../..');

function listSourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  };
  walk(path.join(rootDir, 'src'));
  return out.sort();
}

const lineCount = (rel: string) => fs.readFileSync(path.join(rootDir, rel), 'utf8').split(/\r?\n/).length;

describe('GOV-10: module size budget', () => {
  const sizes = new Map(listSourceFiles().map(f => [f, lineCount(f)]));

  it(`keeps every src module at or below ${DEFAULT_MAX_LINES} lines unless allowlisted`, () => {
    const over = [...sizes].filter(([f, n]) => n > DEFAULT_MAX_LINES && !ALLOWLIST[f]).map(([f, n]) => `${f} (${n})`);
    expect(over).toEqual([]);
  });

  it('keeps allowlisted modules within their ceilings', () => {
    const grown = Object.entries(ALLOWLIST)
      .filter(([f, { max }]) => (sizes.get(f) ?? 0) > max)
      .map(([f, { max }]) => `${f} (${sizes.get(f)} > ${max})`);
    expect(grown).toEqual([]);
  });

  it('ratchets ceilings down as files shrink and drops stale entries', () => {
    const stale = Object.entries(ALLOWLIST)
      .filter(([f, { max }]) => {
        const n = sizes.get(f);
        return n === undefined || n <= DEFAULT_MAX_LINES || max - n > RATCHET_SLACK;
      })
      .map(([f, { max }]) => `${f} (actual ${sizes.get(f) ?? 'missing'}, ceiling ${max})`);
    expect(stale).toEqual([]);
  });

  it(`never allows a ceiling above ${HARD_MAX_LINES} lines and always records a reason`, () => {
    const bad = Object.entries(ALLOWLIST)
      .filter(([, { max, reason }]) => max > HARD_MAX_LINES || reason.trim().length < 10)
      .map(([f]) => f);
    expect(bad).toEqual([]);
  });
});
