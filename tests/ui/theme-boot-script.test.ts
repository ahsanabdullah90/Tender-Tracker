import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { resolveDark, readThemePref } from '../../src/client/theme';
import { readDisplaySize, DISPLAY_SIZE_KEY } from '../../src/client/displaySize';

// The inline <script> in index.html runs before React and must reach the same result as
// theme.ts / displaySize.ts, or the page would flash or jump when React takes over.
const html = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');
const bootScript = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';

function runBootScript(): void {
  new Function(bootScript)();
}

function mockSystemDark(dark: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: dark && query === '(prefers-color-scheme: dark)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  );
}

describe('index.html theme boot script (applied before first paint)', () => {
  afterEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove('dark');
    document.documentElement.removeAttribute('data-display-size');
    vi.unstubAllGlobals();
  });

  it('is an inline classic script in <head>, ahead of the app bundle', () => {
    expect(bootScript).toContain("'tt_theme'");
    expect(bootScript).toContain(`'${DISPLAY_SIZE_KEY}'`);
    expect(html.indexOf(bootScript)).toBeLessThan(html.indexOf('</head>'));
    expect(html.indexOf(bootScript)).toBeLessThan(html.indexOf('/src/client/main.tsx'));
  });

  const prefs = [null, 'system', 'light', 'dark', 'bogus'];
  for (const stored of prefs) {
    for (const systemDark of [false, true]) {
      it(`matches theme.ts for stored=${String(stored)}, system dark=${systemDark}`, () => {
        if (stored !== null) localStorage.setItem('tt_theme', stored);
        mockSystemDark(systemDark);
        runBootScript();
        expect(document.documentElement.classList.contains('dark')).toBe(resolveDark(readThemePref(), systemDark));
      });
    }
  }

  for (const stored of [null, 'compact', 'default', 'large', 'xlarge', 'huge']) {
    it(`matches displaySize.ts for stored=${String(stored)}`, () => {
      if (stored !== null) localStorage.setItem(DISPLAY_SIZE_KEY, stored);
      mockSystemDark(false);
      runBootScript();
      const expected = readDisplaySize();
      expect(document.documentElement.getAttribute('data-display-size')).toBe(expected === 'default' ? null : expected);
    });
  }

  it('does nothing and does not throw when storage is blocked', () => {
    mockSystemDark(true);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(runBootScript).not.toThrow();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
});
