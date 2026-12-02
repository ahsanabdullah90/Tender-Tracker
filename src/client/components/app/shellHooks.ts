import { useEffect, useState } from 'react';
import {
  ThemePref,
  readThemePref,
  writeThemePref,
  systemPrefersDark,
  resolveDark,
  applyDarkClass,
  onSystemThemeChange
} from '../../theme';

/** Theme: System (default), Light or Dark. System follows the computer and updates live. */
export function useThemePreference() {
  const [themePref, setThemePref] = useState<ThemePref>(readThemePref);
  const [systemDark, setSystemDark] = useState<boolean>(systemPrefersDark);
  const isDark = resolveDark(themePref, systemDark);

  useEffect(() => onSystemThemeChange(() => setSystemDark(systemPrefersDark())), []);

  useEffect(() => {
    applyDarkClass(isDark);
  }, [isDark]);

  const changeThemePref = (pref: ThemePref) => {
    writeThemePref(pref);
    setThemePref(pref);
  };

  return { themePref, changeThemePref };
}

/** Ctrl+K (Cmd+K on a Mac) opens the command palette from anywhere, including inside a text box. */
export function useCommandPaletteShortcut() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      setPaletteOpen(prev => {
        if (prev) return false;
        // Another dialog is open: leave it in charge rather than stacking the palette on top.
        return !document.querySelector('[role="dialog"][aria-modal="true"]');
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return { paletteOpen, closePalette: () => setPaletteOpen(false) };
}
