import type { MarkingBand } from './requirementTypes.js';

/** Marking bands as the operator types them, one per line: "5-10 = 3", "10+ = 5", "under 5 = 1". */

const N = '(\\d[\\d,]*(?:\\.\\d+)?)';
const num = (s: string): number => Number(s.replace(/,/g, ''));

function bandOf(range: string, points: number): MarkingBand | null {
  let found: RegExpMatchArray | null;
  if ((found = range.match(new RegExp(`^${N}\\s*(?:-|to)\\s*${N}$`, 'i')))) {
    return { min: num(found[1]), max: num(found[2]), points };
  }
  if ((found = range.match(new RegExp(`^(?:${N}\\s*(?:\\+|or more|and above)|(?:over|above)\\s*${N})$`, 'i')))) {
    return { min: num(found[1] ?? found[2]), max: null, points };
  }
  if ((found = range.match(new RegExp(`^(?:under|below|up to|less than)\\s*${N}$`, 'i')))) {
    return { min: null, max: num(found[1]), points };
  }
  if ((found = range.match(new RegExp(`^${N}$`)))) return { min: num(found[1]), max: num(found[1]), points };
  return null;
}

/** Lines that do not read are returned as errors, so nothing is dropped without saying so. */
export function parseBandLines(text: string): { bands: MarkingBand[]; errors: string[] } {
  const bands: MarkingBand[] = [];
  const errors: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(.*?)\s*(?:=|:)\s*(\d+(?:\.\d+)?)\s*(?:marks?|points?)?$/i);
    const band = m ? bandOf(m[1].trim(), Number(m[2])) : null;
    if (band && (band.min == null || band.max == null || band.min <= band.max)) bands.push(band);
    else errors.push(line);
  }
  return { bands, errors };
}

export function formatBandLines(bands: readonly MarkingBand[]): string {
  return bands
    .map(b => {
      let range = `${b.min}-${b.max}`;
      if (b.min == null) range = `under ${b.max}`;
      else if (b.max == null) range = `${b.min}+`;
      else if (b.min === b.max) range = `${b.min}`;
      return `${range} = ${b.points}`;
    })
    .join('\n');
}
