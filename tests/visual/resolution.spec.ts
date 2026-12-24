import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PIPELINE, mockApi } from './fixtures';

/*
  Resolution smoke: the Inbox must fit the window (no page scrollbars, list pane
  inside the viewport, rows visible) and the Pipeline must not scroll sideways,
  at common desktop sizes. Data comes from deterministic API mocks, including an
  amendment and a portal outage (now listed in the notification bell, not banners).
*/

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = path.join(here, 'screenshots');

const VIEWPORTS = [
  { width: 1366, height: 768, minRows: 6, compactMinRows: 10 },
  { width: 1536, height: 864, minRows: 8, compactMinRows: 12 },
  { width: 1920, height: 1080, minRows: 10, compactMinRows: 15 },
  { width: 2560, height: 1440, minRows: 15, compactMinRows: 20 },
  { width: 3840, height: 2160, minRows: 25, compactMinRows: 30 }
];

interface Metrics {
  innerWidth: number;
  innerHeight: number;
  docScrollWidth: number;
  docScrollHeight: number;
  mainScrollHeight: number;
  mainClientHeight: number;
  listBottom: number | null;
  rowsVisible: number;
  listWidth: number | null;
  /** Detail side column (Documents and Notes) sits to the right of the reading column. */
  detailSideBySide: boolean;
  readingWidth: number | null;
}

async function measure(page: Page): Promise<Metrics> {
  return page.evaluate(() => {
    const doc = document.scrollingElement || document.documentElement;
    const main = document.querySelector<HTMLElement>('[data-testid="main-column"]');
    const list = document.querySelector<HTMLElement>('[data-testid="tender-list-pane"]');
    let rowsVisible = 0;
    let listBottom: number | null = null;
    if (list) {
      const lr = list.getBoundingClientRect();
      listBottom = lr.bottom;
      const visibleBottom = Math.min(lr.bottom, window.innerHeight);
      for (const row of list.querySelectorAll<HTMLElement>('[data-tender-id]')) {
        const r = row.getBoundingClientRect();
        if (r.top >= lr.top - 1 && r.bottom <= visibleBottom + 1) rowsVisible++;
      }
    }
    const side = document.querySelector<HTMLElement>('[data-testid="detail-side-column"]');
    const overview = document.querySelector<HTMLElement>('[data-testid="detail-overview"]');
    const reading = overview?.firstElementChild as HTMLElement | null | undefined;
    const sideRect = side && getComputedStyle(side).display !== 'contents' ? side.getBoundingClientRect() : null;
    const readingRect =
      reading && getComputedStyle(reading).display !== 'contents' ? reading.getBoundingClientRect() : null;
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      docScrollWidth: doc.scrollWidth,
      docScrollHeight: doc.scrollHeight,
      mainScrollHeight: main?.scrollHeight ?? 0,
      mainClientHeight: main?.clientHeight ?? 0,
      listBottom,
      rowsVisible,
      listWidth: list ? list.getBoundingClientRect().width : null,
      detailSideBySide: Boolean(sideRect && readingRect && sideRect.left >= readingRect.right),
      readingWidth: readingRect ? readingRect.width : null
    };
  });
}

const summary: Record<string, unknown> = {};

test.beforeAll(() => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
});

