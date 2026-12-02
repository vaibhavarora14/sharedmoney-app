/**
 * Scroll offset that shows a block (e.g. a form card) in full, with `margin`
 * above and below it. Prefers the block's bottom edge just inside the viewport
 * so content above it stays in view; a block taller than the viewport is
 * top-aligned instead so its first field stays visible.
 *
 * `viewportHeight` is the visible scroll area only. Anything covering the
 * bottom of the scroll view (sticky action bar, keyboard) must already be
 * excluded from it.
 */
export function scrollYToRevealBlock(input: {
  blockY: number;
  blockHeight: number;
  viewportHeight: number;
  margin?: number;
}): number {
  const margin = input.margin ?? 16;
  const topAligned = input.blockY - margin;
  const bottomAligned =
    input.blockY + input.blockHeight + margin - input.viewportHeight;
  return Math.max(0, Math.min(topAligned, bottomAligned));
}
