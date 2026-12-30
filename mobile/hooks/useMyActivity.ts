import { Platform } from "react-native";
import { useEffect, useRef } from "react";
import { queryKeys } from "./queryKeys";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext";
import type { MyActivityKind, MyActivityPage } from "../types";
import { fetchWithAuth } from "../utils/api";
import { MY_ACTIVITY_PAGE_SIZE, myActivityPath, myActivityQueryOptions } from "./myActivityQuery";

export async function fetchMyActivityPage(
  kind: MyActivityKind,
  cursor: string | null,
  limit: number = MY_ACTIVITY_PAGE_SIZE
): Promise<MyActivityPage> {
  const response = await fetchWithAuth(myActivityPath(kind, cursor, limit));
  if (!response.ok) {
    throw new Error(`Failed to fetch activity: ${response.status}`);
  }
  return response.json();
}

export type UseMyActivityOptions = {
  /** Only fetch while the Activity tab is on screen. */
  enabled?: boolean;
};

/** Activity across every group the signed-in user is active in. */
export function useMyActivity(kind: MyActivityKind, options?: UseMyActivityOptions) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const client = useQueryClient();
  const forward = useRef<{
    data: unknown;
    key: string;
    request: Promise<MyActivityPage>;
  } | null>(null);
  const config = myActivityQueryOptions(userId, kind, (filter, cursor, limit) => {
    // Query cancellation stops retries, but the current HTTP call can still
    // finish. A quick Back can share that call only for the same cached feed.
    const state = client.getQueryState(queryKeys.myActivity(userId, filter));
    if (Platform.OS !== "ios" || !cursor || !state?.data || state.fetchMeta?.fetchMore?.direction !== "forward") {
      return fetchMyActivityPage(filter, cursor, limit);
    }
    const key = JSON.stringify([userId, filter, cursor, limit]);
    const current = forward.current;
    if (current && current.key === key && current.data === state.data) return current.request;
    const request = fetchMyActivityPage(filter, cursor, limit).finally(() => {
      if (forward.current?.request === request) forward.current = null;
    });
    forward.current = { data: state.data, key, request };
    return request;
  }, Platform.OS === "ios");
  const query = useInfiniteQuery({
    ...config,
    enabled: !!userId && options?.enabled !== false,
  });

  const covered = options?.enabled === false;
  useEffect(() => {
    if (!covered || !userId) return;
    // Keep this observer attached to preserve rows on long detail visits.
    // Stop retries on the inactive feed without affecting another observer.
    const filter = { queryKey: queryKeys.myActivity(userId, kind), exact: true, type: "inactive" as const };
    const state = client.getQueryState(filter.queryKey);
    if (!state || state.fetchStatus === "idle") return;
    void client.cancelQueries(filter);
    // Cancellation reverts the query state. Preserve an interrupted refresh.
    if (state.fetchMeta?.fetchMore?.direction !== "forward") {
      void client.invalidateQueries({ ...filter, refetchType: "none" });
    }
  }, [client, covered, userId, kind]);

  const activities = (query.data?.pages ?? []).flatMap((page) => page?.activities ?? []);

  return {
    activities,
    pages: query.data?.pages,
    // Cache invalidation can beat the observer render. Read the live status
    // before paging and observe even structurally identical refreshes.
    updatedAt: query.dataUpdatedAt,
    isPageBusy: () => client.getQueryState(config.queryKey)?.fetchStatus === "fetching",
    hasData: query.data !== undefined,
    isLoading: query.isLoading,
    isRefetching: query.isRefetching && !query.isFetchingNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    hasNextPage: query.hasNextPage,
    fetchNextPage: query.fetchNextPage,
    error: query.error ?? null,
    isRefetchError: query.isRefetchError,
    isFetchNextPageError: query.isFetchNextPageError,
    refetch: () => {
      // Switching filters can abort an iOS pull. Keep that filter stale
      // until its refresh succeeds, even inside the normal freshness window.
      if (Platform.OS === "ios") {
        void client.invalidateQueries({ queryKey: config.queryKey, exact: true, refetchType: "none" });
      }
      return query.refetch();
    },
  };
}
