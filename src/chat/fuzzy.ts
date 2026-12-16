/**
 * Fuzzy matching for the model list: every whitespace-separated word of the query must appear in
 * the text, either as a substring or as a subsequence ("son45" in "claude-sonnet-4-5",
 * "gpt5mini" in "gpt-5-mini"). Returns a score (higher is better) or null when it doesn't match.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const haystack = text.toLowerCase();
  let total = 0;
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const score = wordScore(word, haystack);
    if (score === null) return null;
    total += score;
  }
  return total;
}

const isBoundary = (text: string, i: number) => i === 0 || /[\s\-_/.:]/.test(text[i - 1]);

function wordScore(word: string, text: string): number | null {
  // A plain substring beats any scattered match; earlier and at a word start is better.
  const at = text.indexOf(word);
  if (at !== -1) return 1000 - Math.min(at, 200) + (isBoundary(text, at) ? 300 : 0);

  return subsequenceScore(word, text);
}

/** Furthest a matched letter may be from the previous one, unless it starts a new part. */
const MAX_GAP = 3;

/**
 * The word's letters in order, each either close to the previous match (at most MAX_GAP letters
 * skipped) or at the start of a part of the name: "son45" in "sonnet-4.5", "gpt5mini" in
 * "gpt-5-mini", but not "free" scattered over "Fable … anthropic … claude". Tries every
 * alignment (memoised) and keeps the best: consecutive letters and part starts score, gaps cost.
 */
function subsequenceScore(word: string, text: string): number | null {
  const memo = new Map<number, number | null>();
  const best = (w: number, previous: number): number | null => {
    if (w === word.length) return 0;
    const memoKey = w * (text.length + 1) + previous + 1;
    if (memo.has(memoKey)) return memo.get(memoKey)!;
    let result: number | null = null;
    for (let i = text.indexOf(word[w], previous + 1); i !== -1; i = text.indexOf(word[w], i + 1)) {
      const gap = previous < 0 ? 0 : i - previous - 1;
      const boundary = isBoundary(text, i);
      if (previous >= 0 && gap > MAX_GAP && !boundary) continue;
      const rest = best(w + 1, i);
      if (rest === null) continue;
      const here = (gap === 0 && previous >= 0 ? 15 : 0) + (boundary ? 10 : 0) - Math.min(gap, 20);
      if (result === null || here + rest > result) result = here + rest;
    }
    memo.set(memoKey, result);
    return result;
  };
  return best(0, -1);
}

/** `items` matching `query`, best first; ties keep their original order (newest first). */
export function fuzzyFilter<T>(items: readonly T[], query: string, toText: (item: T) => string): T[] {
  if (!query.trim()) return [...items];
  return items
    .map((item, index) => ({ item, index, score: fuzzyScore(query, toText(item)) }))
    .filter((r): r is { item: T; index: number; score: number } => r.score !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((r) => r.item);
}
