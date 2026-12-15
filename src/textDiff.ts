const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * Smallest single-span change turning `prev` into `next`, or null when equal.
 * Never splits a surrogate pair (emoji, math letters), which Yjs would turn into U+FFFD.
 */
export const diffText = (prev: string, next: string) => {
  if (prev === next) return null;

  let from = 0;
  const minLen = Math.min(prev.length, next.length);
  while (from < minLen && prev.charCodeAt(from) === next.charCodeAt(from)) from++;
  if (from > 0 && isHighSurrogate(prev.charCodeAt(from - 1))) from--;

  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > from && endNext > from && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
    endPrev--;
    endNext--;
  }
  if (endPrev < prev.length && isLowSurrogate(prev.charCodeAt(endPrev))) {
    endPrev++;
    endNext++;
  }

  return { from, to: endPrev, insert: next.slice(from, endNext) };
};

/**
 * CodeMirror stores every line break as \n, so text compared or diffed against an editor
 * state must use \n too, or offsets shift by one per \r\n.
 */
export const normalizeLineEndings = (text: string) => (text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text);
