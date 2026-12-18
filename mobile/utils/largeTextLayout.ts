/**
 * One text size (fontScale) from which the shell switches to its large-text
 * layouts: the header title gets its own row (ShellHeader), the floating nav
 * caps its labels, and group cards stack (avatar row, name, amount below).
 * iOS xLarge (1.12) and Android Large (1.15) stay on the default layouts.
 */
export const LARGE_TEXT_LAYOUT_MIN_FONT_SCALE = 1.3;

export function usesLargeTextLayout(fontScale: number): boolean {
  return fontScale >= LARGE_TEXT_LAYOUT_MIN_FONT_SCALE;
}
