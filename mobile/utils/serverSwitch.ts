/**
 * Server switches: rows in the `app_feature_flags` table, read through the
 * `is_app_feature_enabled` RPC. The server refuses the matching calls while a
 * switch is off, so the client hides the entry points too.
 *
 * Pure logic only (no React Native imports) so it runs under Deno tests.
 * Anything but a successful `true` counts as off: loading, error and
 * unexpected values never show an entry point the server would refuse.
 */

/** One-off bills: the Split fast path (`create_oneoff_group`). */
export const ONEOFF_GROUPS_SWITCH = "oneoff_groups";
/** "Send <name> a link" (`create_participant_invite_link`). */
export const INVITE_CLAIM_SWITCH = "invite_claim";

export type ServerSwitchKey = typeof ONEOFF_GROUPS_SWITCH | typeof INVITE_CLAIM_SWITCH;

/** React Query key, shared with the other `is_app_feature_enabled` readers. */
export function serverSwitchQueryKey(key: string): readonly [string, string] {
  return ["app-feature-flag", key] as const;
}

type RpcResult = { data: unknown; error: unknown };
export type ServerSwitchRpc = (fn: "is_app_feature_enabled", args: { p_key: string }) => PromiseLike<RpcResult>;

/** Reads one switch. Throws on an RPC error so the query reports it (treated as off). */
export async function readServerSwitch(rpc: ServerSwitchRpc, key: string): Promise<boolean> {
  const { data, error } = await rpc("is_app_feature_enabled", { p_key: key });
  if (error) throw error;
  return data === true;
}

/** On only after a successful read that returned true. */
export function serverSwitchOn(query: { status: string; data: unknown }): boolean {
  return query.status === "success" && query.data === true;
}

/** Split: the fast path only with `oneoff_groups` on; otherwise the expense form. */
export function globalExpenseModeFor(oneoffGroupsOn: boolean): "fast" | "form" {
  return oneoffGroupsOn ? "fast" : "form";
}
