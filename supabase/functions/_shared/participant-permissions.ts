/**
 * Caller rules for managing and linking people (participants) in a group.
 *
 * - canManageGroupParticipants: the caller has an ACTIVE group_members row.
 *   There is no group-creator fallback: a creator who left the group can no
 *   longer add, edit or remove people through the participants function.
 *   Guests who are active members can still add unlinked people.
 * - The "add existing account" flow links a new placeholder to an account,
 *   so it also needs current_user_can_link_group_participants (active and not
 *   a guest), the same rule connect_group_participant enforces in SQL. It is
 *   checked BEFORE the placeholder is inserted, so a refused caller never
 *   leaves an unlinked placeholder row behind.
 * - After the caller passes, the account itself is checked (no guest account,
 *   no block either way; see reuseAccountAllowed), still before the insert.
 *   The caller check runs first, so a caller who may not link people learns
 *   nothing about the account.
 */

type QueryError = { message: string; code?: string } | null;

export interface MembershipLookup {
  eq(column: string, value: unknown): MembershipLookup;
  maybeSingle(): PromiseLike<{ data: unknown; error: QueryError }>;
}

export interface PermissionClient {
  from(table: string): {
    select(columns: string): MembershipLookup;
  };
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: QueryError }>;
}

export async function canManageGroupParticipants(
  client: PermissionClient,
  groupId: string,
  userId: string,
): Promise<boolean> {
  const { data: membership, error } = await client
    .from("group_members")
    .select("id, status")
    .eq("group_id", groupId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !membership) return false;
  return ((membership as { status?: string | null }).status ?? "active") ===
    "active";
}

export interface PlaceholderInsert {
  select(): { single(): PromiseLike<{ data: unknown; error: QueryError }> };
}

export interface PlaceholderDelete {
  eq(column: string, value: unknown): PlaceholderDelete;
  is(column: string, value: null): PromiseLike<{ error: QueryError }>;
}

export interface AddExistingAccountClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: QueryError }>;
  from(table: string): {
    insert(values: Record<string, unknown>): PlaceholderInsert;
    delete(): PlaceholderDelete;
  };
}

export interface AddExistingAccountInput {
  groupId: string;
  accountUserId: string;
  fullName: string;
  avatarUrl: string | null;
  joinedAt: string;
  /** Account rule, run after the caller check and before any write. */
  accountAllowed?: () => Promise<boolean>;
}

export type AddExistingAccountResult =
  | { ok: true; participantId: string }
  | { ok: false; reason: "not_allowed" }
  | { ok: false; reason: "account_refused" }
  | {
    ok: false;
    reason: "error";
    stage: "check" | "insert" | "connect";
    error: QueryError & object;
  };

export const addExistingAccountErrorContext = {
  check: "checking add existing account permission",
  insert: "preparing existing account",
  connect: "adding existing account",
} as const;

/**
 * Adds an existing account to a group: permission check, then an unlinked
 * placeholder, then connect_group_participant (which links it and creates the
 * membership). If connect fails, the placeholder is removed again (best
 * effort; it has no history yet and is still unlinked).
 */
export async function addExistingAccountParticipant(
  client: AddExistingAccountClient,
  input: AddExistingAccountInput,
): Promise<AddExistingAccountResult> {
  const { data: canLink, error: checkError } = await client.rpc(
    "current_user_can_link_group_participants",
    { p_group_id: input.groupId },
  );
  if (checkError) {
    return { ok: false, reason: "error", stage: "check", error: checkError };
  }
  if (canLink !== true) {
    return { ok: false, reason: "not_allowed" };
  }

  if (input.accountAllowed && !(await input.accountAllowed())) {
    return { ok: false, reason: "account_refused" };
  }

  const { data: placeholder, error: insertError } = await client
    .from("participants")
    .insert({
      group_id: input.groupId,
      type: "member",
      role: "member",
      full_name: input.fullName,
      avatar_url: input.avatarUrl,
      joined_at: input.joinedAt,
    })
    .select()
    .single();
  if (insertError || !placeholder) {
    return {
      ok: false,
      reason: "error",
      stage: "insert",
      error: insertError ?? { message: "Placeholder was not created" },
    };
  }

  const placeholderId = (placeholder as { id: string }).id;
  const { data: canonicalId, error: connectError } = await client.rpc(
    "connect_group_participant",
    {
      p_participant_id: placeholderId,
      p_user_id: input.accountUserId,
      p_role: "member",
    },
  );
  if (connectError) {
    await client
      .from("participants")
      .delete()
      .eq("id", placeholderId)
      .is("user_id", null);
    return { ok: false, reason: "error", stage: "connect", error: connectError };
  }

  return { ok: true, participantId: canonicalId as string };
}

export interface ReuseAccountLookups {
  isGuestAccount(userId: string): Promise<boolean>;
  isMutuallyBlocked(viewerUserId: string, targetUserId: string): Promise<boolean>;
}

/**
 * Account rule for "add existing account", the same as
 * connect_group_participant: the account is not a guest and neither side has
 * blocked the other. A failed lookup (including an account that no longer
 * exists) counts as not allowed, so the caller gets the same clean refusal.
 */
export async function reuseAccountAllowed(
  lookups: ReuseAccountLookups,
  callerUserId: string,
  accountUserId: string,
): Promise<boolean> {
  try {
    if (await lookups.isGuestAccount(accountUserId)) return false;
    if (await lookups.isMutuallyBlocked(callerUserId, accountUserId)) return false;
    return true;
  } catch {
    return false;
  }
}
