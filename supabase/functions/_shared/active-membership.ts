/**
 * Caller-membership checks that edge functions run before writing to a group.
 *
 * Writing to a group requires the caller's own group_members row with status
 * 'active'. The database policies apply the same rule; these checks give a
 * clear 403 before any write is attempted.
 *
 * No imports, so it can be tested with stubs.
 */

export interface MembershipStatusRow {
  status?: string | null;
}

export interface MembershipRefusal {
  status: 403;
  code: "PERMISSION_DENIED";
  message: string;
}

export function isActiveMembership(
  row: MembershipStatusRow | null | undefined,
): boolean {
  return row?.status === "active";
}

/**
 * Refusal for a write that needs an active membership, or null when the
 * caller may go on. `noRow` is used when the caller has no membership row at
 * all, `inactive` when the row exists but is not active.
 */
export function activeMembershipRefusal(
  row: MembershipStatusRow | null | undefined,
  messages: { noRow: string; inactive: string },
): MembershipRefusal | null {
  if (isActiveMembership(row)) return null;
  return {
    status: 403,
    code: "PERMISSION_DENIED",
    message: row ? messages.inactive : messages.noRow,
  };
}

/**
 * GET /invitations?group_id=: what to return for this caller.
 * - 'list': active member, run the query.
 * - 'empty': the caller has a membership row that is not active (for example
 *   a former member, including a creator who left): 200 with [].
 * - 'denied': no membership row: the existing 403.
 */
export type InvitationListAccess = "list" | "empty" | "denied";

export function invitationListAccess(
  row: MembershipStatusRow | null | undefined,
): InvitationListAccess {
  if (!row) return "denied";
  return isActiveMembership(row) ? "list" : "empty";
}

/**
 * Update/delete rule for a transaction or settlement: a record in a group
 * needs an active membership of that group; a record without a group needs
 * the caller to own it.
 */
export function canWriteGroupRecord(input: {
  groupId: string | null | undefined;
  ownerId: string | null | undefined;
  currentUserId: string;
  membership: MembershipStatusRow | null | undefined;
}): boolean {
  if (input.groupId) return isActiveMembership(input.membership);
  return !!input.ownerId && input.ownerId === input.currentUserId;
}

type MembershipQueryResult = {
  data: MembershipStatusRow | null;
  error: unknown;
};

/** Minimal shape of the user-scoped client used by loadCallerMembership. */
export interface MembershipClient {
  from(table: "group_members"): {
    select(columns: string): {
      eq(column: string, value: string): {
        eq(column: string, value: string): {
          maybeSingle(): PromiseLike<MembershipQueryResult>;
        };
      };
    };
  };
}

/**
 * The caller's own group_members row (status only), or null when there is
 * none or the lookup failed.
 */
export async function loadCallerMembership(
  client: MembershipClient,
  groupId: string,
  userId: string,
): Promise<MembershipStatusRow | null> {
  const { data, error } = await client
    .from("group_members")
    .select("status")
    .eq("group_id", groupId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return null;
  return data;
}
