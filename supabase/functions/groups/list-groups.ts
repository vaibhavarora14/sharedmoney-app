import {
  collectActivityNameIds,
  fetchLatestHistoryRows,
  lastActivityByGroup,
  type HistoryActivityRow,
} from '../_shared/groupLastActivity.ts';
import type { GroupKind } from '../_shared/groupKind.ts';
import { log } from '../_shared/logger.ts';
import { fetchUserProfiles } from '../_shared/user-profiles.ts';
import { isValidUUID } from '../_shared/validation.ts';

export const GROUPS_LIST_COLUMNS =
  'id, name, description, created_by, created_at, updated_at, kind, settlement_currency, unify_balances, default_split_mode, default_split_weights, balance_nudge_cadence';

/**
 * Kinds the groups list returns. Hidden ledgers are left out unless the caller
 * asks for them: direct (1:1) ledgers with include_direct (Home builds its
 * person rows from them), and one-off ledgers only with include_oneoff, because
 * app versions that ask for direct ledgers treat any other kind as a named
 * group. Only apps that hide one-off ledgers from Groups send include_oneoff.
 */
export function listedGroupKinds(includeDirect: boolean, includeOneoff = false): GroupKind[] {
  const kinds: GroupKind[] = ['standard'];
  if (includeDirect) kinds.push('direct');
  if (includeOneoff) kinds.push('oneoff');
  return kinds;
}

export interface GroupMembershipRow {
  group_id: string;
  status?: string | null;
  archived_at?: string | null;
  hidden_at?: string | null;
}

export function visibleMemberships(rows: GroupMembershipRow[]): GroupMembershipRow[] {
  return rows.filter((row) => !row.hidden_at);
}

export function applyBalanceNudgeMutes<T extends { id: string }>(
  groups: T[],
  mutedGroupIds: Iterable<string>,
): Array<T & { balance_nudge_muted: boolean }> {
  const muted = new Set(mutedGroupIds);
  return groups.map((group) => ({
    ...group,
    balance_nudge_muted: muted.has(group.id),
  }));
}

export function flattenListedGroups(
  groups: Array<Record<string, unknown>>,
  membershipByGroupId: Map<string, GroupMembershipRow>,
): Array<Record<string, unknown>> {
  const flattened = groups.map((group) => {
    const membership = typeof group.id === 'string'
      ? membershipByGroupId.get(group.id)
      : undefined;
    // The embedded aggregate keeps this one list query and returns no identities.
    const { people, ...fields } = group;
    const count = Array.isArray(people) ? people[0]?.count : undefined;
    return {
      ...fields,
      ...(membership?.status === 'active' && Number.isSafeInteger(count) && count > 0
        ? { people_count: count } : {}),
      user_status: membership?.status || 'active',
      archived_at: membership?.archived_at ?? null,
      hidden_at: null,
    };
  });

  flattened.sort((a, b) => {
    const rank = (group: Record<string, unknown>) => {
      if (group.user_status === 'left') return 2;
      if (group.archived_at) return 1;
      return 0;
    };
    return rank(a) - rank(b);
  });
  return flattened;
}

export async function attachGroupLastActivity(
  supabase: any,
  groups: Array<Record<string, unknown>>,
  viewerId: string,
  preloadedRows?: HistoryActivityRow[],
): Promise<Array<Record<string, unknown>>> {
  const ids = groups
    .map((group) => group.id)
    .filter((id): id is string => typeof id === 'string' && isValidUUID(id));
  if (ids.length === 0) {
    return groups.map((group) => ({ ...group, last_activity: null }));
  }

  let rows: HistoryActivityRow[];
  try {
    rows = preloadedRows ?? await fetchLatestHistoryRows(supabase, ids);
  } catch (error) {
    log.error('latest group activity failed', 'groups', {
      error: error instanceof Error ? error.message : String(error),
    });
    return groups;
  }

  const { userIds, participantIds } = collectActivityNameIds(rows);
  const names = new Map<string, string | null>();
  const [profiles, participantsResult] = await Promise.all([
    fetchUserProfiles(supabase, userIds),
    participantIds.length > 0
      ? supabase.from('participants').select('id, full_name').in('id', participantIds)
      : Promise.resolve({ data: [] }),
  ]);
  for (const [id, profile] of profiles) {
    names.set(id, profile.full_name);
  }
  for (const person of participantsResult.data || []) {
    if (person?.id && !names.has(person.id)) {
      names.set(person.id, person.full_name ?? null);
    }
  }

  const byGroup = lastActivityByGroup(rows, names, viewerId);
  return groups.map((group) => ({
    ...group,
    last_activity: typeof group.id === 'string' ? (byGroup.get(group.id) ?? null) : null,
  }));
}

