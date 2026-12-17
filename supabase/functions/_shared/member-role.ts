/**
 * Role to give a member that the caller adds or reactivates.
 *
 * Only an active owner of the group may choose `owner`. Everyone else always
 * adds people as `member`, whatever the request body says. The database
 * enforces the same rule (group_members INSERT/UPDATE policies, the
 * prevent_client_group_member_role_change trigger, connect_group_participant
 * and accept_phone_invite_for_existing_user); this keeps the edge functions
 * from asking for something the database will refuse.
 */
export type MemberRole = "owner" | "member";

export interface CallerMembership {
  role?: string | null;
  status?: string | null;
}

export function isActiveOwner(
  membership: CallerMembership | null | undefined,
): boolean {
  return membership?.role === "owner" && membership?.status === "active";
}

export function resolveMemberRole(
  requestedRole: unknown,
  caller: CallerMembership | null | undefined,
): MemberRole {
  if (requestedRole === "owner" && isActiveOwner(caller)) {
    return "owner";
  }
  return "member";
}
