import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/*
  Resolution smoke tests (npm run test:visual). Separate from Vitest, so `npm test`
  is unaffected. The client is built to a temp folder and served with `vite preview`;
  every /api call is answered by deterministic mocks inside the spec (page.route), so
  no database, scheduler, scan or internet access is involved and real data/ is never
  touched. Screenshots go to tests/visual/screenshots/ (gitignored).
*/

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.TT_VISUAL_PORT || 4317);
// Named after the port, so two runs on different ports (two worktrees) never overwrite each other's build or results.
const OUT_DIR = path.join(os.tmpdir(), `tt-visual-dist-${PORT}`);

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: path.join(os.tmpdir(), `tt-visual-results-${PORT}`),
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
    // 'chromium' runs the full Chromium build in new headless mode (no separate headless-shell
    // download needed). Set TT_VISUAL_CHANNEL=msedge or chrome to use an installed browser instead.
    channel: process.env.TT_VISUAL_CHANNEL || 'chromium',
    colorScheme: 'light',
    reducedMotion: 'reduce'
  },
  webServer: {
    command: `npx vite build --outDir "${OUT_DIR}" --emptyOutDir && npx vite preview --outDir "${OUT_DIR}" --host 127.0.0.1 --port ${PORT} --strictPort`,
    cwd: root,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe'
  }
});
