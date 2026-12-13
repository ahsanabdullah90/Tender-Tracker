/**
 * Display size preference: Compact, Default, Large or Extra large (for 4K screens).
 * Applied as data-display-size on <html>; index.css scales the root font-size
 * so every rem-based size (text, spacing, controls) grows or shrinks together.
 * Body text is 13px / 14px / 16px / 18px. Default leaves the root untouched (no visual change).
 * The choice is saved in this browser only, like the theme (theme.ts).
 */
export type DisplaySize = 'compact' | 'default' | 'large' | 'xlarge';

export const DISPLAY_SIZE_KEY = 'tt_display_size';
export const DISPLAY_SIZES: { id: DisplaySize; label: string; hint: string }[] = [
  { id: 'compact', label: 'Compact', hint: 'More rows on screen' },
  { id: 'default', label: 'Default', hint: 'Standard size' },
  { id: 'large', label: 'Large', hint: 'Easier to read' },
  { id: 'xlarge', label: 'Extra large', hint: 'For 4K screens' }
];

export function isDisplaySize(value: unknown): value is DisplaySize {
  return value === 'compact' || value === 'default' || value === 'large' || value === 'xlarge';
}

export function readDisplaySize(): DisplaySize {
  try {
    const v = localStorage.getItem(DISPLAY_SIZE_KEY);
    return isDisplaySize(v) ? v : 'default';
  } catch {
    return 'default';
  }
}

export function writeDisplaySize(size: DisplaySize): void {
  try {
    localStorage.setItem(DISPLAY_SIZE_KEY, size);
  } catch {
    // Storage can be blocked (private window). The choice then lasts for this visit only.
  }
}

export function applyDisplaySize(size: DisplaySize, root: HTMLElement = document.documentElement): void {
  if (size === 'default') root.removeAttribute('data-display-size');
  else root.setAttribute('data-display-size', size);
}

/** Saves and applies in one step (used by the Settings control). */
export function setDisplaySize(size: DisplaySize): void {
  writeDisplaySize(size);
  applyDisplaySize(size);
}
