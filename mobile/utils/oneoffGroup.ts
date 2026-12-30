/**
 * One-off ledgers (groups.kind = 'oneoff'): a hidden ledger for a bill with
 * two or more other people. The RPC client is passed in (the app's supabase
 * client) so this stays testable without React Native.
 */

export type RpcClient = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ status?:number; data: unknown; error: { message?: string | null } | null }>;
};

export type OneoffGroupRef = { groupId: string; created: boolean };

/** p_people is the other people only (2 to 20), never the caller. */
export async function createOneoffGroup(
  client: RpcClient,
  people: Array<Record<string, string>>,
): Promise<OneoffGroupRef> {
  const { data, error, status } = await client.rpc("create_oneoff_group", { p_people: people });
  if (error) throw Object.assign(new Error(error.message || "Could not open this bill"),{status});
  const row = (data ?? {}) as { group_id?: unknown; created?: unknown };
  if (typeof row.group_id !== "string" || !row.group_id) {
    throw new Error("Could not open this bill");
  }
  return { groupId: row.group_id, created: row.created === true };
}

export const KEEP_AS_GROUP_NAME_MAX = 255;

/** Same checks the server makes, so the field can say what is wrong before sending. */
export function keepAsGroupNameError(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a group name";
  if (trimmed.length > KEEP_AS_GROUP_NAME_MAX) return "Group name is too long";
  return null;
}

/** Friendly copy for promote_oneoff_group errors. */
export function promoteErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (message.includes("GUEST_GROUP_CAP")) {
    return "Guest accounts can keep up to 5 groups. Sign in to keep more.";
  }
  if (
    message === "Enter a group name"
    || message === "Group name is too long"
    || message === "This is already a group"
  ) {
    return message;
  }
  return "Couldn't keep them as a group. Try again.";
}

/** "Keep them as a group": the same ledger becomes a named standard group. */
export async function promoteOneoffGroup(
  client: RpcClient,
  groupId: string,
  name: string,
): Promise<{ groupId: string; name: string }> {
  const nameError = keepAsGroupNameError(name);
  if (nameError) throw new Error(nameError);
  const { data, error } = await client.rpc("promote_oneoff_group", {
    p_group_id: groupId,
    p_name: name.trim(),
  });
  if (error) throw new Error(error.message || "Couldn't keep them as a group");
  const row = (data ?? {}) as { group_id?: unknown; name?: unknown };
  return {
    groupId: typeof row.group_id === "string" ? row.group_id : groupId,
    name: typeof row.name === "string" ? row.name : name.trim(),
  };
}
