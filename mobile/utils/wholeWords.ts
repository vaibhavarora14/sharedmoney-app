// Pure helpers for WholeWordsText: detect a line break inside a word from the
// laid-out lines (onTextLayout) and decide the next font scale.

/** Each shrink pass takes 10% of the user-scaled size off. */
export const WHOLE_WORDS_STEP = 0.1;
/** Never smaller than half the user-scaled size; at the floor a word may still break. */
export const WHOLE_WORDS_MIN_SCALE = 0.5;

const SPACE = /\s/u;
/** Characters a line may legitimately break after inside a run of letters. */
const BREAK_AFTER = /[-‐-―/]/u;
/** Scripts written without spaces (CJK, kana, Thai): any break between them is fine. */
const NO_SPACE_SCRIPT = /[฀-๿぀-ヿ㐀-鿿가-힯豈-﫿]/u;

/**
 * True when the text was broken inside a word: some line ends where the
 * source has no whitespace (or hyphen/dash/slash) on either side of the break.
 * Lines are located in the source in order, so trailing whitespace that a
 * platform includes or drops in a line's text does not matter. Lines that
 * can't be found in the source (ellipsis, transformed text) return false:
 * only a break we can prove is inside a word counts.
 */
export function hasSplitWord(source: string, lines: readonly string[]): boolean {
  if (lines.length < 2) return false;
  let cursor = 0;
  for (let i = 0; i < lines.length - 1; i += 1) {
    const piece = lines[i].trim();
    if (!piece) continue;
    const at = source.indexOf(piece, cursor);
    if (at < 0) return false;
    const end = at + piece.length;
    cursor = end;
    const before = source[end - 1];
    // Next code point after the break (keeps surrogate pairs such as emoji whole).
    const after = String.fromCodePoint(source.codePointAt(end) ?? 32);
    if (end >= source.length || SPACE.test(after)) continue;
    if (BREAK_AFTER.test(before)) continue;
    if (NO_SPACE_SCRIPT.test(before) || NO_SPACE_SCRIPT.test(after)) continue;
    return true;
  }
  return false;
}

export interface WholeWordsStep {
  /** Font scale to render next (1 = the user's text size). */
  scale: number;
  /** No further pass: words are whole, or the floor is reached. */
  settled: boolean;
  /** Settled at the floor with a word still split. */
  atFloor: boolean;
}

/**
 * Next shrink step after a layout at `scale`. Strictly decreasing until the
 * floor, so it ends after at most (1 - floor) / step + 1 passes.
 */
export function nextWholeWordsScale(
  scale: number,
  split: boolean,
  { step = WHOLE_WORDS_STEP, floor = WHOLE_WORDS_MIN_SCALE }: { step?: number; floor?: number } = {},
): WholeWordsStep {
  if (!split) return { scale, settled: true, atFloor: false };
  if (scale <= floor + 1e-6) return { scale: floor, settled: true, atFloor: true };
  const next = Math.max(floor, Math.round((scale - step) * 1000) / 1000);
  return { scale: next, settled: false, atFloor: false };
}

/** Any change of text, width or the user's text size starts again at full size. */
export function wholeWordsResetKey(text: string, width: number, fontScale: number): string {
  return `${Math.round(width)}|${fontScale}|${text}`;
}
