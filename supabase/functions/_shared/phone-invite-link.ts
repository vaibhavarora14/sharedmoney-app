/**
 * Links a pending phone-invite placeholder to an existing account.
 *
 * Clients cannot change participants.user_id (database trigger
 * prevent_client_participant_user_id_change), so the write runs with the
 * service-role client. Because that bypasses RLS, the caller is checked first
 * with their own client using the same rule as the participants UPDATE policy:
 * an active member of the group, or its creator.
 */

// Minimal client shapes so tests can pass stubs.
type QueryError = { message: string } | null;

export interface CallerClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: QueryError }>;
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
  callerId: string;
  groupId: string;
  phone: string;
  userId: string;
  role: string;
  acceptedAt: string;
}

export type PhoneInviteLinkResult =
  | { ok: true }
  | { ok: false; reason: "not_active_member" }
  | { ok: false; reason: "error"; error: { message: string } };

export async function linkPhoneInviteParticipant(
  callerClient: CallerClient,
  serviceClient: ServiceClient,
  link: PhoneInviteLink,
): Promise<PhoneInviteLinkResult> {
  const { data: isActive, error: checkError } = await callerClient.rpc(
    "is_user_active_group_member",
    { check_group_id: link.groupId, check_user_id: link.callerId },
  );
  if (checkError) {
    return { ok: false, reason: "error", error: checkError };
  }
  if (isActive !== true) {
    return { ok: false, reason: "not_active_member" };
  }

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
    return { ok: false, reason: "error", error };
  }
  return { ok: true };
}