test.afterAll(() => {
  fs.writeFileSync(path.join(SHOT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
});

const DISPLAY_SIZES = ['default', 'compact'] as const;

for (const vp of VIEWPORTS) {
  const label = `${vp.width}x${vp.height}`;

  for (const size of DISPLAY_SIZES) {
    const sizeLabel = size === 'default' ? label : `${label} compact`;
    test(`Inbox fits the window at ${sizeLabel}`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', err => errors.push(err.message));
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.addInitScript(displaySize => {
        localStorage.setItem('tt_section', 'inbox');
        localStorage.setItem('tt_inbox_view', 'list');
        localStorage.setItem('tt_display_size', displaySize);
      }, size);
      await mockApi(page);
      await page.goto('/');
      await expect(page.locator('[data-tender-id]').first()).toBeVisible();
      await expect(page.getByRole('button', { name: /^Notifications, 1 need attention/ })).toBeVisible();
      // The tender panel loads on first open (CI-7): measure only once it is on screen.
      await expect(page.locator('[data-testid="detail-overview"]')).toBeVisible();

      const m = await measure(page);
      const shotName = size === 'default' ? `inbox-${label}.png` : `inbox-${label}-compact.png`;
      await page.screenshot({ path: path.join(SHOT_DIR, shotName) });
      summary[`inbox ${sizeLabel}`] = m;
      test.info().annotations.push({ type: 'rows-visible', description: `${sizeLabel}: ${m.rowsVisible}` });

      expect(errors).toEqual([]);
      expect(m.docScrollWidth, 'no horizontal page scroll').toBeLessThanOrEqual(m.innerWidth);
      expect(m.docScrollHeight, 'no vertical page scroll').toBeLessThanOrEqual(m.innerHeight);
      expect(m.mainScrollHeight, 'main column does not scroll on Inbox').toBeLessThanOrEqual(m.mainClientHeight + 1);
      expect(m.listBottom!, 'list pane ends inside the viewport').toBeLessThanOrEqual(m.innerHeight);
      expect(m.rowsVisible, 'fully visible Inbox rows').toBeGreaterThanOrEqual(
        size === 'compact' ? vp.compactMinRows : vp.minRows
      );
      // >=1920: list, detail reading column and a Documents/Notes column; below that, list + detail.
      expect(m.detailSideBySide, 'three-column Inbox only at >=1920px').toBe(vp.width >= 1920);
      if (vp.width >= 1920) {
        expect(m.listWidth!).toBeGreaterThanOrEqual(419);
        expect(m.listWidth!).toBeLessThanOrEqual(641);
        expect(m.readingWidth!).toBeLessThanOrEqual(901);
      }
    });
  }

  test(`Proposal Studio has no sideways scroll at ${label}`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.addInitScript(() => localStorage.setItem('tt_section', 'studio'));
    await mockApi(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Proposal Studio', level: 1 })).toBeVisible();
    await expect(page.getByTestId('studio-opportunity-list').getByText(PIPELINE[0].title).first()).toBeVisible();
    const m = await measure(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `studio-${label}.png`) });
    expect(m.docScrollWidth, 'no horizontal page scroll').toBeLessThanOrEqual(m.innerWidth);
    expect(m.docScrollHeight, 'window itself never scrolls').toBeLessThanOrEqual(m.innerHeight);
  });
  test(`Health has no sideways scroll at ${label}`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.addInitScript(() => localStorage.setItem('tt_section', 'health'));
    await mockApi(page);
    await page.goto('/');
    await expect(page.getByTestId('health-overall')).toBeVisible();
    const m = await measure(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `health-${label}.png`) });
    expect(m.docScrollWidth, 'no horizontal page scroll').toBeLessThanOrEqual(m.innerWidth);
    expect(m.docScrollHeight, 'window itself never scrolls').toBeLessThanOrEqual(m.innerHeight);
  });
  test(`Pipeline has no sideways scroll at ${label}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.addInitScript(() => localStorage.setItem('tt_section', 'pipeline'));
    await mockApi(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Pipeline' })).toBeVisible();
    await expect(page.getByText(PIPELINE[0].title).first()).toBeVisible();

    const m = await measure(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `pipeline-${label}.png`) });
    const columnWidths = await page.evaluate(() =>
      ['To Be Decided', 'Planned', 'In Progress', 'Submitted', 'Closed'].map(name => {
        const h = [...document.querySelectorAll('h2')].find(el => el.textContent?.trim() === name);
        return h?.parentElement?.parentElement?.getBoundingClientRect().width ?? 0;
      })
    );
    summary[`pipeline ${label}`] = { ...m, columnWidths };
    for (const w of columnWidths) expect(w, 'Pipeline columns stay at most ~360px').toBeLessThanOrEqual(361);

    expect(errors).toEqual([]);
    expect(m.docScrollWidth, 'no horizontal page scroll').toBeLessThanOrEqual(m.innerWidth);
    expect(m.docScrollHeight, 'window itself never scrolls').toBeLessThanOrEqual(m.innerHeight);
  });
}

test('Dark mode at 1366x768: open deadline strip and Activity popover stay inside the window', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.addInitScript(() => {
    localStorage.setItem('tt_section', 'inbox');
    localStorage.setItem('tt_inbox_view', 'list');
    localStorage.setItem('tt_theme', 'dark');
    localStorage.setItem('tt_deadline_strip_open', '1');
  });
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('[data-tender-id]').first()).toBeVisible();
  const strip = page.getByRole('region', { name: 'Closing dates, next 15 days' });
  await expect(strip).toBeVisible();

  // Day labels must not overlap: each cell's label fits inside its cell.
  const overlaps = await strip.evaluate(
    el =>
      [...el.querySelectorAll('button[aria-label$="closing"]')].filter(cell => {
        const c = cell.getBoundingClientRect();
        return [...cell.querySelectorAll('span')].some(s => {
          const r = s.getBoundingClientRect();
          return r.width > 0 && (r.left < c.left - 0.5 || r.right > c.right + 0.5);
        });
      }).length
  );
  expect(overlaps, 'runway labels stay inside their cells').toBe(0);

  await page.getByTestId('activity-status').click();
  await expect(page.getByRole('dialog', { name: 'Activity' })).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, 'dark-strip-activity-1366x768.png') });

  const m = await measure(page);
  expect(errors).toEqual([]);
  expect(m.docScrollWidth, 'no horizontal page scroll').toBeLessThanOrEqual(m.innerWidth);
  expect(m.docScrollHeight, 'no vertical page scroll').toBeLessThanOrEqual(m.innerHeight);
});

// Screenshots of the other main screens at large desktop sizes in both themes.
const OTHER_SCREENS: { section: string; ready: (page: Page) => Promise<void> }[] = [
  {
    section: 'today',
    ready: page => expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible()
  },
  { section: 'portals', ready: page => expect(page.getByTestId('portals-summary')).toBeVisible() },
  {
    section: 'settings',
    ready: page => expect(page.getByRole('tablist', { name: 'Settings and data sections' })).toBeVisible()
  }
];

for (const vp of [VIEWPORTS[2], VIEWPORTS[3]]) {
  const label = `${vp.width}x${vp.height}`;
  for (const theme of ['light', 'dark'] as const) {
    for (const s of OTHER_SCREENS) {
      test(`${s.section} (${theme}) has no sideways scroll at ${label}`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', err => errors.push(err.message));
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.addInitScript(
          ([section, t]) => {
            localStorage.setItem('tt_section', section);
            localStorage.setItem('tt_theme', t);
          },
          [s.section, theme]
        );
        await mockApi(page);
        await page.goto('/');
        await s.ready(page);
        await page.screenshot({ path: path.join(SHOT_DIR, `${s.section}-${label}-${theme}.png`) });
        const m = await measure(page);
        summary[`${s.section} ${label} ${theme}`] = { innerWidth: m.innerWidth, docScrollWidth: m.docScrollWidth };
        expect(errors).toEqual([]);
        expect(m.docScrollWidth, 'no horizontal page scroll').toBeLessThanOrEqual(m.innerWidth);
        expect(m.docScrollHeight, 'window itself never scrolls').toBeLessThanOrEqual(m.innerHeight);
      });
    }
  }
}

test('Gantt at 12 weeks fits 1366x768 with readable axis labels', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.addInitScript(() => {
    localStorage.setItem('tt_section', 'pipeline');
    localStorage.setItem('tt_gantt_weeks', '12');
  });
  await mockApi(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Gantt' }).click();
  await expect(page.getByRole('button', { name: '12 weeks' })).toHaveAttribute('aria-pressed', 'true');
  const labels = page.getByTestId('gantt-axis-label');
  await expect(labels).toHaveCount(12);
  const boxes = await labels.evaluateAll(els => els.map(e => e.getBoundingClientRect()).map(r => [r.left, r.right]));
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i][0], 'axis labels do not overlap').toBeGreaterThanOrEqual(boxes[i - 1][1] - 0.5);
  }
  await page.screenshot({ path: path.join(SHOT_DIR, 'gantt-12w-1366x768.png') });
  const m = await measure(page);
  expect(errors).toEqual([]);
  expect(m.docScrollWidth, 'no horizontal page scroll').toBeLessThanOrEqual(m.innerWidth);
});
