import { test, expect, type Route } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INBOX, mockApi } from './fixtures';

/*
  Saved documents rows in the tender detail: the file name, its type chip and the
  Preview PDF / Download buttons must never draw over each other, whatever the width.
  Long portal labels and type chips (e.g. BIDDING-DOCUMENT) used to spill under the
  buttons.
*/

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = path.join(here, 'screenshots');

const WITH_DOCS = {
  ...INBOX[0],
  cached_dossiers: [
    {
      label: 'BIDDING-DOCUMENT FOR SUPPLY AND INSTALLATION OF EQUIPMENT PACKAGE 1 FOR DISTRICT FACILITIES',
      localPath: 'bidding-document.pdf',
      mimeType: 'application/pdf',
      docType: 'BIDDING-DOCUMENT'
    },
    { label: 'NOTICE', localPath: 'notice.pdf', mimeType: 'application/pdf', docType: 'NOTICE' },
    { label: 'Corrigendum', localPath: 'corrigendum.pdf', mimeType: 'application/pdf' }
  ]
};

const WIDTHS = [
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 }
];

for (const vp of WIDTHS) {
  const label = `${vp.width}x${vp.height}`;
  test(`Saved documents rows do not overlap at ${label}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.setViewportSize(vp);
    await page.addInitScript(() => localStorage.setItem('tt_section', 'inbox'));
    await mockApi(page);
    await page.route('**/api/tenders**', async (route: Route) => {
      const p = new URL(route.request().url()).pathname;
      const json = (body: unknown) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (p === '/api/tenders' && route.request().method() === 'GET') {
        const status = new URL(route.request().url()).searchParams.get('status') || '';
        if (status.includes('New Opportunity')) return json([WITH_DOCS, ...INBOX.slice(1)]);
      }
      if (p === `/api/tenders/${WITH_DOCS.id}`) return json(WITH_DOCS);
      return route.fallback();
    });
    await page.goto('/');
    await page.locator(`[data-tender-id="${WITH_DOCS.id}"]`).first().click();
    const rows = page.getByTestId('dossier-file-row');
    await expect(rows).toHaveCount(3);
    await rows.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, `documents-${label}.png`) });

    const problems = await rows.evaluateAll(els =>
      els.flatMap((row, i) => {
        const link = row.querySelector('a')!;
        const linkRect = link.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        const out: string[] = [];
        // Everything inside the name link stays inside the link (truncated, not spilled).
        for (const child of link.querySelectorAll<HTMLElement>('svg, span')) {
          const r = child.getBoundingClientRect();
          if (r.width > 0 && r.right > linkRect.right + 0.5) out.push(`row ${i}: name content spills past link`);
        }
        // Each button keeps its full label and does not intersect the name link.
        for (const btn of row.querySelectorAll<HTMLElement>('button, a[download]')) {
          const r = btn.getBoundingClientRect();
          if (btn.scrollWidth > btn.clientWidth + 1) out.push(`row ${i}: "${btn.textContent}" text clipped`);
          const overlaps =
            r.left < linkRect.right - 0.5 &&
            r.right > linkRect.left + 0.5 &&
            r.top < linkRect.bottom - 0.5 &&
            r.bottom > linkRect.top + 0.5;
          if (overlaps) out.push(`row ${i}: "${btn.textContent}" overlaps the name`);
          if (r.right > rowRect.right + 0.5) out.push(`row ${i}: "${btn.textContent}" leaves the row`);
        }
        return out;
      })
    );
    expect(problems).toEqual([]);
    expect(errors).toEqual([]);
  });
}
