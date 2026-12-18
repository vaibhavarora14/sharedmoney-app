/**
 * Row layout shared by the People rows (people_home) and the Groups list
 * direct rows (#717): the name column always keeps the width the amounts do
 * not use, the amounts sit in a column capped at half the row, and at large
 * text the amounts move below the name instead of squeezing it. Plain objects
 * so both screens' StyleSheets can use them.
 */
export const BALANCE_ROW_LAYOUT = {
  /** Name, subline and amounts (people rows add a status line below). */
  rowMain: {
    flex: 1,
    minWidth: 0,
  },
  rowBody: {
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  rowBodyStacked: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  /** Large text: the text column takes the full row width. */
  rowTextStacked: {
    alignSelf: "stretch",
  },
  rowAmounts: {
    alignItems: "flex-end",
    flexShrink: 0,
    maxWidth: "50%",
  },
  rowAmountsStacked: {
    alignItems: "flex-start",
    maxWidth: undefined,
  },
  rowAmount: {
    fontWeight: "700",
  },
} as const;
