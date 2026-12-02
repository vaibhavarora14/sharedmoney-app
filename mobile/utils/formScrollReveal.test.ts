import { assertEquals } from "jsr:@std/assert@1";
import { scrollYToRevealBlock } from "./formScrollReveal.ts";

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
