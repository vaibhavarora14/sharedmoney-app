import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useAuth } from "../contexts/AuthContext";
import { Group, GroupWithMembers } from "../types";
import { fetchWithAuth } from "../utils/api";
import {
  hydrateGroupsListCache,
  seedGroupsListQuery,
  writeGroupsListCache,
} from "../utils/groupsListCache";
import { queryKeys } from "./queryKeys";

/**
 * Asks for direct and one-off ledgers too: People, the Person screen and
 * Settle up build their balances from them, and every Groups list and group
 * picker drops them with isHiddenLedger. Sent on every request. Older app
 * versions never send include_oneoff.
 */
export const GROUPS_LIST_PATH = "/groups?include_direct=1&include_oneoff=1";

export async function fetchGroups(preserveEditor=false): Promise<Group[]> {
  const response = await fetchWithAuth(GROUPS_LIST_PATH,{},preserveEditor?"throw":"sign-out-local");
  if (!response.ok) {
    throw new Error(`Failed to fetch groups: ${response.status}`);
  }
  return response.json();
}

export async function fetchGroupDetails(groupId: string,preserveEditor=false): Promise<GroupWithMembers> {
  const response = await fetchWithAuth(`/groups/${groupId}`,{},preserveEditor?"throw":"sign-out-local");
  if (!response.ok) {
    throw new Error(`Failed to fetch group details: ${response.status}`);
  }
  return response.json();
}

export function useGroups(options?: { enabled?: boolean;preserveEditor?:boolean }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const enabled = options?.enabled !== false && !!user?.id;

  // Disk → RQ so the first paint can skip the empty-list spinner, then SWR.
  useEffect(() => {
    if (!enabled || !user?.id) return;
    let cancelled = false;
    void hydrateGroupsListCache(user.id, AsyncStorage).then((cached) => {
      if (cancelled || !cached?.length) return;
      seedGroupsListQuery(queryClient, user.id);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, user?.id, queryClient]);

  const query = useQuery<Group[], Error>({
    queryKey: queryKeys.groups,
    queryFn: async () => {
      const groups = await fetchGroups(options?.preserveEditor);
      if (user?.id) writeGroupsListCache(user.id, groups, AsyncStorage);
      return groups;
    },
    enabled,
    staleTime: 0,
    refetchOnMount: "always",
    gcTime: 1000 * 60 * 60 * 24,
  });

  return {
    data: query.data ?? [],
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isSuccess: query.isSuccess,
    error: query.error ?? null,
    refetch: query.refetch,
  };
}

export function useGroupDetails(groupId: string | null,preserveEditor=false) {
  const { user } = useAuth();

  const query = useQuery<GroupWithMembers | null, Error>({
    queryKey: groupId ? queryKeys.group(groupId) : queryKeys.group(""),
    queryFn: () => fetchGroupDetails(groupId as string,preserveEditor),
    enabled: !!user?.id && !!groupId,
    staleTime: 60_000,
  });

  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isFetched: query.isFetched,
    error: query.error ?? null,
    refetch: query.refetch,
  };
}
