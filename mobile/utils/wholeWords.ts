// Pure helpers for WholeWordsText: which pieces of a text must stay whole on
// one line, and the font scale at which the widest of them fits the width.

/** Never smaller than half the user-scaled size; at the floor a word may still break. */
export const WHOLE_WORDS_MIN_SCALE = 0.5;
/** Shrink 2% further than the exact ratio, to absorb pixel rounding and hinting. */
export const WHOLE_WORDS_FIT_MARGIN = 0.02;

/** Characters a line may legitimately break after inside a run of letters. */
const BREAK_AFTER = /[-‐-―/]/u;
/** Scripts written without spaces (CJK, kana, Thai): lines may break between any two characters. */
const NO_SPACE_SCRIPT = /[฀-๿぀-ヿ㐀-鿿가-힯豈-﫿]/u;

/**
 * The distinct pieces of `text` that must never break across lines: the
 * words between whitespace, split again after a hyphen, dash or slash (a line
 * may break there). Pieces in scripts written without spaces are left out,
 * since a line may break between their characters.
 */
export function wholeWordsTokens(text: string): string[] {
  const out = new Set<string>();
  for (const word of text.split(/\s+/u)) {
    let piece = "";
    for (const char of word) {
      piece += char;
      if (BREAK_AFTER.test(char)) {
        if (!NO_SPACE_SCRIPT.test(piece)) out.add(piece);
        piece = "";
      }
    }
    if (piece && !NO_SPACE_SCRIPT.test(piece)) out.add(piece);
  }
  return [...out];
}

/**
 * Font scale (1 = the user's text size) at which every piece fits on one line:
 * min(1, available / widest), less the margin, floored at `floor` and rounded
 * down to 0.001. `null` while the available width or any piece's width is not
 * known yet. Piece widths are measured at scale 1; text width is proportional
 * to font size (WholeWordsText scales letter spacing with it).
 */
export function wholeWordsFitScale(
  available: number,
  widths: ReadonlyArray<number | undefined>,
  { floor = WHOLE_WORDS_MIN_SCALE, margin = WHOLE_WORDS_FIT_MARGIN }: { floor?: number; margin?: number } = {},
): number | null {
  if (widths.length === 0) return 1;
  if (!(available > 0)) return null;
  let widest = 0;
  for (const width of widths) {
    if (width === undefined || !Number.isFinite(width)) return null;
    widest = Math.max(widest, width);
  }
  if (widest <= available) return 1;
  const scale = Math.floor((available / widest) * (1 - margin) * 1000) / 1000;
  return Math.max(floor, Math.min(1, scale));
}

/** Measurements belong to one font setup: a new text size, variant or font style measures again. */
export function wholeWordsMeasureKey(fontScale: number, variant: string | undefined, fontStyle: object): string {
  return `${fontScale}|${variant ?? ""}|${JSON.stringify(fontStyle)}`;
}
