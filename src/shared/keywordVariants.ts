/**
 * Common tender spellings that wanted words match as if they were the same word (docs/13 MATCH-9).
 * Ignore words never use this table: they stay exact, so loosening wanted words never widens an exclusion.
 * Each entry maps the spellings found in tender notices to one canonical form.
 */
export const KEYWORD_VARIANTS: ReadonlyArray<{ canonical: string; spellings: string[]; pattern: RegExp }> = [
  { canonical: 'upgrade', spellings: ['upgradation', 'upgrading'], pattern: /\bupgrad(?:ation|ing)\b/giu },
  {
    canonical: 'solarization',
    spellings: ['solarisation', 'solarize', 'solarise', 'solariazation', 'solaraization'],
    pattern: /\bsolar(?:i|ia|ai)[sz](?:ation|e|ed)\b/giu
  },
  { canonical: 'construction', spellings: ['const.', 'constt.'], pattern: /\bconst{1,2}\.(?=\s|$)/giu },
  { canonical: 'maintenance', spellings: ['maintainance', 'maintanance'], pattern: /\bmaint[ae]i?n[ae]nce\b/giu },
  {
    canonical: 'm&r',
    spellings: ['M & R', 'M/R', 'maintenance and repair', 'maintenance & repair'],
    pattern: /\b(?:m\s*[&/]\s*r|maintenance\s+(?:and|&)\s+repairs?)(?![\p{L}\p{N}])/giu
  },
  { canonical: 'rehabilitation', spellings: ['rehab'], pattern: /\brehab\b/giu },
  { canonical: 'photovoltaic', spellings: ['photo voltaic', 'photo-voltaic'], pattern: /\bphoto[\s-]voltaic\b/giu },
  { canonical: 'e-learning', spellings: ['elearning', 'e learning'], pattern: /\be[\s-]?learning\b/giu }
];

/**
 * Lower-cases and maps the spellings in the table to their canonical form. A wanted word is
 * rewritten (`upgradation` -> `upgrade`); tender text keeps each spelling and gains the canonical
 * form beside it (`upgradation upgrade`), so "maintenance" still finds "maintenance and repair".
 */
export function canonicalizeSpelling(text: string, mode: 'word' | 'text' = 'word'): string {
  let out = String(text || '').toLowerCase();
  for (const v of KEYWORD_VARIANTS) {
    out = out.replace(v.pattern, match => (mode === 'text' ? `${match} ${v.canonical}` : v.canonical));
  }
  return out;
}

/** Other spellings a wanted word also matches, for the Keywords page ("upgrade" -> upgradation, upgrading). */
export function variantsOf(word: string): string[] {
  const canon = canonicalizeSpelling(word).trim();
  const out: string[] = [];
  for (const v of KEYWORD_VARIANTS) {
    if (canon.includes(v.canonical)) {
      for (const s of [v.canonical, ...v.spellings]) {
        const form = canon.replace(v.canonical, s.toLowerCase());
        if (form !== word.trim().toLowerCase() && !out.includes(form)) out.push(form);
      }
    }
  }
  return out;
}
