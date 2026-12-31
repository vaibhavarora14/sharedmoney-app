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

/**
 * Amber for a group budget at 80 to 99% (#796): status text and bar only.
 * Not the berry "secondary", which already means "You owe".
 */
export const budgetWarningTokens = {
  light: "#8A5A00",
  dark: "#F2C46B",
} as const;
