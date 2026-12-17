/**
 * Accepts a pending phone invitation for an existing account (#673).
 *
 * Everything happens in one SECURITY DEFINER RPC,
 * public.accept_phone_invite_for_existing_user, called with the CALLER's
 * client (user JWT). In one transaction it:
 *   - checks the caller with current_user_can_link_group_participants (an
 *     ACTIVE, non-guest group member; no group-creator fallback), plus an
 *     active owner when adding someone as an owner;
 *   - marks the pending phone invitation accepted;
 *   - links the invited placeholder participant (user_id IS NULL guard);
 *   - inserts the group_members row (idempotent if already a member).
 * A refused caller (42501) or a conflict (23505) writes nothing.
 *
 * Before #673 this was three separate writes (caller-client invitation
 * update, service-role participant update, caller-client group_members
 * insert), which half-failed for non-owner members.
 */

export const PHONE_INVITE_RPC = "accept_phone_invite_for_existing_user";

type RpcError = { message: string; code?: string } | null;

// Minimal client shape so tests can pass a stub.
export interface PhoneInviteRpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: RpcError }>;
}

export interface PhoneInviteLink {
  invitationId: string;
  groupId: string;
  userId: string;
  role?: string | null;
}

export interface PhoneInviteMember {
  id: string;
  group_id: string;
  user_id: string;
  role: string;
  joined_at: string | null;
}

export type PhoneInviteLinkResult =
  | { ok: true; member: PhoneInviteMember }
  | {
    ok: false;
    status: 400 | 403 | 404 | 409;
    code: "PERMISSION_DENIED" | "VALIDATION_ERROR" | "NOT_FOUND" | "CONFLICT";
    message: string;
  }
  | { ok: false; status: 500; error: { message: string } };

/** Error-log context for unexpected RPC failures. */
export const PHONE_INVITE_ERROR_CONTEXT = "accepting phone invitation for existing user";

export async function acceptPhoneInviteForExistingUser(
  callerClient: PhoneInviteRpcClient,
  link: PhoneInviteLink,
  forbiddenMessage: string,
): Promise<PhoneInviteLinkResult> {
  const { data, error } = await callerClient.rpc(PHONE_INVITE_RPC, {
    p_group_id: link.groupId,
    p_invitation_id: link.invitationId,
    p_user_id: link.userId,
    p_role: link.role || "member",
  });

  if (error) {
    switch (error.code) {
      case "42501":
        // Ownership refusal keeps the database's message; the generic
        // membership refusal uses the handler's wording.
        return {
          ok: false,
          status: 403,
          code: "PERMISSION_DENIED",
          message: error.message?.startsWith("Permission denied: only group owners")
            ? error.message
            : forbiddenMessage,
        };
      case "22023":
        return { ok: false, status: 400, code: "VALIDATION_ERROR", message: error.message };
      case "P0002":
        return {
          ok: false,
          status: 404,
          code: "NOT_FOUND",
          message: "This phone invitation is no longer pending",
        };
      case "23505":
        return { ok: false, status: 409, code: "CONFLICT", message: error.message };
      default:
        return { ok: false, status: 500, error };
    }
  }

  if (!data || typeof data !== "object") {
    return {
      ok: false,
      status: 500,
      error: { message: "Phone invite RPC returned no membership" },
    };
  }
  return { ok: true, member: data as PhoneInviteMember };
}
