import { formatPayeeUpiLine } from "./upi";

/**
 * Display-only helpers that keep a UPI ID readable on narrow screens (#730).
 * They never change the ID itself: joining the parts gives the input back.
 */

/**
 * Splits a UPI ID into the local part and "@handle" so the only line break
 * a layout can use is right before "@". Each part is rendered as its own
 * unbreakable piece ("rohan.v" + "@okaxis"), never "rohan.v" / "@okaxi" / "s".
 *
 * - No "@", or "@" only at the start or end: one piece (no useful break point).
 * - Several "@": breaks before the last one (the handle is the bank part).
 * - Empty: no pieces.
 */
export function splitUpiIdAtHandle(upiId: string): string[] {
  if (!upiId) return [];
  const at = upiId.lastIndexOf("@");
  if (at <= 0 || at === upiId.length - 1) return [upiId];
  return [upiId.slice(0, at), upiId.slice(at)];
}

/**
 * Below this window width the desktop-web QR stacks above the UPI ID block
 * (Design's first option for #730). At 360 px and wider the QR stays beside
 * the ID, as before; 393 px is unchanged.
 */
export const UPI_QR_STACK_BELOW_WIDTH = 360;

export function shouldStackUpiQr(windowWidth: number, fontScale = 1): boolean {
  return windowWidth < UPI_QR_STACK_BELOW_WIDTH || fontScale > 1;
}

/**
 * The "To Maya · maya@okhdfc" payee line in pieces: the wording comes from
 * formatPayeeUpiLine unchanged; only the ID is split at "@". The prefix ends
 * in a no-break space, because a plain trailing space collapses at the end of
 * a flex item on web.
 */
export function payeeUpiLineParts(
  name: string,
  upiId: string,
): { prefix: string; idParts: string[] } {
  const prefix = formatPayeeUpiLine(name, "").replace(/ $/, "\u00A0");
  return { prefix, idParts: splitUpiIdAtHandle(upiId) };
}

/** The payee line pieces in reading order: prefix, then the ID parts. */
export function payeeUpiLinePieces(parts: {
  prefix: string;
  idParts: string[];
}): string[] {
  return [parts.prefix, ...parts.idParts];
}
