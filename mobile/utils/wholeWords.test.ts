import { assert, assertEquals } from "https://deno.land/std@0.208.0/assert/mod.ts";
import {
  hasSplitWord,
  nextWholeWordsScale,
  wholeWordsResetKey,
  WHOLE_WORDS_MIN_SCALE,
  WHOLE_WORDS_STEP,
} from "./wholeWords.ts";

const NAME = "Koramangala Flat 4B Household";

Deno.test("hasSplitWord: device case, a word of a multi-word name broken inside", () => {
  assertEquals(hasSplitWord(NAME, ["Koramangal", "a Flat 4B ", "Household"]), true);
});

Deno.test("hasSplitWord: single long word broken inside", () => {
  assertEquals(hasSplitWord("Koramangala", ["Koraman", "gala"]), true);
  assertEquals(hasSplitWord("Koramangala", ["Koramangala"]), false, "one line is never split");
});

Deno.test("hasSplitWord: clean wraps between words, with or without trailing space", () => {
  assertEquals(hasSplitWord(NAME, ["Koramangala ", "Flat 4B ", "Household"]), false);
  assertEquals(hasSplitWord(NAME, ["Koramangala", "Flat 4B", "Household"]), false, "platform dropped trailing spaces");
});

Deno.test("hasSplitWord: multiple spaces between words", () => {
  assertEquals(hasSplitWord("Flat   4B  Household", ["Flat   ", "4B  ", "Household"]), false);
  assertEquals(hasSplitWord("Flat   4B  Household", ["Flat   4B  House", "hold"]), true);
});

Deno.test("hasSplitWord: break after a hyphen, dash or slash is a clean wrap", () => {
  assertEquals(hasSplitWord("Rao-Iyer family", ["Rao-", "Iyer family"]), false);
  assertEquals(hasSplitWord("Goa—Pune trip", ["Goa—", "Pune trip"]), false);
  assertEquals(hasSplitWord("Flat/office", ["Flat/", "office"]), false);
  assertEquals(hasSplitWord("Rao-Iyer family", ["Rao-Iy", "er family"]), true);
});

Deno.test("hasSplitWord: emoji and ₹ symbols", () => {
  assertEquals(hasSplitWord("Goa 🏖️ trip", ["Goa 🏖️ ", "trip"]), false);
  assertEquals(hasSplitWord("🏖️🍕 club", ["🏖️🍕 ", "club"]), false);
  assertEquals(hasSplitWord("Rent ₹1,450 split", ["Rent ₹1,4", "50 split"]), true);
  assertEquals(hasSplitWord("Rent ₹1,450 split", ["Rent ", "₹1,450 ", "split"]), false);
});

Deno.test("hasSplitWord: lines not found in the source never count as split", () => {
  assertEquals(hasSplitWord("Koramangala", ["Koram…", "gala"]), false);
});

Deno.test("hasSplitWord: scripts without spaces may break between characters", () => {
  assertEquals(hasSplitWord("東京旅行の仲間", ["東京旅行", "の仲間"]), false);
});

Deno.test("nextWholeWordsScale: steps 10% per pass down to the floor, then settles", () => {
  assertEquals(WHOLE_WORDS_STEP, 0.1);
  assertEquals(WHOLE_WORDS_MIN_SCALE, 0.5);
  const seen: number[] = [];
  let step = { scale: 1, settled: false, atFloor: false };
  for (let i = 0; i < 20 && !step.settled; i += 1) {
    step = nextWholeWordsScale(step.scale, true);
    seen.push(step.scale);
  }
  assertEquals(seen, [0.9, 0.8, 0.7, 0.6, 0.5, 0.5]);
  assert(step.settled && step.atFloor, "a word still split at the floor is accepted, no endless loop");
});

Deno.test("nextWholeWordsScale: no split keeps the size and settles", () => {
  assertEquals(nextWholeWordsScale(1, false), { scale: 1, settled: true, atFloor: false });
  assertEquals(nextWholeWordsScale(0.7, false), { scale: 0.7, settled: true, atFloor: false });
});

Deno.test("nextWholeWordsScale: custom floor is respected", () => {
  assertEquals(nextWholeWordsScale(0.65, true, { floor: 0.6 }).scale, 0.6);
  assertEquals(nextWholeWordsScale(0.6, true, { floor: 0.6 }), { scale: 0.6, settled: true, atFloor: true });
});

Deno.test("wholeWordsResetKey: text, width or text size change resets; sub-point width jitter does not", () => {
  const base = wholeWordsResetKey(NAME, 330, 3.1);
  assertEquals(wholeWordsResetKey(NAME, 330.2, 3.1), base);
  assert(wholeWordsResetKey(NAME, 300, 3.1) !== base);
  assert(wholeWordsResetKey(NAME, 330, 2) !== base);
  assert(wholeWordsResetKey("Flat 4B", 330, 3.1) !== base);
});
