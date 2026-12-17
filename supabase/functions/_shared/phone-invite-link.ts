/**
 * Accepts a pending phone invitation for an existing account and links the
 * phone placeholder participant to that account.
 *
 * A database trigger that blocks client writes to participants.user_id is
 * deferred to a follow-up PR. The participant write runs with the
 * service-role client so this path keeps working once that trigger blocks
 * client writes to user_id. Because that bypasses RLS, the caller is
 * checked first with their own client using the same rule as
 * connect_group_participant (current_user_can_link_group_participants): an
 * ACTIVE group_members row (no group-creator fallback) and not a guest.
 *
 * Order matters: the permission check runs before the invitation is marked
 * accepted, so a refused caller never consumes the invitation.
 */

// Minimal client shapes so tests can pass stubs.
type QueryError = { message: string } | null;

export interface InvitationsFilter {
  eq(column: string, value: unknown): PromiseLike<{ error: QueryError }>;
}

export interface CallerClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: QueryError }>;
  from(table: string): {
    update(values: Record<string, unknown>): InvitationsFilter;
  };
}

export interface ParticipantsFilter {
  eq(column: string, value: unknown): ParticipantsFilter;
  is(column: string, value: null): PromiseLike<{ error: QueryError }>;
}

export interface ServiceClient {
  from(table: string): {
    update(values: Record<string, unknown>): ParticipantsFilter;
  };
}

export interface PhoneInviteLink {
  invitationId: string;
  groupId: string;
  phone: string;
  userId: string;
  role: string;
  acceptedAt: string;
}

export type PhoneInviteLinkResult =
  | { ok: true }
  | { ok: false; reason: "not_active_member" }
  | {
    ok: false;
    reason: "error";
    stage: "check" | "accept" | "link";
    error: { message: string };
  };

/** Error-log context per failing stage (same wording the handlers used before). */
export const phoneInviteErrorContext = {
  check: "checking phone invite link permission",
  accept: "accepting phone invitation for existing user",
  link: "connecting phone invite participant",
} as const;

export async function acceptPhoneInviteAndLinkParticipant(
  callerClient: CallerClient,
  serviceClient: ServiceClient,
  link: PhoneInviteLink,
): Promise<PhoneInviteLinkResult> {
  // 1. Permission check, before any write.
  const { data: canLink, error: checkError } = await callerClient.rpc(
    "current_user_can_link_group_participants",
    { p_group_id: link.groupId },
  );
  if (checkError) {
    return { ok: false, reason: "error", stage: "check", error: checkError };
  }
  if (canLink !== true) {
    return { ok: false, reason: "not_active_member" };
  }

  // 2. Accept the invitation (caller's client, RLS applies).
  const { error: acceptError } = await callerClient
    .from("group_invitations")
    .update({
      status: "accepted",
      accepted_at: link.acceptedAt,
      accepted_by: link.userId,
    })
    .eq("id", link.invitationId);
  if (acceptError) {
    return { ok: false, reason: "error", stage: "accept", error: acceptError };
  }

  // 3. Link the placeholder (service role, caller already checked).
  const { error } = await serviceClient
    .from("participants")
    .update({
      user_id: link.userId,
      phone: null,
      type: "member",
      role: link.role,
      joined_at: link.acceptedAt,
      updated_at: link.acceptedAt,
    })
    .eq("group_id", link.groupId)
    .eq("phone", link.phone)
    .eq("type", "invited")
    .is("user_id", null);

  if (error) {
    return { ok: false, reason: "error", stage: "link", error };
  }
  return { ok: true };
}
