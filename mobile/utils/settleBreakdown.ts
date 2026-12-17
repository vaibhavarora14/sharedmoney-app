import type { ConvertedPart } from "./currencyMerge";
import { formatShareCurrency } from "./settleShareMessage";

/** Real minus sign (U+2212), as used by the Quick settle rows. */
export const BREAKDOWN_MINUS = "−";

const MATERIAL = 0.01;

/**
 * The "from …" text under the Settle tab and Quick settle converted amount.
 * Display only: the converted amount itself is computed elsewhere.
 *
 * Each part is signed relative to the headline direction, so a person who
 * owes you ₹2,000 while you owe them $40 reads "₹2,000 − $40", not "+".
 * Parts in the headline direction come first (the total always has at least
 * one), so the line never starts with a minus. Amounts use the Quick settle
 * row format: no ".00" on whole amounts, real decimals kept.
 */
export function formatSettleBreakdown(
  parts: readonly Pick<ConvertedPart, "currency" | "original">[],
  headlineAmount: number,
): string {
  const visible = parts.filter((part) => Math.abs(part.original) >= MATERIAL);
  if (visible.length === 0) return "";
  const direction = headlineAmount < 0 ? -1 : 1;
  const agrees = (part: { original: number }) => Math.sign(part.original) === direction;
  const ordered = [...visible.filter(agrees), ...visible.filter((part) => !agrees(part))];
  return ordered
    .map((part, index) => {
      const money = formatShareCurrency(Math.abs(part.original), part.currency);
      const sign = agrees(part) ? "+" : BREAKDOWN_MINUS;
      if (index === 0) return agrees(part) ? money : `${sign}${money}`;
      return `${sign} ${money}`;
    })
    .join(" ");
}
