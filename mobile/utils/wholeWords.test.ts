import { assert, assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import {
  wholeWordsFitScale,
  wholeWordsMeasureKey,
  wholeWordsTokens,
  WHOLE_WORDS_FIT_MARGIN,
  WHOLE_WORDS_MIN_SCALE,
} from "./wholeWords.ts";

const NAME = "Koramangala Flat 4B Household";

Deno.test("wholeWordsTokens: words between any whitespace, each once", () => {
  assertEquals(wholeWordsTokens(NAME), ["Koramangala", "Flat", "4B", "Household"]);
  assertEquals(wholeWordsTokens("  Flat   4B\nFlat\tHousehold "), ["Flat", "4B", "Household"]);
  assertEquals(wholeWordsTokens("Koramangala"), ["Koramangala"]);
  assertEquals(wholeWordsTokens(""), []);
  assertEquals(wholeWordsTokens("   "), []);
});

Deno.test("wholeWordsTokens: a line may break after a hyphen, dash or slash", () => {
  assertEquals(wholeWordsTokens("Rao-Iyer family"), ["Rao-", "Iyer", "family"]);
  assertEquals(wholeWordsTokens("Goa—Pune trip"), ["Goa—", "Pune", "trip"]);
  assertEquals(wholeWordsTokens("Flat/office"), ["Flat/", "office"]);
});

Deno.test("wholeWordsTokens: emoji and ₹ amounts stay whole", () => {
  assertEquals(wholeWordsTokens("Goa 🏖️ trip"), ["Goa", "🏖️", "trip"]);
  assertEquals(wholeWordsTokens("Rent ₹1,450"), ["Rent", "₹1,450"]);
});

Deno.test("wholeWordsTokens: scripts written without spaces may break anywhere, so they are not measured", () => {
  assertEquals(wholeWordsTokens("東京旅行の仲間"), []);
  assertEquals(wholeWordsTokens("東京 trip"), ["trip"]);
});

Deno.test("wholeWordsFitScale: unknown until the width and every word are measured", () => {
  assertEquals(wholeWordsFitScale(0, [100]), null);
  assertEquals(wholeWordsFitScale(330, [100, undefined]), null);
  assertEquals(wholeWordsFitScale(330, []), 1, "nothing to keep whole");
  assertEquals(wholeWordsFitScale(0, []), 1);
});

Deno.test("wholeWordsFitScale: full size when the widest word fits", () => {
  assertEquals(wholeWordsFitScale(330, [120, 330, 80]), 1);
});

Deno.test("wholeWordsFitScale: r5 device case shrinks once, 2% under the exact ratio", () => {
  assertEquals(WHOLE_WORDS_FIT_MARGIN, 0.02);
  // "Koramangala" 400 wide in a 330 column.
  const scale = wholeWordsFitScale(330, [400, 120, 70, 330]);
  assertEquals(scale, Math.floor((330 / 400) * 0.98 * 1000) / 1000);
  assert(scale !== null && 400 * scale <= 330, "the widest word fits after the shrink");
  assert(scale !== null && 400 * scale >= 330 * 0.97, "and is not shrunk more than it must");
});

Deno.test("wholeWordsFitScale: floored at the minimum (a word may still break there)", () => {
  assertEquals(WHOLE_WORDS_MIN_SCALE, 0.5);
  assertEquals(wholeWordsFitScale(100, [400]), 0.5);
  assertEquals(wholeWordsFitScale(100, [400], { floor: 0.6 }), 0.6);
});

Deno.test("wholeWordsMeasureKey: a new text size, variant or font measures again", () => {
  const base = wholeWordsMeasureKey(3.1, "titleMedium", { fontSize: 16 });
  assertEquals(wholeWordsMeasureKey(3.1, "titleMedium", { fontSize: 16 }), base);
  assert(wholeWordsMeasureKey(2, "titleMedium", { fontSize: 16 }) !== base);
  assert(wholeWordsMeasureKey(3.1, "titleLarge", { fontSize: 16 }) !== base);
  assert(wholeWordsMeasureKey(3.1, "titleMedium", { fontSize: 18 }) !== base);
});
