import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fs from 'fs';
import path from 'path';
import {
  DISPLAY_SIZE_KEY,
  applyDisplaySize,
  isDisplaySize,
  readDisplaySize,
  setDisplaySize,
  writeDisplaySize
} from '../../src/client/displaySize.js';
import { AppearanceSection } from '../../src/client/components/sources/AppearanceSection.js';

const css = fs.readFileSync(path.resolve(__dirname, '../../src/client/index.css'), 'utf8');

describe('Display size preference', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-display-size');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.removeAttribute('data-display-size');
  });

  it('declares a compact: variant keyed to data-display-size, which Inbox rows use for one-line titles', () => {
    expect(css).toMatch(/@custom-variant compact \(&:where\(\[data-display-size='compact'\]/);
    const row = fs.readFileSync(path.resolve(__dirname, '../../src/client/components/inbox/TenderRow.tsx'), 'utf8');
    expect(row).toContain('compact:line-clamp-1');
    expect(row).toContain('compact:py-1.5');
  });

  it('defaults to "default" and validates stored values', () => {
    expect(readDisplaySize()).toBe('default');
    localStorage.setItem(DISPLAY_SIZE_KEY, 'large');
    expect(readDisplaySize()).toBe('large');
    localStorage.setItem(DISPLAY_SIZE_KEY, 'huge');
    expect(readDisplaySize()).toBe('default');
    expect(isDisplaySize('compact')).toBe(true);
    expect(isDisplaySize(42)).toBe(false);
  });

  it('survives blocked storage on read and write', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(readDisplaySize()).toBe('default');
    expect(() => writeDisplaySize('large')).not.toThrow();
  });

  it('applies the size on <html> and clears it for Default', () => {
    applyDisplaySize('compact');
    expect(document.documentElement).toHaveAttribute('data-display-size', 'compact');
    applyDisplaySize('default');
    expect(document.documentElement).not.toHaveAttribute('data-display-size');
    setDisplaySize('large');
    expect(document.documentElement).toHaveAttribute('data-display-size', 'large');
    expect(localStorage.getItem(DISPLAY_SIZE_KEY)).toBe('large');
  });

  it('Settings → Appearance switches, applies and saves the size', async () => {
    const user = userEvent.setup();
    render(<AppearanceSection />);
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeInTheDocument();
    const group = screen.getByRole('group', { name: 'Display size' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Default' })).toBeChecked();

    await user.click(screen.getByRole('radio', { name: 'Large' }));
    expect(screen.getByRole('radio', { name: 'Large' })).toBeChecked();
    expect(document.documentElement).toHaveAttribute('data-display-size', 'large');
    expect(localStorage.getItem(DISPLAY_SIZE_KEY)).toBe('large');

    await user.click(screen.getByRole('radio', { name: 'Extra large' }));
    expect(document.documentElement).toHaveAttribute('data-display-size', 'xlarge');

    await user.click(screen.getByRole('radio', { name: 'Default' }));
    expect(document.documentElement).not.toHaveAttribute('data-display-size');
  });

  describe('CSS scale', () => {
    const pct = (size: string) => {
      const m = css.match(new RegExp(`html\\[data-display-size='${size}'\\]\\s*\\{\\s*font-size:\\s*([\\d.]+)%`));
      return m ? Number(m[1]) / 100 : NaN;
    };
    const rootPx = {
      compact: 16 * pct('compact'),
      default: 16,
      large: 16 * pct('large'),
      xlarge: 16 * pct('xlarge')
    };

    it('sizes body text in rem so it maps to 13 / 14 / 16 / 18px', () => {
      expect(css).toMatch(/body\s*\{[^}]*font-size:\s*0\.875rem/);
      expect(rootPx.compact * 0.875).toBeCloseTo(13, 1);
      expect(rootPx.default * 0.875).toBeCloseTo(14, 5);
      expect(rootPx.large * 0.875).toBeCloseTo(16, 1);
      expect(rootPx.xlarge * 0.875).toBeCloseTo(18, 1);
    });

    it('never renders the smallest text below 11px, even at Compact', () => {
      expect(css).toMatch(/--text-2xs:\s*max\(11px,\s*0\.6875rem\)/);
      const smallest = (root: number) => Math.max(11, root * 0.6875);
      expect(smallest(rootPx.compact)).toBeGreaterThanOrEqual(11);
      // text-xs (0.75rem) is the next size up.
      expect(rootPx.compact * 0.75).toBeGreaterThanOrEqual(11);
    });

    it('leaves no fixed-pixel text sizes in client components', () => {
      const walk = (dir: string): string[] =>
        fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
          const full = path.join(dir, e.name);
          return e.isDirectory() ? walk(full) : /\.tsx?$/.test(full) ? [full] : [];
        });
      const offenders = walk(path.resolve(__dirname, '../../src/client')).filter(file =>
        /text-\[\d+px\]/.test(fs.readFileSync(file, 'utf8'))
      );
      expect(offenders).toEqual([]);
    });
  });
});
