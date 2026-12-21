/**
 * Visible subline of a Direct row in the Groups list (#744). The row reads
 * "<direction> · <activity> · <time>" on one line, and at 320 px a long
 * activity used to be tail-cut to "You e…". This picks what fits instead:
 *
 * 1. the short activity in full ("You're owed · You edited · now");
 * 2. the activity shortened, only while at least {@link MIN_ACTIVITY_CHARS}
 *    of it still show ("You're owed · Dinner at the… · 2d");
 * 3. no activity ("You're owed · now"), then the direction alone.
 *
 * The direction always leads. Widths are estimates from the row's fixed parts
 * (dense card tokens) and average glyph widths; the Text keeps its one-line
 * tail ellipsis as a backstop. The accessibility label keeps the full text.
 */
import {
  DENSE_AVATAR_SIZE,
  DENSE_AVATAR_TITLE_GAP,
  DENSE_CARD_PADDING_H,
} from "./denseListTokens";

export const DIRECT_SUBLINE_SEPARATOR = " · ";
/** Fewer activity characters than this carry no meaning: drop the activity. */
export const MIN_ACTIVITY_CHARS = 12;
/** Screen padding around the Groups list (GroupsListScreen scrollContent). */
const LIST_PADDING_H = 16;
/** Gap between the text column and the amount (BALANCE_ROW_LAYOUT.rowBody). */
const TEXT_AMOUNT_GAP = 8;
/** Average glyph widths at font scale 1: bodySmall (12 px) and bold titleSmall (14 px). */
const SUBLINE_CHAR_PX = 6.5;
const AMOUNT_CHAR_PX = 8.5;

export type DirectActivityPieces = { what: string | null; when: string | null };

/**
 * Pieces from a full subtitle ("Dinner · 2d"), for rows without the short
 * form: the time is the part after the last separator.
 */
export function splitDirectActivity(subtitle: string | null | undefined): DirectActivityPieces | null {
  const text = subtitle?.trim();
  if (!text) return null;
  const at = text.lastIndexOf(DIRECT_SUBLINE_SEPARATOR);
  if (at <= 0) return { what: text, when: null };
  return {
    what: text.slice(0, at).trim() || null,
    when: text.slice(at + DIRECT_SUBLINE_SEPARATOR.length).trim() || null,
  };
}

/**
 * About how many subline characters fit on one line of a Direct row.
 * `stacked`: large text, where the amount sits below the name.
 */
export function directSublineMaxChars(input: {
  rowWidth: number;
  fontScale: number;
  amountText: string;
  stacked: boolean;
}): number {
  const scale = input.fontScale > 0 ? input.fontScale : 1;
  const amount = input.stacked || !input.amountText
    ? 0
    : input.amountText.length * AMOUNT_CHAR_PX * scale + TEXT_AMOUNT_GAP;
  const text = input.rowWidth
    - LIST_PADDING_H * 2
    - DENSE_CARD_PADDING_H * 2
    - DENSE_AVATAR_SIZE
    - DENSE_AVATAR_TITLE_GAP
    - amount;
  return Math.max(0, Math.floor(text / (SUBLINE_CHAR_PX * scale)));
}

export function fitDirectRowSubline(input: {
  direction: string;
  what: string | null;
  when: string | null;
  maxChars: number;
}): string {
  const sep = DIRECT_SUBLINE_SEPARATOR;
  const { direction, maxChars } = input;
  const what = input.what?.trim() || null;
  const when = input.when?.trim() || null;
  const tail = when ? `${sep}${when}` : "";
  if (what) {
    const full = `${direction}${sep}${what}${tail}`;
    if (full.length <= maxChars) return full;
    // Room for the activity, keeping one character for the ellipsis.
    const room = maxChars - direction.length - sep.length - tail.length - 1;
    if (room >= MIN_ACTIVITY_CHARS) {
      // Prefer ending at a word when that still leaves enough to read.
      const cut = what.slice(0, room + 1);
      const space = cut.lastIndexOf(" ");
      const kept = space >= MIN_ACTIVITY_CHARS ? cut.slice(0, space) : what.slice(0, room);
      return `${direction}${sep}${kept.trimEnd()}…${tail}`;
    }
  }
  if (when && `${direction}${tail}`.length <= maxChars) return `${direction}${tail}`;
  return direction;
}
