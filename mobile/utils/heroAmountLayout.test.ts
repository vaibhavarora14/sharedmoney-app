import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  HERO_AMOUNT_CARET_SLACK,
  HERO_AMOUNT_CHAR_WIDTH,
  HERO_AMOUNT_FONT_SIZE,
  HERO_AMOUNT_LETTER_SPACING,
  HERO_AMOUNT_MIN_WIDTH,
  HERO_AMOUNT_SYMBOL_RESERVE,
  HERO_AMOUNT_WEB_CHAR_WIDTH,
  getHeroAmountInputWidth,
  getWebHeroAmountInputWidth,
} from "./heroAmountLayout.ts";

describe("getWebHeroAmountInputWidth", () => {
  it("sizes empty/short amounts to at least the 40px minimum", () => {
    const result = getWebHeroAmountInputWidth(0, 360);
    assert.equal(result.width, 40);
    assert.equal(result.maxWidth, 360 - HERO_AMOUNT_SYMBOL_RESERVE);
  });

  it("grows with digit count until the container cap", () => {
    const short = getWebHeroAmountInputWidth(3, 600);
    assert.equal(short.width, 3 * HERO_AMOUNT_WEB_CHAR_WIDTH);

    const long = getWebHeroAmountInputWidth(40, 360);
    assert.equal(long.width, 360 - HERO_AMOUNT_SYMBOL_RESERVE);
    assert.ok(long.width < 40 * HERO_AMOUNT_WEB_CHAR_WIDTH);
  });

  it("leaves room for the currency symbol inside the container", () => {
    const { width, maxWidth } = getWebHeroAmountInputWidth(20, 320);
    assert.equal(maxWidth, 320 - HERO_AMOUNT_SYMBOL_RESERVE);
    assert.ok(
      typeof maxWidth === "number" &&
        width + HERO_AMOUNT_SYMBOL_RESERVE <= 320
    );
  });

  it("falls back to 100% maxWidth before layout measurement", () => {
    const result = getWebHeroAmountInputWidth(5, 0);
    assert.equal(result.maxWidth, "100%");
    assert.equal(result.width, 5 * HERO_AMOUNT_WEB_CHAR_WIDTH);
  });
});

describe("getHeroAmountInputWidth", () => {
  it("keeps the minimum width when empty and reserves space for the currency symbol", () => {
    const empty = getHeroAmountInputWidth(0, 358);
    assert.equal(empty.width, HERO_AMOUNT_MIN_WIDTH);
    assert.equal(empty.maxWidth, 358 - HERO_AMOUNT_SYMBOL_RESERVE);

    const oneDigit = getHeroAmountInputWidth(1, 358);
    assert.equal(oneDigit.width, HERO_AMOUNT_MIN_WIDTH);
  });

  it("sizes 3 digits ('500') to fit fontSize 45 / letterSpacing -2 glyphs plus caret slack", () => {
    assert.equal(HERO_AMOUNT_FONT_SIZE, 45);
    assert.equal(HERO_AMOUNT_LETTER_SPACING, -2);

    const twoDigits = getHeroAmountInputWidth(2, 358);
    assert.equal(
      twoDigits.width,
      2 * HERO_AMOUNT_CHAR_WIDTH + HERO_AMOUNT_CARET_SLACK
    );

    const threeDigits = getHeroAmountInputWidth(3, 358);
    assert.equal(
      threeDigits.width,
      3 * HERO_AMOUNT_CHAR_WIDTH + HERO_AMOUNT_CARET_SLACK
    );
    // Conservative upper bound for 3 digits at 45px with -2 letterSpacing + caret.
    assert.ok(threeDigits.width > 3 * 26 - 4);
    assert.ok(threeDigits.width > twoDigits.width);
  });

  it("caps long amounts to the container minus symbol reserve", () => {
    const { width, maxWidth } = getHeroAmountInputWidth(20, 320);
    assert.equal(maxWidth, 320 - HERO_AMOUNT_SYMBOL_RESERVE);
    assert.equal(width, 320 - HERO_AMOUNT_SYMBOL_RESERVE);
    assert.ok(width + HERO_AMOUNT_SYMBOL_RESERVE <= 320);
  });

  it("falls back to 100% maxWidth before layout measurement", () => {
    const result = getHeroAmountInputWidth(3, 0);
    assert.equal(result.maxWidth, "100%");
    assert.equal(
      result.width,
      3 * HERO_AMOUNT_CHAR_WIDTH + HERO_AMOUNT_CARET_SLACK
    );
  });

  it("scales width for larger accessibility fontScale within the container cap", () => {
    const scaled = getHeroAmountInputWidth(3, 358, 1.5);
    assert.ok(
      scaled.width > 3 * HERO_AMOUNT_CHAR_WIDTH + HERO_AMOUNT_CARET_SLACK
    );
    assert.equal(
      scaled.maxWidth,
      358 - Math.ceil(HERO_AMOUNT_SYMBOL_RESERVE * 1.5)
    );
    assert.ok(typeof scaled.maxWidth === "number" && scaled.width <= scaled.maxWidth);
  });
});
