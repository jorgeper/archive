/** A matched character's base score. */
const HIT = 1;
/** Extra for a character that starts a word (the text's first, or one after a non-alphanumeric). */
const WORD_START = 3;
/** Extra for a character right after the previous matched one. */
const RUN = 4;

const ALNUM = /[\p{L}\p{N}]/u;

/**
 * How well `query` matches `text`: a case-insensitive subsequence, scored by the best alignment (every matched
 * character counts, word starts and consecutive runs count more), so "stop" ranks "Stop session" above letters
 * scattered through a longer label. Null when `query` is not a subsequence; 0 for an empty query.
 */
export function scoreMatch(query: string, text: string): number | null {
  const q = [...query.toLowerCase()];
  const t = [...text.toLowerCase()];
  if (q.length === 0) return 0;
  if (q.length > t.length) return null;
  const starts = t.map((_, j) => j === 0 || !ALNUM.test(t[j - 1] as string));
  // best[j]: the best score of the query so far with its last character matched at text position j (-Infinity: none).
  let best: number[] = t.map((c, j) => (c === q[0] ? HIT + (starts[j] ? WORD_START : 0) : -Infinity));
  for (let i = 1; i < q.length; i++) {
    const next: number[] = new Array<number>(t.length).fill(-Infinity);
    let bestBefore = -Infinity;
    for (let j = 0; j < t.length; j++) {
      if (t[j] === q[i]) {
        const run = j > 0 ? (best[j - 1] as number) + RUN : -Infinity;
        const from = Math.max(bestBefore, run);
        if (from > -Infinity) next[j] = from + HIT + (starts[j] ? WORD_START : 0);
      }
      bestBefore = Math.max(bestBefore, best[j] as number);
    }
    best = next;
  }
  const top = Math.max(...best);
  return top === -Infinity ? null : top;
}
