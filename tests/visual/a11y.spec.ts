import { test, expect, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockApi, PIPELINE } from './fixtures';

/*
  Accessibility scan (axe-core, WCAG 2.x A/AA rules) of the main screens in light and dark
  themes, with the same deterministic API mocks as the resolution spec. Serious and critical
  findings fail the test; moderate and minor ones are written to screenshots/a11y-summary.json.
*/

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(here, 'screenshots');

const SCREENS: { section: string; dialog?: string; ready: (page: Page) => Promise<void> }[] = [
  {
    section: 'today',
    ready: async page => {
      await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
    }
  },
  {
    section: 'inbox',
    ready: async page => {
      await expect(page.locator('[data-tender-id]').first()).toBeVisible();
    }
  },
  {
    section: 'pipeline',
    ready: async page => {
      await expect(page.getByRole('heading', { name: 'Pipeline', level: 1 })).toBeVisible();
      await expect(page.getByTestId('pipeline-card').first()).toBeVisible();
    }
  },
  {
    section: 'pipeline',
    dialog: 'bid result',
    ready: async page => {
      await page.getByRole('button', { name: 'Record result' }).first().click();
      await expect(page.getByRole('dialog', { name: 'What was the result?' })).toBeVisible();
      await page.getByRole('button', { name: 'Lost', exact: true }).last().click();
      await page.getByLabel('Technical score (optional)').fill('520');
    }
  },
  {
    section: 'pipeline',
    dialog: 'drop reason',
    ready: async page => {
      await page
        .getByTestId('pipeline-card')
        .first()
        .getByRole('button', { name: /^Move / })
        .click();
      await page.getByRole('menuitem', { name: /Pass/ }).click();
      await expect(page.getByRole('dialog', { name: 'Pass this active bid?' })).toBeVisible();
      await page.getByRole('button', { name: 'Cannot meet eligibility' }).click();
    }
  },
  {
    section: 'studio',
    ready: async page => {
      await expect(page.getByRole('heading', { name: 'Proposal Studio', level: 1 })).toBeVisible();
      await expect(page.getByTestId('studio-opportunity-list')).toBeVisible();
    }
  },
  {
    section: 'studio',
    dialog: 'can-bid',
    ready: async page => {
      await page.getByTestId('studio-opportunity-list').getByText(PIPELINE[0].title).first().click();
      await page.getByRole('button', { name: /Can we bid/ }).click();
      await expect(page.getByText('Questions to ask the client before bidding')).toBeVisible();
      await page.getByTestId('qualify-panel').scrollIntoViewIfNeeded();
    }
  },
  {
    section: 'portals',
    ready: async page => {
      await expect(page.getByTestId('portals-summary')).toBeVisible();
    }
  },
  {
    section: 'health',
    ready: async page => {
      await expect(page.getByTestId('health-overall')).toBeVisible();
    }
  },
  {
    section: 'settings',
    ready: async page => {
      await expect(page.getByRole('tablist', { name: 'Settings and data sections' })).toBeVisible();
    }
  }
];

const summary: Record<string, unknown> = {};

test.beforeAll(() => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
});

test.afterAll(() => {
  fs.writeFileSync(path.join(OUT_DIR, 'a11y-summary.json'), JSON.stringify(summary, null, 2));
});

for (const theme of ['light', 'dark'] as const) {
  for (const screen of SCREENS) {
    const name = screen.dialog ? `${screen.section} ${screen.dialog}` : screen.section;
    test(`axe: ${name} (${theme}) has no serious or critical issues`, async ({ page }) => {
      await page.setViewportSize({ width: 1536, height: 864 });
      await page.addInitScript(
        ([section, t]) => {
          localStorage.setItem('tt_section', section);
          localStorage.setItem('tt_theme', t);
        },
        [screen.section, theme]
      );
      await mockApi(page);
      await page.goto('/');
      await screen.ready(page);
      if (screen.dialog) {
        await page.screenshot({ path: path.join(OUT_DIR, `a11y-${screen.dialog.replace(' ', '-')}-${theme}.png`) });
      }

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const blocking = results.violations.filter(v => v.impact === 'serious' || v.impact === 'critical');
      summary[`${name} ${theme}`] = results.violations.map(v => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.length,
        targets: v.nodes.slice(0, 5).map(n => n.target.join(' ')),
        html: v.nodes.slice(0, 2).map(n => n.html.slice(0, 300)),
        why: v.nodes[0]?.failureSummary?.slice(0, 400)
      }));
      expect(
        blocking.map(v => `${v.id} (${v.impact}): ${v.nodes.map(n => n.target.join(' ')).join(', ')}`),
        'serious/critical axe violations'
      ).toEqual([]);
    });
  }
}
