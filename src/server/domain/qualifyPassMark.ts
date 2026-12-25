import { plain, withoutSectionNumbers } from './qualifyText.js';
import type { PassMark } from '../../shared/qualify.js';
import type { TenderRequirement } from '../../shared/requirementTypes.js';

/** The pass mark of the technical evaluation (EX-1b). Two possible readings give none, and the page asks to check. */

const PASS_WORDS =
  /\b(pass(ing)?[- ]?(marks?|score)|qualifying\s+(technical\s+)?(marks?|score)|(minimum|min\.)\s+(technical\s+)?(qualifying|qualification|passing|required)?\s*(technical\s+)?(score|marks)|required to qualify|to (technically )?qualify)\b/i;

// The line must talk about marks or a score, so "bid security of 2% required to qualify" is not read as one.
export const isPassMarkLine = (text: string): boolean =>
  PASS_WORDS.test(text) && /\b(mark|point|scor)/i.test(text) && /\d/.test(text);

const NUMBER = '(\\d+(?:\\.\\d+)?)';
const PERCENT = '(?:%|percent\\b)';
/** Figures that are not the pass mark: a weighting, and the total the marks are out of. */
const NOT_THE_MARK = [
  new RegExp(`${NUMBER}\\s*${PERCENT}?\\s*weight(age)?`, 'g'),
  new RegExp(`weight(age|ed)?\\s*(of|is|:|=)?\\s*${NUMBER}\\s*${PERCENT}?`, 'g'),
  new RegExp(`\\btotal\\s+(technical\\s+)?(marks|points|score)\\s*(is|of|are|:|=)?\\s*${NUMBER}`, 'g'),
  new RegExp(`\\b(carries|carry|out of a total of|a total of)\\s*${NUMBER}(\\s*(marks|points))?`, 'g')
];
const OUT_OF = new RegExp(`${NUMBER}(\\s*${PERCENT})?\\s*(marks?|points?)?\\s*(out of|/)\\s*${NUMBER}`, 'g');
const FIGURE = new RegExp(`${NUMBER}(\\s*${PERCENT})?`, 'g');

/** The one mark a pass line sets, or null when it could be read in more than one way. */
function readLine(text: string, totalMarks: number): number | null {
  let line = withoutSectionNumbers(plain(text));
  for (const pattern of NOT_THE_MARK) line = line.replace(pattern, ' ');
  let otherScale = false;
  line = line.replace(OUT_OF, (_all, mark, percent, _unit, _of, scale) => {
    // "70 out of 100" on a 700-mark scheme is a different scale.
    if (totalMarks > Number(scale)) otherScale = true;
    return ` ${mark}${percent ?? ''} `;
  });
  const marks = new Set([...line.matchAll(FIGURE)].map(m => (m[2] ? (Number(m[1]) * totalMarks) / 100 : Number(m[1]))));
  if (otherScale || marks.size !== 1) return null;
  const [mark] = marks;
  // "Minimum technical score 70" on 700 marks most likely means 70%, so a small bare figure is left to be checked.
  if (!/%|percent/i.test(text) && mark < totalMarks / 2) return null;
  return mark > 0 && mark <= totalMarks ? Math.round(mark * 100) / 100 : null;
}

export interface PassMarkReading {
  pass: PassMark | null;
  /** The line to check when a pass mark is there but not plain. */
  doubt: string | null;
}

export function passMarkOf(rows: readonly Pick<TenderRequirement, 'text'>[], totalMarks: number): PassMarkReading {
  let pass: PassMark | null = null;
  if (totalMarks <= 0) return { pass, doubt: null };
  for (const { text } of rows) {
    if (!isPassMarkLine(text)) continue;
    const marks = readLine(text, totalMarks);
    if (marks === null || (pass && pass.marks !== marks)) return { pass: null, doubt: text };
    pass = { marks, from: text };
  }
  return { pass, doubt: null };
}
