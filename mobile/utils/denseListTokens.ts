/**
 * Dense list cards (#549): roomier rows, soft/elevated surfaces, no heavy dividers.
 */
export const DENSE_ROW_MIN_HEIGHT = 76;
export const DENSE_CARD_GAP = 12;
export const DENSE_CARD_RADIUS = 14;
export const DENSE_CARD_PADDING_H = 16;
export const DENSE_CARD_PADDING_V = 14;
export const DENSE_AVATAR_SIZE = 36;
export const DENSE_STACK_AVATAR_SIZE = 36;
/** ~10pt of the +N chip tucks behind the face; 1 face + chip share a 62pt column. */
export const DENSE_STACK_OVERLAP = 10;
export const DENSE_STACK_RING = 2;
export const DENSE_AVATAR_TITLE_GAP = 12;
export const DENSE_TITLE_SUBLINE_GAP = 4;
export const DENSE_TITLE_LINE_HEIGHT = 24;
export const DENSE_SUBLINE_LINE_HEIGHT = 20;
export const DENSE_SECTION_HEADER_PADDING_TOP = 24;
export const DENSE_SECTION_HEADER_PADDING_BOTTOM = 8;
export const DENSE_HOME_HEADER_LINE_GAP = 8;
export const DENSE_HOME_HEADER_BOTTOM = 20;
export const DENSE_STACK_MAX = 3;
/** One face; a +N chip overlaps it when anyone else remains. */
export const DENSE_TX_STACK_MAX = 1;

/** Always reserve 1 face + a chip slot so every title starts at the same x. */
export function denseStackReservedWidth(
  size: number,
  extraSlots: number = DENSE_TX_STACK_MAX,
): number {
  const step = size - DENSE_STACK_OVERLAP;
  return size + extraSlots * step;
}

export function denseCountChipPalette(theme: {
  dark: boolean;
  colors: {
    onSurfaceVariant: string;
    elevation?: { level4?: string };
  };
}): {
  fill: string;
  ink: string;
} {
  if (theme.dark) {
    return {
      // One step above the previous fill (level3) so the +N reads at a glance,
      // still below the card border (outlineVariant). #556
      fill: theme.colors.elevation?.level4 ?? "#3A424C",
      ink: theme.colors.onSurfaceVariant,
    };
  }
  return { fill: "#E4EAF1", ink: "#17202A" };
}

/**
 * Muted person-tint palette (blue, sand, teal, purple, blue-grey) — no red,
 * green, or pink so avatars never read as owe/receive status (#606).
 */
export const AVATAR_TONES = [
  "#DCE6FF",
  "#F3E8D2",
  "#D2EAEE",
  "#EAE1F7",
  "#D2DDE8",
] as const;

export const AVATAR_TONES_DARK = [
  "#3D4F73",
  "#645539",
  "#345763",
  "#564272",
  "#445364",
] as const;

export const AVATAR_TONE_INK = "#17202A";
export const AVATAR_TONE_INK_DARK = "#F2F4F7";

export function avatarToneFill(dark: boolean, index: number): string {
  const tones = dark ? AVATAR_TONES_DARK : AVATAR_TONES;
  return tones[index] ?? tones[0];
}

export function avatarToneInk(dark: boolean): string {
  return dark ? AVATAR_TONE_INK_DARK : AVATAR_TONE_INK;
}

/** Two letters inside the rendered circle (pass the avatar's own size). */
export function avatarInitialsFontSize(size: number): number {
  return Math.max(9, Math.round(size * 0.3));
}

/**
 * Avatar initials are sized from the circle and do not grow with the system
 * text size: at the largest sizes they overflowed the circle ("K.."). They are
 * decorative; the person's name is always shown and read next to them.
 */
export const AVATAR_INITIALS_MAX_FONT_SCALE = 1;

export function denseCardSurface(theme: {
  dark: boolean;
  colors: {
    surface: string;
    elevation?: { level2?: string };
  };
}): { backgroundColor: string; elevation: 0 | 2 } {
  if (theme.dark) {
    return {
      backgroundColor: theme.colors.elevation?.level2 ?? theme.colors.surface,
      elevation: 2,
    };
  }
  return { backgroundColor: theme.colors.surface, elevation: 0 };
}
