import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import type { MyActivityItem, MyActivityKind, MyActivityPage } from "../types.ts";
import { myActivityPath, myActivityQueryOptions } from "./myActivityQuery.ts";
import { queryKeys } from "./queryKeys.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const row = (id: string) => ({ id, group_id: "g", group_name: "G", group_kind: "standard" } as MyActivityItem);

Deno.test("my activity pages with the keyset cursor until has_more is false", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const calls: Array<[MyActivityKind, string | null, number]> = [];
  const pages: Record<string, MyActivityPage> = {
    first: { activities: [row("1"), row("2")], has_more: true, next_cursor: "cur-2" },
    "cur-2": { activities: [row("3")], has_more: true, next_cursor: "cur-3" },
    "cur-3": { activities: [row("4")], has_more: false, next_cursor: null },
  };
  const options = myActivityQueryOptions("user-1", "bills", async (kind, cursor, limit) => {
    calls.push([kind, cursor, limit]);
    return pages[cursor ?? "first"];
  });
  try {
    const observer = new InfiniteQueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => {});
    await observer.refetch();
    assert(observer.getCurrentResult().hasNextPage, "first page should allow more");
    await observer.fetchNextPage();
    const last = await observer.fetchNextPage();
    const ids = last.data?.pages.flatMap((p) => p.activities.map((a) => a.id)).join(",");
    assert(ids === "1,2,3,4", `flattened rows wrong: ${ids}`);
    assert(!last.hasNextPage, "paging should stop on the last page");
    assert(
      JSON.stringify(calls.map((c) => c[1])) === JSON.stringify([null, "cur-2", "cur-3"]),
      `wrong cursors ${JSON.stringify(calls)}`,
    );
    assert(calls.every((c) => c[0] === "bills" && c[2] === 50), "kind and limit must be forwarded");
    unsubscribe();
    observer.destroy();
  } finally {
    client.clear();
  }
});

Deno.test("my activity stops when has_more is true but no cursor is returned", () => {
  const options = myActivityQueryOptions("user-1", "all", async () => ({ activities: [], has_more: false, next_cursor: null }));
  const next = options.getNextPageParam(
    { activities: [row("1")], has_more: true, next_cursor: null },
    [],
    null,
    [],
  );
  assert(next === undefined, "no cursor means no next page");
});

Deno.test("my activity key holds the user and kind, and the root invalidates every kind", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const allKey = myActivityQueryOptions("user-1", "all", async () => ({ activities: [], has_more: false, next_cursor: null })).queryKey;
  const payKey = myActivityQueryOptions("user-1", "payments", async () => ({ activities: [], has_more: false, next_cursor: null })).queryKey;
  assert(JSON.stringify(allKey) === JSON.stringify(["myActivity", "user-1", "all"]), "key shape");
  assert(JSON.stringify(allKey) !== JSON.stringify(payKey), "kinds must not share a cache entry");
  assert(
    JSON.stringify(myActivityQueryOptions("user-2", "all", async () => ({ activities: [], has_more: false, next_cursor: null })).queryKey) !==
      JSON.stringify(allKey),
    "users must not share a cache entry",
  );
  client.setQueryData(allKey, { pages: [], pageParams: [] });
  client.setQueryData(payKey, { pages: [], pageParams: [] });
  client.setQueryData(queryKeys.activity("g"), { activities: [], total: 0, has_more: false });
  await client.invalidateQueries({ queryKey: queryKeys.myActivityRoot });
  assert(client.getQueryState(allKey)?.isInvalidated, "all not invalidated");
  assert(client.getQueryState(payKey)?.isInvalidated, "payments not invalidated");
  assert(!client.getQueryState(queryKeys.activity("g"))?.isInvalidated, "per-group key must be untouched");
  client.clear();
});

Deno.test("my activity path encodes limit, kind and cursor", () => {
  assert(myActivityPath("all", null) === "/activity?limit=50&kind=all", myActivityPath("all", null));
  assert(
    myActivityPath("payments", "abc_-", 20) === "/activity?limit=20&kind=payments&before=abc_-",
    myActivityPath("payments", "abc_-", 20),
  );
});
