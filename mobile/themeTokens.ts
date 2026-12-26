/**
 * Dark-mode colors read by the contrast test. `theme.ts` applies these values.
 * Light mode stays in `theme.ts`.
 */
export const darkThemeTokens = {
  /** Stronger brand blue. Light enough for 4.5:1 links, dark enough to read as enabled. */
  primary: "#4C8DFF",
  onPrimary: "#101827",
  background: "#11171D",
  surface: "#17202A",
  /** Elevated sheets/dialogs — MD3 dark elevation level 2. */
  surfaceElevated: "#1E2A36",
} as const;

// Opt-in scales. Existing Paper variants and screen defaults stay unchanged.
export const spacing = {
  s1: 4, s2: 8, s3: 12, s4: 16, s5: 20, s6: 24, s8: 32, s10: 40,
} as const;

export const layout = {
  screenMargin: spacing.s5,
  sectionGap: spacing.s8,
  minTarget: 44,
  rowHeight: 68,
  picture: spacing.s10,
  groupRadius: 14,
} as const;

function hero(fontSize: number, lineHeight: number) {
  return { fontSize, lineHeight, fontWeight: "600" as const, fontVariant: ["tabular-nums" as const] };
}

export const typography = {
  title: { fontSize: 28, lineHeight: 34, fontWeight: "700" },
  rowTitle: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  rowDetail: { fontSize: 14, lineHeight: 20, fontWeight: "400" },
  sectionLabel: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  hero: hero(40, 48),
  groupHero: hero(34, 40),
  transactionHero: hero(48, 56),
  entryHero: hero(56, 64),
  largeEntryHero: hero(64, 72),
  button: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
} as const;
