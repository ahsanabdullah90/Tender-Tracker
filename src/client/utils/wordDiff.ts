/** A word-by-word comparison of two short texts, for showing a suggested edit before it is applied. */
export interface DiffPart {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

const words = (text: string) => text.split(/\s+/).filter(Boolean);

export function diffWords(before: string, after: string): DiffPart[] {
  const a = words(before);
  const b = words(after);
  // common[i][j] is the length of the longest shared run of words between a from i and b from j.
  const common = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const same: string[] = [];
  const removed: string[] = [];
  const added: string[] = [];
  const parts: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], list: string[]) => {
    if (list.length) parts.push({ kind, text: list.splice(0).join(' ') });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push('removed', removed);
      push('added', added);
      same.push(a[i]);
      i++;
      j++;
      continue;
    }
    push('same', same);
    if (j >= b.length || (i < a.length && common[i + 1][j] >= common[i][j + 1])) removed.push(a[i++]);
    else added.push(b[j++]);
  }
  push('same', same);
  push('removed', removed);
  push('added', added);
  return parts;
}
