import { assertEquals } from "jsr:@std/assert@1";
import { keyboardLift } from "./addMemberSheetLayout.ts";
import {
  getStickyBarScrollInset,
  getStickyBarScrollViewportHeight,
  scrollYToRevealBlock,
} from "./formScrollReveal.ts";

Deno.test("scrollYToRevealBlock puts a block that fits just above the viewport bottom", () => {
  // Card 300..500 in a 300px viewport: bottom edge + 16 lands at the viewport bottom.
  assertEquals(
    scrollYToRevealBlock({ blockY: 300, blockHeight: 200, viewportHeight: 300 }),
    216,
  );
});

Deno.test("scrollYToRevealBlock does not scroll past the top of the content", () => {
  assertEquals(
    scrollYToRevealBlock({ blockY: 100, blockHeight: 120, viewportHeight: 600 }),
    0,
  );
});

Deno.test("scrollYToRevealBlock top-aligns a block taller than the viewport", () => {
  assertEquals(
    scrollYToRevealBlock({ blockY: 300, blockHeight: 400, viewportHeight: 250 }),
    284,
  );
});

Deno.test("scrollYToRevealBlock honours a custom margin", () => {
  assertEquals(
    scrollYToRevealBlock({ blockY: 300, blockHeight: 200, viewportHeight: 300, margin: 0 }),
    200,
  );
});

Deno.test("getStickyBarScrollInset adds clearance above the overlay bar", () => {
  assertEquals(getStickyBarScrollInset(84), 100);
  assertEquals(getStickyBarScrollInset(0), 16);
  assertEquals(getStickyBarScrollInset(84, 24), 108);
});

Deno.test("getStickyBarScrollViewportHeight subtracts the sticky bar height and clamps at 0", () => {
  assertEquals(getStickyBarScrollViewportHeight(393, 84), 309);
  assertEquals(getStickyBarScrollViewportHeight(60, 84), 0);
});

Deno.test("lifted sticky bar sits above the keyboard while Next keeps the card above the bar", () => {
  const windowHeight = 852;
  const headerBottom = 123;
  const keyboardHeight = 336;
  const barHeight = 84;

  const lift = keyboardLift({
    windowHeight,
    restingWindowHeight: windowHeight,
    keyboardHeight,
    keyboardScreenY: windowHeight - keyboardHeight,
  });
  assertEquals(lift, keyboardHeight);

  // Bar uses `bottom: lift` inside keyboardView, placing its bottom edge on the keyboard top.
  const barBottomScreenY = windowHeight - lift;
  const barTopScreenY = barBottomScreenY - barHeight;
  assertEquals(barBottomScreenY, windowHeight - keyboardHeight);

  // ScrollView shrinks by keyboardView's `paddingBottom: lift`.
  const scrollViewportHeight = windowHeight - headerBottom - lift;
  const visibleViewportHeight = getStickyBarScrollViewportHeight(
    scrollViewportHeight,
    barHeight,
  );
  assertEquals(visibleViewportHeight, barTopScreenY - headerBottom);

  // Next scrolls the details card so its bottom + 16px margin clears the lifted Save bar.
  const card = { y: 260, height: 220 };
  const scrollY = scrollYToRevealBlock({
    blockY: card.y,
    blockHeight: card.height,
    viewportHeight: visibleViewportHeight,
  });
  const cardBottomScreenY = headerBottom + (card.y + card.height - scrollY);
  assertEquals(cardBottomScreenY, barTopScreenY - 16);
  assertEquals(getStickyBarScrollInset(barHeight), 100);
});
