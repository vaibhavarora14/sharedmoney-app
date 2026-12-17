/**
 * Adds an existing account to a group through public.add_group_member, called
 * with the CALLER's client (user JWT). The function checks, before any write:
 *   - the caller: an active owner (any role), or a group owner adding a
 *     'member' (the same rule the old INSERT policy applied);
 *   - the account: it matches the contact that found it, it is not a guest,
 *     and neither side has blocked the other.
 * Clients cannot insert group_members rows directly.
 */

export const ADD_GROUP_MEMBER_RPC = "add_group_member";

/** Text add_group_member raises for a refused account. */
export const ACCOUNT_NOT_ADDABLE_MESSAGE =
  "This account can't be added to this group";

type RpcError = { message: string; code?: string } | null;

export interface AddGroupMemberClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: RpcError }>;
}

export interface AddGroupMemberInput {
  groupId: string;
  userId: string;
  role: string;
  contact: { kind: "email" | "phone"; value: string };
}

export type AddGroupMemberResult =
  | { ok: true; member: Record<string, unknown> }
  | { ok: false; reason: "account_refused" }
  | { ok: false; reason: "error"; error: RpcError & object };

export async function addGroupMember(
  client: AddGroupMemberClient,
  input: AddGroupMemberInput,
): Promise<AddGroupMemberResult> {
  const { data, error } = await client.rpc(ADD_GROUP_MEMBER_RPC, {
    p_group_id: input.groupId,
    p_user_id: input.userId,
    p_role: input.role,
    p_contact_email: input.contact.kind === "email" ? input.contact.value : null,
    p_contact_phone: input.contact.kind === "phone" ? input.contact.value : null,
  });

  if (error) {
    if (error.code === "42501" && error.message === ACCOUNT_NOT_ADDABLE_MESSAGE) {
      return { ok: false, reason: "account_refused" };
    }
    return { ok: false, reason: "error", error };
  }

  if (!data || typeof data !== "object") {
    return {
      ok: false,
      reason: "error",
      error: { message: "add_group_member returned no membership" },
    };
  }
  return { ok: true, member: data as Record<string, unknown> };
}