export async function attachBalanceNudgeMutes<T extends { id: string }>(
  supabase: { from: (table: string) => any },
  groups: T[],
  userId: string,
): Promise<Array<T & { balance_nudge_muted: boolean }>> {
  if (groups.length === 0) return [];
  const { data, error } = await supabase
    .from("group_balance_nudge_mutes")
    .select("group_id")
    .eq("user_id", userId)
    .in("group_id", groups.map((group) => group.id));
  if (error) throw error;
  return applyBalanceNudgeMutes(
    groups,
    (data || []).map((row: { group_id: string }) => row.group_id),
  );
}

/** Memberships + groups + mutes + latest activity from tables. */
export async function loadGroupsListFromTables(
  supabase: any,
  userId: string,
  includeDirect: boolean,
  includeOneoff = false,
): Promise<Array<Record<string, unknown>>> {
  const membershipsQuery = supabase
    .from('group_members')
    .select('group_id, status, archived_at, hidden_at')
    .eq('user_id', userId);
  // Let the participant aggregate run while we load the viewer's memberships.
  // Empty embedding restricts the read without returning a second roster.
  const groupsQuery = supabase
    .from('groups')
    .select(GROUPS_LIST_COLUMNS + ',viewer:group_members!inner(),people:participants(count)')
    .eq('viewer.user_id', userId)
    .is('viewer.hidden_at', null)
    .neq('people.type', 'former')
    .in('kind', listedGroupKinds(includeDirect, includeOneoff))
    .order('created_at', { ascending: false });
  const countedGroups = Promise.resolve(groupsQuery).catch((error) => ({ error, data: null }));
  const { data: membershipRows, error: membershipError } = await membershipsQuery;
  if (membershipError) {
    await countedGroups;
    throw membershipError;
  }

  const memberships = visibleMemberships((membershipRows || []) as GroupMembershipRow[]);
  const groupIds = memberships
    .map((row) => row.group_id)
    .filter((id): id is string => typeof id === 'string' && isValidUUID(id));
  if (groupIds.length === 0) {
    await countedGroups;
    return [];
  }

  const membershipByGroupId = new Map(memberships.map((row) => [row.group_id, row]));

  // At the API row cap independent pages can cover different groups.
  // Preserve the membership page selected by the original list endpoint.
  const page = (membershipRows || []).length >= 1000
    ? countedGroups.then(() => supabase.from('groups')
      .select(GROUPS_LIST_COLUMNS + ',people:participants(count)')
      .neq('people.type', 'former')
      .in('id', groupIds)
      .in('kind', listedGroupKinds(includeDirect, includeOneoff))
      .order('created_at', { ascending: false }))
    : countedGroups;

  const mutesQuery = supabase
    .from('group_balance_nudge_mutes')
    .select('group_id')
    .eq('user_id', userId)
    .in('group_id', groupIds);

  const [groupsResult, mutesResult, activitySettled] = await Promise.all([
    page,
    mutesQuery,
    fetchLatestHistoryRows(supabase, groupIds).then(
      (rows) => ({ ok: true as const, rows }),
      (error) => {
        log.error('latest group activity failed', 'groups', {
          error: error instanceof Error ? error.message : String(error),
        });
        return { ok: false as const };
      },
    ),
  ]);

  if (groupsResult.error) throw groupsResult.error;
  if (mutesResult.error) throw mutesResult.error;

  const flattened = flattenListedGroups(
    // The requests can see different snapshots. Require the original visible
    // membership too, even when a group joined between the two reads.
    ((groupsResult.data || []) as Array<Record<string, unknown>>).filter(
      (row) => typeof row.id === 'string' && membershipByGroupId.has(row.id),
    ),
    membershipByGroupId,
  );
  const withMutes = applyBalanceNudgeMutes(
    flattened as Array<Record<string, unknown> & { id: string }>,
    (mutesResult.data || []).map((row: { group_id: string }) => row.group_id),
  );
  if (!activitySettled.ok) {
    return withMutes;
  }
  return await attachGroupLastActivity(supabase, withMutes, userId, activitySettled.rows);
}
