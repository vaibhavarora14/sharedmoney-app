import { Platform } from "react-native";
import { useEffect } from "react";
import { queryKeys } from "./queryKeys";
import { isCancelledError, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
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
type PageRequest = { run: Promise<unknown> | undefined; data: unknown; result: Promise<MyActivityPage>; expires: number };
const requestsByFeed = new WeakMap<object, Map<string, PageRequest>>();

/** Activity across every group the signed-in user is active in. */
export function useMyActivity(kind: MyActivityKind, options?: UseMyActivityOptions) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const client = useQueryClient();
  const config = myActivityQueryOptions(userId, kind, async (filter, cursor, limit) => {
    if (Platform.OS !== "ios") return fetchMyActivityPage(filter, cursor, limit);
    const entry = client.getQueryCache().find({ queryKey: queryKeys.myActivity(userId, filter), exact: true });
    if (!entry) return fetchMyActivityPage(filter, cursor, limit);
    const run = entry.promise;
    const state = entry.state;
    const requests = requestsByFeed.get(entry) ?? new Map<string, PageRequest>();
    requestsByFeed.set(entry, requests);
    // A user edit invalidates every cursor. An ordinary background refresh
    // can keep a pending page only if the rows and cursor are unchanged.
    if (state.isInvalidated && !cursor) requests.clear();
    // Expire an interrupted refresh as a unit. Its first page can be
    // older than 30 seconds while its last response is still fresh.
    const deadlines = new Map<PageRequest["run"], number>();
    for (const item of requests.values()) {
      deadlines.set(item.run, Math.max(deadlines.get(item.run) ?? 0, item.expires));
    }
    for (const [id, item] of requests) {
      if (item.data !== state.data || (item.run !== run && (deadlines.get(item.run) ?? 0) <= Date.now())) requests.delete(id);
    }
    const key = JSON.stringify([cursor, limit, state.fetchMeta?.fetchMore?.direction]);
    let request = requests.get(key);
    if (!request || state.isInvalidated) {
      request = { run, data: state.data, result: fetchMyActivityPage(filter, cursor, limit), expires: Infinity };
      requests.set(key, request);
    }
    // Move the whole prefix, not just the current cursor. Otherwise
    // looking up page two can expire page one during the same replay.
    const previousRun = request.run;
    if (previousRun !== run) {
      for (const item of requests.values()) {
        if (item.run === previousRun) item.run = run;
      }
    }
    let page: MyActivityPage;
    try {
      page = await request.result;
    } catch (error) {
      if (requests.get(key) === request) requests.delete(key);
      throw error;
    }
    const completedAt = Math.max(state.dataUpdatedAt, request.expires - 30_000);
    if (entry.promise !== run || entry.state.fetchStatus === "idle") {
      // The covered observer cancelled this run. Keep an already delivered
      // page for one return inside Activity's normal 30-second freshness window.
      request.expires = Math.min(request.expires, Date.now() + 30_000);
      throw new Error("Activity refresh superseded");
    }
    // An infinite refresh commits all pages together. Keep earlier pages
    // until that commit so a covered refresh can resume without rereads.
    request.expires = Math.min(request.expires, Date.now() + 30_000);
    const release = () => {
      if (requests.get(key) === request) requests.delete(key);
    };
    void run?.then((result) => {
      release();
      // Replaying a completed page must not extend its freshness window.
      // A multi-page result is complete only when its final page arrives.
      const pages = (result as { pages: MyActivityPage[] }).pages;
      if (Number.isFinite(completedAt) && pages[pages.length - 1] === page) queueMicrotask(() => {
        if (entry.state.fetchStatus === "idle" && entry.state.dataUpdateCount === state.dataUpdateCount + 1 &&
            entry.state.dataUpdatedAt > completedAt) {
          entry.setState({ dataUpdatedAt: completedAt });
        }
      });
    }, (error) => {
      if (!isCancelledError(error)) release();
    });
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
    const entry = client.getQueryCache().find(filter);
    if (state.fetchMeta?.fetchMore?.direction !== "forward") {
      entry?.setState({ dataUpdatedAt: 0, isInvalidated: false });
    } else if (entry?.state.status === "error" && entry.state.data) {
      // A cancelled retry reverts to the previous failure. Keep the retry
      // pending instead of clearing its response with a full refresh.
      entry.setState({ status: "success", error: null, isInvalidated: false });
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
      // A deliberate pull or retry must read the latest rows, even when
      // an automatic refresh has already fetched its first page.
      if (Platform.OS === "ios") {
        const entry = client.getQueryCache().find({ queryKey: config.queryKey, exact: true });
        if (entry) requestsByFeed.delete(entry);
      }
      return query.refetch();
    },
  };
}
