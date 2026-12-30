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
  const config = myActivityQueryOptions(userId, kind, fetchMyActivityPage);
  const query = useInfiniteQuery({
    ...config,
    // Detach while covered, as unmounting did, so an in-flight failure
    // cannot retry behind detail. Reattach to the cached pages on Back.
    subscribed: options?.enabled !== false,
    enabled: !!userId && options?.enabled !== false,
  });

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
