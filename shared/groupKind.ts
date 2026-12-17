/**
 * Group kinds (`groups.kind`), shared by the app, the site and edge functions.
 *
 * - `standard`: a named group shown in the groups list.
 * - `direct`: the hidden 1:1 ledger with one other person.
 * - `oneoff`: the hidden ledger for bills with two or more other people
 *   that were not put in a named group. "Keep them as a group" turns it into
 *   a `standard` group in place.
 *
 * `direct` and `oneoff` are hidden ledgers: normal ledgers for money, but not
 * listed or picked as groups. Checks that are about the 1:1 shape (a single
 * counterparty, "Direct" labels, balance links) stay `kind === "direct"`.
 */
export type GroupKind = "standard" | "direct" | "oneoff";

export const HIDDEN_LEDGER_KINDS: readonly GroupKind[] = ["direct", "oneoff"];

/** True for ledgers that are not shown as groups (`direct` and `oneoff`). */
export function isHiddenLedger(kind: string | null | undefined): boolean {
  return HIDDEN_LEDGER_KINDS.includes(kind as GroupKind);
}

/** A known kind as is; a missing or unknown kind is a standard group. */
export function normalizeGroupKind(kind: string | null | undefined): GroupKind {
  return kind === "direct" || kind === "oneoff" ? kind : "standard";
}
