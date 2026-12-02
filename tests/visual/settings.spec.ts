import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockApi } from './fixtures';

/*
  Settings pages and dark mode (F6). Every Settings section is opened in both themes at a laptop
  size and at the wide sizes where the section stack becomes two columns (>=1920px). Data comes
  from the same deterministic API mocks as resolution.spec.ts.
*/

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = path.join(here, 'screenshots');

const SECTIONS = [
  { id: 'appearance', tab: 'Appearance' },
  { id: 'ai', tab: 'AI & quotas' },
  { id: 'alerts', tab: 'Alerts & export' },
  { id: 'storage', tab: 'Storage & logs' },
  { id: 'danger', tab: 'Danger zone' }
] as const;

/** Sections whose panel holds a stack of cards that goes two-up at >=1920px. */
const STACKED = new Set(['ai', 'alerts', 'storage']);

const VIEWPORTS = [
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 }
];

async function openSettings(page: Page, theme: 'light' | 'dark', width: number, height: number): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setViewportSize({ width, height });
  await page.addInitScript(t => {
    localStorage.setItem('tt_section', 'settings');
    localStorage.setItem('tt_theme', t);
  }, theme);
  await mockApi(page);
  await page.goto('/');
  await expect(page.getByRole('tablist', { name: 'Settings and data sections' })).toBeVisible();
  return errors;
}

test.beforeAll(() => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
});

for (const vp of VIEWPORTS) {
  const label = `${vp.width}x${vp.height}`;
  for (const theme of ['light', 'dark'] as const) {
    test(`Settings sections (${theme}) at ${label}: no sideways scroll, two columns only at >=1920px`, async ({
      page
    }) => {
      const errors = await openSettings(page, theme, vp.width, vp.height);
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(theme === 'dark');

      for (const s of SECTIONS) {
        await page.getByRole('tab', { name: new RegExp(`^${s.tab.replace('&', '\\&')}`) }).click();
        const panel = page.locator(`#settings-panel-${s.id}`);
        await expect(panel).toBeVisible();
        await page.screenshot({ path: path.join(SHOT_DIR, `settings-${s.id}-${label}-${theme}.png`) });

        const m = await page.evaluate(id => {
          const doc = document.scrollingElement || document.documentElement;
          const stack = document.querySelector<HTMLElement>(`#settings-panel-${id} > *`);
          const cards = stack ? [...stack.children].map(c => c.getBoundingClientRect()) : [];
          return {
            innerWidth: window.innerWidth,
            docScrollWidth: doc.scrollWidth,
            columns: new Set(cards.filter(r => r.width > 0).map(r => Math.round(r.left))).size,
            cardCount: cards.length
          };
        }, s.id);
        expect(m.docScrollWidth, `${s.id}: no horizontal page scroll`).toBeLessThanOrEqual(m.innerWidth);
        if (STACKED.has(s.id) && m.cardCount > 1) {
          expect(m.columns, `${s.id}: section columns`).toBe(vp.width >= 1920 ? 2 : 1);
        }
      }
      expect(errors).toEqual([]);
    });
  }
}

test('Saved dark theme is applied before the app bundle runs (no light flash)', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('tt_theme', 'dark');
    localStorage.setItem('tt_display_size', 'large');
  });
  // Block the app bundle: only the inline boot script in index.html can set the class.
  await page.route(/\/assets\/.*\.js$/, route => route.abort());
  await page.goto('/');
  const root = await page.evaluate(() => ({
    dark: document.documentElement.classList.contains('dark'),
    size: document.documentElement.getAttribute('data-display-size'),
    background: getComputedStyle(document.body).backgroundColor
  }));
  expect(root.dark).toBe(true);
  expect(root.size).toBe('large');
});

test('System dark preference is followed before first paint when no theme is saved', async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.route(/\/assets\/.*\.js$/, route => route.abort());
  await page.goto('/');
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
  await context.close();
});
