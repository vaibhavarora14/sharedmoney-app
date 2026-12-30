import { Platform } from "react-native";
import { useEffect } from "react";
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

// Follow the cache entry across tab remounts, never across clients, users
// or filters. Eviction releases the transport registry with the entry.
const requestsByFeed = new WeakMap<object, Map<string, Promise<MyActivityPage>>>();

/** Activity across every group the signed-in user is active in. */
export function useMyActivity(kind: MyActivityKind, options?: UseMyActivityOptions) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const client = useQueryClient();
  const config = myActivityQueryOptions(userId, kind, async (filter, cursor, limit) => {
    if (Platform.OS !== "ios") return fetchMyActivityPage(filter, cursor, limit);
    // Cancellation stops further pages, but the current HTTP call can still
    // finish. Share only within one cache revision. Even identical successful
    // refreshes increment dataUpdateCount, retiring any older pending page.
    const entry = client.getQueryCache().find({ queryKey: queryKeys.myActivity(userId, filter), exact: true });
    if (!entry) return fetchMyActivityPage(filter, cursor, limit);
    const run = entry.promise;
    const state = entry.state;
    const inFlight = requestsByFeed.get(entry) ?? new Map<string, Promise<MyActivityPage>>();
    requestsByFeed.set(entry, inFlight);
    if (state.isInvalidated && !cursor) inFlight.clear();
    const key = JSON.stringify([cursor, limit, state.dataUpdateCount, state.fetchMeta?.fetchMore?.direction]);
    let request = inFlight.get(key);
    if (!request || state.isInvalidated) {
      request = fetchMyActivityPage(filter, cursor, limit).finally(() => {
        if (inFlight.get(key) === request) inFlight.delete(key);
      });
      inFlight.set(key, request);
    }
    const page = await request;
    // Stop only an explicitly cancelled or superseded refresh before it
    // requests another page. Tab and filter changes keep the original fetch.
    if (entry.promise !== run || entry.state.fetchStatus === "idle") {
      throw new Error("Activity refresh superseded");
    }
    return page;
  });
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
    // An interrupted refresh is stale, but a later edit invalidates it.
    // Keep those cases distinct so only an unchanged return can share a
    // still-running transport. Do not change the cached rows or page count.
    if (state.fetchMeta?.fetchMore?.direction !== "forward") {
      client.getQueryCache().find(filter)?.setState({ dataUpdatedAt: 0, isInvalidated: false });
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
    refetch: query.refetch,
  };
}
