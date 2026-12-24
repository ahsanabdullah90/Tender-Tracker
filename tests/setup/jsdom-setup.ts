import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { assertSafeTestDataDir } from './test-env.js';

if (!process.env.TENDER_DATA_DIR) {
  const globalTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-ui-temp-'));
  process.env.TENDER_DATA_DIR = globalTemp;
}

assertSafeTestDataDir();

// The tender panel is lazy in the app (CI-7); tests render it straight away so they need no waiting.
vi.mock('../../src/client/components/inbox/LazyDetail', async () => {
  const { Detail } = await vi.importActual<typeof import('../../src/client/components/inbox/Detail')>(
    '../../src/client/components/inbox/Detail'
  );
  return { Detail };
});

// A lazy screen's first load can be slow while other test files run in parallel (CI-7).
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
});

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => {
      const listeners: ((e: any) => void)[] = [];
      return {
        matches: false,
        media: query,
        onchange: null,
        addListener: (cb: any) => listeners.push(cb),
        removeListener: (cb: any) => {
          const idx = listeners.indexOf(cb);
          if (idx !== -1) listeners.splice(idx, 1);
        },
        addEventListener: (event: string, cb: any) => {
          if (event === 'change') listeners.push(cb);
        },
        removeEventListener: (event: string, cb: any) => {
          if (event === 'change') {
            const idx = listeners.indexOf(cb);
            if (idx !== -1) listeners.splice(idx, 1);
          }
        },
        dispatchEvent: (e: any) => {
          listeners.forEach(l => l(e));
          return true;
        }
      };
    }
  });
}
