import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/*
  UI-5: proves text/background token pairs in src/client/index.css meet WCAG AA
  (4.5:1 for normal text) in both the light (:root) and dark (:root.dark) themes.
  Reads the real CSS so a palette edit that breaks contrast fails here.
*/

const css = fs.readFileSync(path.resolve(__dirname, '../../src/client/index.css'), 'utf8');

function readBlock(selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`Block ${selector} not found in index.css`);
  const vars: Record<string, string> = {};
  for (const m of match[1].matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) vars[m[1]] = m[2];
  return vars;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const light = readBlock(':root');
const dark = { ...light, ...readBlock(':root.dark') };

/** [text token, background token] pairs that the UI actually renders. */
const PAIRS: [string, string][] = [
  // Text on solid status fills (TrackQuickFilters, KpiHeader banners, hover states).
  ['danger-ink', 'danger'],
  ['warn-ink', 'warn'],
  ['ok-ink', 'ok'],
  ['accent-ink', 'accent'],
  // Status text on surfaces (PortalsTab notices, chips, banners).
  ['warn', 'surface'],
  ['danger', 'surface'],
  ['ok', 'surface'],
  ['warn', 'warn-soft'],
  ['danger', 'danger-soft'],
  ['ok', 'ok-soft'],
  ['ink', 'surface'],
  ['ink-muted', 'surface']
];

describe('design token contrast (UI-5, WCAG AA)', () => {
  it('defines the status ink tokens in both themes and registers them in @theme', () => {
    for (const token of ['danger-ink', 'warn-ink', 'ok-ink']) {
      expect(light[token]).toMatch(/^#/);
      expect(readBlock(':root.dark')[token]).toMatch(/^#/);
      expect(css).toContain(`--color-${token}: var(--${token});`);
    }
  });

  for (const [themeName, vars] of [
    ['light', light],
    ['dark', dark]
  ] as const) {
    for (const [fg, bg] of PAIRS) {
      it(`${themeName}: ${fg} on ${bg} is at least 4.5:1`, () => {
        expect(contrastRatio(vars[fg], vars[bg])).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it('no component uses hard-coded white or amber text on status colours', () => {
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const full = path.join(dir, e.name);
        return e.isDirectory() ? walk(full) : full.endsWith('.tsx') ? [full] : [];
      });
    const offenders = walk(path.resolve(__dirname, '../../src/client')).filter(file =>
      /\btext-white\b|\btext-amber-\d+/.test(fs.readFileSync(file, 'utf8'))
    );
    expect(offenders).toEqual([]);
  });
});
