import { infiniteQueryOptions } from "@tanstack/react-query";
import type { MyActivityKind, MyActivityPage } from "../types";
import { queryKeys } from "./queryKeys";

export const MY_ACTIVITY_PAGE_SIZE = 50;

export type FetchMyActivityPage = (
  kind: MyActivityKind,
  cursor: string | null,
  limit: number
) => Promise<MyActivityPage>;

/** Query string for GET /activity without group_id (the cross-group feed). */
export function myActivityPath(
  kind: MyActivityKind,
  cursor: string | null,
  limit: number = MY_ACTIVITY_PAGE_SIZE
): string {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  params.set("kind", kind);
  if (cursor) params.set("before", cursor);
  return `/activity?${params.toString()}`;
}

export function myActivityQueryOptions(
  userId: string | null,
  kind: MyActivityKind,
  fetchPage: FetchMyActivityPage,
  cancelBetweenPages = false
) {
  return infiniteQueryOptions({
    queryKey: queryKeys.myActivity(userId, kind),
    queryFn: async (context) => {
      // Reading the signal opts into TanStack’s cancellation between pages.
      // The transport may still resolve the current request after navigation.
      const signal = cancelBetweenPages ? context.signal : undefined;
      const page = await fetchPage(kind, context.pageParam, MY_ACTIVITY_PAGE_SIZE);
      if (signal?.aborted) throw signal.reason;
      return page;
    },
    initialPageParam: null as string | null,
    // Keyset paging: the server hands back the cursor of the last row it returned.
    getNextPageParam: (lastPage) =>
      lastPage.has_more && lastPage.next_cursor ? lastPage.next_cursor : undefined,
    staleTime: 30_000,
  });
}
