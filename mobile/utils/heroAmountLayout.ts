/** Hero amount typography values mirrored from TransactionFormScreen. */
export const HERO_AMOUNT_FONT_SIZE = 45;
export const HERO_AMOUNT_LETTER_SPACING = -2;

/** Minimum width for the hero amount input so the placeholder "0" stays visible. */
export const HERO_AMOUNT_MIN_WIDTH = 40;

/** Reserve space for the currency symbol beside the hero amount. */
export const HERO_AMOUNT_SYMBOL_RESERVE = 64;

/** Conservative glyph advance width for hero amount digits at fontSize 45 / letterSpacing -2. */
export const HERO_AMOUNT_CHAR_WIDTH = 28;

/** Approximate glyph width for the hero amount at fontSize 45 / letterSpacing -2. */
export const HERO_AMOUNT_WEB_CHAR_WIDTH = HERO_AMOUNT_CHAR_WIDTH;

/** Extra slack for the caret and native text rect padding so digits do not scroll or clip. */
export const HERO_AMOUNT_CARET_SLACK = 8;

function computeHeroAmountInputWidth(
  amountLength: number,
  containerWidth: number,
  options?: {
    fontScale?: number;
    caretSlack?: number;
    treatEmptyAsSingleChar?: boolean;
  }
): { width: number; maxWidth: number | "100%" } {
  const scale =
    typeof options?.fontScale === "number" &&
    Number.isFinite(options.fontScale) &&
    options.fontScale > 1
      ? options.fontScale
      : 1;
  const caretSlack = options?.caretSlack ?? HERO_AMOUNT_CARET_SLACK;
  const minWidth = Math.ceil(HERO_AMOUNT_MIN_WIDTH * scale);
  const symbolReserve = Math.ceil(HERO_AMOUNT_SYMBOL_RESERVE * scale);
  const maxWidth =
    Number.isFinite(containerWidth) && containerWidth > 0
      ? Math.max(containerWidth - symbolReserve, HERO_AMOUNT_MIN_WIDTH)
      : ("100%" as const);

  const length = Number.isFinite(amountLength)
    ? Math.max(0, Math.floor(amountLength))
    : 0;
  const effectiveLength =
    length > 0 ? length : options?.treatEmptyAsSingleChar ? 1 : 0;
  const rawContentWidth =
    effectiveLength > 0
      ? Math.ceil(effectiveLength * HERO_AMOUNT_CHAR_WIDTH * scale) +
        Math.ceil(caretSlack * scale)
      : minWidth;
  const contentWidth = Math.max(rawContentWidth, minWidth);
  const width =
    typeof maxWidth === "number"
      ? Math.min(contentWidth, maxWidth)
      : contentWidth;

  return { width, maxWidth };
}

/**
 * Compute content-sized width and container cap for the hero amount TextInput.
 * Gives native and web an explicit width with caret slack so short amounts like
 * "500" paint in full without scrolling or clipping, while capping long amounts
 * so the currency symbol remains visible.
 */
export function getHeroAmountInputWidth(
  amountLength: number,
  containerWidth: number,
  fontScale = 1
): { width: number; maxWidth: number | "100%" } {
  return computeHeroAmountInputWidth(amountLength, containerWidth, {
    fontScale,
    caretSlack: HERO_AMOUNT_CARET_SLACK,
  });
}

/**
 * Compute web-only width for the hero amount TextInput.
 * Caps content-sized width so the default browser ~20ch input sizing cannot overflow.
 */
export function getWebHeroAmountInputWidth(
  amountLength: number,
  containerWidth: number
): { width: number; maxWidth: number | "100%" } {
  return computeHeroAmountInputWidth(amountLength, containerWidth, {
    caretSlack: 0,
    treatEmptyAsSingleChar: true,
  });
}
