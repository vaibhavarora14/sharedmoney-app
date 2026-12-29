import { assertEquals } from "jsr:@std/assert@1";
import {
  getLastEnteredTransactionCurrency,
  normalizeGroupCurrency,
  resolveGroupDefaultCurrency,
  type GroupCurrencyTransaction,
} from "./groupCurrency.ts";
import { assertRejects } from "jsr:@std/assert@1";
import { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../hooks/queryKeys.ts";
import {
  loadGroupLastTransactionCurrency,
  readGroupFormDefaultCurrency,
} from "./groupCurrency.ts";

const GROUP_A = "group-a";
const GROUP_B = "group-b";

function tx(
  overrides: Partial<GroupCurrencyTransaction> & Pick<GroupCurrencyTransaction, "id">
): GroupCurrencyTransaction {
  return {
    group_id: GROUP_A,
    currency: "USD",
    created_at: "2026-08-01T12:00:00.000Z",
    ...overrides,
  };
}

Deno.test("normalizeGroupCurrency uppercases valid codes and drops invalid ones", () => {
  assertEquals(normalizeGroupCurrency("eur"), "EUR");
  assertEquals(normalizeGroupCurrency(" INR "), "INR");
  assertEquals(normalizeGroupCurrency("us"), undefined);
  assertEquals(normalizeGroupCurrency(""), undefined);
  assertEquals(normalizeGroupCurrency(null), undefined);
});

Deno.test("empty group has no last entered currency", () => {
  assertEquals(getLastEnteredTransactionCurrency([], GROUP_A), undefined);
});

Deno.test("a single group transaction supplies its currency", () => {
  assertEquals(
    getLastEnteredTransactionCurrency([tx({ id: 1, currency: "eur" })], GROUP_A),
    "EUR",
  );
});

Deno.test("latest created_at wins even when the expense date would rank differently", () => {
  const transactions = [
    tx({
      id: 10,
      currency: "USD",
      created_at: "2026-08-01T10:00:00.000Z",
    }),
    tx({
      id: 11,
      currency: "EUR",
      created_at: "2026-08-31T09:00:00.000Z",
    }),
    tx({
      id: 12,
      currency: "GBP",
      created_at: "2026-08-15T18:00:00.000Z",
    }),
  ];

  assertEquals(getLastEnteredTransactionCurrency(transactions, GROUP_A), "EUR");
});

Deno.test("higher id wins when created_at timestamps match", () => {
  const createdAt = "2026-08-31T12:00:00.000Z";
  const transactions = [
    tx({ id: 21, currency: "USD", created_at: createdAt }),
    tx({ id: 24, currency: "JPY", created_at: createdAt }),
    tx({ id: 22, currency: "EUR", created_at: createdAt }),
  ];

  assertEquals(getLastEnteredTransactionCurrency(transactions, GROUP_A), "JPY");
});

Deno.test("last entered currency is specific to the requested group", () => {
  const transactions = [
    tx({
      id: 1,
      group_id: GROUP_A,
      currency: "INR",
      created_at: "2026-08-01T10:00:00.000Z",
    }),
    tx({
      id: 99,
      group_id: GROUP_B,
      currency: "EUR",
      created_at: "2026-08-31T10:00:00.000Z",
    }),
    tx({
      id: 2,
      group_id: GROUP_A,
      currency: "USD",
      created_at: "2026-08-20T10:00:00.000Z",
    }),
  ];

  assertEquals(getLastEnteredTransactionCurrency(transactions, GROUP_A), "USD");
  assertEquals(getLastEnteredTransactionCurrency(transactions, GROUP_B), "EUR");
});

Deno.test("rows without group_id still count for a group-scoped feed", () => {
  const transactions = [
    tx({
      id: 5,
      group_id: undefined,
      currency: "CAD",
      created_at: "2026-08-31T10:00:00.000Z",
    }),
  ];

  assertEquals(getLastEnteredTransactionCurrency(transactions, GROUP_A), "CAD");
});

Deno.test("invalid currencies are skipped in favor of the next latest valid row", () => {
  const transactions = [
    tx({
      id: 8,
      currency: "USD",
      created_at: "2026-08-01T10:00:00.000Z",
    }),
    tx({
      id: 9,
      currency: "nope",
      created_at: "2026-08-31T10:00:00.000Z",
    }),
  ];

  assertEquals(getLastEnteredTransactionCurrency(transactions, GROUP_A), "USD");
});

Deno.test("resolveGroupDefaultCurrency prefers the dedicated latest currency over the feed", () => {
  assertEquals(
    resolveGroupDefaultCurrency({
      groupId: GROUP_A,
      latestCurrency: "eur",
      feedTransactions: [tx({ id: 1, currency: "USD" })],
      fallbackCurrency: "INR",
    }),
    "EUR",
  );
});

Deno.test("resolveGroupDefaultCurrency falls back to the group feed then the app default", () => {
  assertEquals(
    resolveGroupDefaultCurrency({
      groupId: GROUP_A,
      latestCurrency: null,
      feedTransactions: [tx({ id: 1, currency: "GBP" })],
      fallbackCurrency: "INR",
    }),
    "GBP",
  );

  assertEquals(
    resolveGroupDefaultCurrency({
      groupId: GROUP_A,
      latestCurrency: null,
      feedTransactions: [tx({ id: 1, group_id: GROUP_B, currency: "EUR" })],
      fallbackCurrency: "INR",
    }),
    "INR",
  );
});

// #792: the group's last currency always comes from the server and the app
// default is never remembered as a group's currency. These drive the query the
// way useGroupLastTransactionCurrency does and read the default the way
// getGroupFormDefaultCurrency does.

const APP_DEFAULT = "INR";

type FakeServer = {
  currency: string | null;
  fail: boolean;
  calls: number;
};

function fakeServer(currency: string | null): FakeServer {
  return { currency, fail: false, calls: 0 };
}

function fakeFetch(server: FakeServer) {
  return (groupId: string): Promise<string | null> => {
    server.calls += 1;
    if (groupId !== GROUP_A) return Promise.resolve(null);
    if (server.fail) return Promise.reject(new Error("network down"));
    return Promise.resolve(server.currency);
  };
}

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function loadLastCurrency(
  client: QueryClient,
  server: FakeServer,
  staleTime = 30_000,
): Promise<string | null> {
  return client.fetchQuery({
    queryKey: queryKeys.lastGroupTransactionCurrency(GROUP_A),
    queryFn: () => loadGroupLastTransactionCurrency(GROUP_A, fakeFetch(server)),
    staleTime,
  });
}

async function refresh(client: QueryClient, server: FakeServer): Promise<string | null> {
  await client.invalidateQueries({
    queryKey: queryKeys.lastGroupTransactionCurrency(GROUP_A),
    refetchType: "none",
  });
  return loadLastCurrency(client, server, 0);
}

function remembered(client: QueryClient): string | null | undefined {
  return client.getQueryData<string | null>(
    queryKeys.lastGroupTransactionCurrency(GROUP_A),
  );
}

function formDefault(client: QueryClient): string {
  return readGroupFormDefaultCurrency(client, GROUP_A, APP_DEFAULT);
}

function seedFeed(client: QueryClient, items: GroupCurrencyTransaction[]) {
  client.setQueryData(queryKeys.transactionsFeed(GROUP_A), {
    pages: [{ items, has_more: false, next_cursor: null }],
    pageParams: [null],
  });
}

// A page of 30 USD bills dated 1 to 30 Sep, entered in that order.
function usdPageOf30(): GroupCurrencyTransaction[] {
  return Array.from({ length: 30 }, (_, i) =>
    tx({
      id: 100 + i,
      currency: "USD",
      created_at: `2026-09-${String(i + 1).padStart(2, "0")}T10:00:00.000Z`,
    }));
}

Deno.test("#792 nothing loaded, server says USD: remembers USD and form starts in USD", async () => {
  const client = newClient();
  const server = fakeServer("USD");

  assertEquals(await loadLastCurrency(client, server), "USD");
  assertEquals(server.calls, 1);
  assertEquals(remembered(client), "USD");
  assertEquals(formDefault(client), "USD");
});

Deno.test("#792 loaded feed with a USD bill, server says USD: USD", async () => {
  const client = newClient();
  seedFeed(client, [tx({ id: 1, currency: "USD" })]);
  const server = fakeServer("USD");

  assertEquals(await loadLastCurrency(client, server), "USD");
  assertEquals(server.calls, 1);
  assertEquals(formDefault(client), "USD");
});

Deno.test("#792 group with no bills: remembers null and form starts in INR", async () => {
  const client = newClient();
  const server = fakeServer(null);

  assertEquals(await loadLastCurrency(client, server), null);
  assertEquals(remembered(client), null);
  assertEquals(formDefault(client), "INR");
});

Deno.test("#792 the server's answer is normalized and an invalid code is not remembered", async () => {
  const client = newClient();

  assertEquals(await loadLastCurrency(client, fakeServer(" usd ")), "USD");
  assertEquals(await refresh(client, fakeServer("dollars")), null);
  assertEquals(formDefault(client), "INR");
});

Deno.test("#792 server request fails: nothing remembered, form falls back to the feed, then INR", async () => {
  const client = newClient();
  const server = fakeServer("USD");
  server.fail = true;

  await assertRejects(() => loadLastCurrency(client, server), Error, "network down");
  assertEquals(remembered(client), undefined);
  assertEquals(formDefault(client), "INR");

  seedFeed(client, [tx({ id: 1, currency: "GBP" })]);
  assertEquals(formDefault(client), "GBP");

  // Tried again on the next refresh.
  server.fail = false;
  assertEquals(await refresh(client, server), "USD");
  assertEquals(server.calls, 2);
  assertEquals(formDefault(client), "USD");
});

Deno.test("#792 a failed refresh keeps the last good value and never stores INR", async () => {
  const client = newClient();
  const server = fakeServer("USD");
  assertEquals(await loadLastCurrency(client, server), "USD");

  server.fail = true;
  await assertRejects(() => refresh(client, server), Error, "network down");
  assertEquals(remembered(client), "USD");
  assertEquals(formDefault(client), "USD");
});

Deno.test("#792 after a refresh the value stays USD, no INR read back", async () => {
  const client = newClient();
  const server = fakeServer("USD");

  assertEquals(await loadLastCurrency(client, server), "USD");
  assertEquals(await refresh(client, server), "USD");
  assertEquals(await refresh(client, server), "USD");
  assertEquals(server.calls, 3);
  assertEquals(remembered(client), "USD");
  assertEquals(formDefault(client), "USD");
});

Deno.test("#792 more than 30 bills, EUR entered last but dated before the loaded page: EUR, also after refresh", async () => {
  const client = newClient();
  // The loaded page holds the newest-dated 30 bills, all USD; the EUR bill
  // entered last is dated in August, so it is on a later page.
  seedFeed(client, usdPageOf30());
  assertEquals(formDefault(client), "USD"); // what the list alone would say

  const server = fakeServer("EUR");
  assertEquals(await loadLastCurrency(client, server), "EUR");
  assertEquals(formDefault(client), "EUR");

  assertEquals(await refresh(client, server), "EUR");
  assertEquals(formDefault(client), "EUR");
});

Deno.test("#792 saving an EUR bill dated before the loaded page: next default EUR, also after refresh", async () => {
  const client = newClient();
  seedFeed(client, usdPageOf30());
  const server = fakeServer("USD");
  assertEquals(await loadLastCurrency(client, server), "USD");

  // What the create mutation does on save: remember the saved currency.
  // The backdated bill is outside the loaded page, so the feed stays all USD.
  client.setQueryData(queryKeys.lastGroupTransactionCurrency(GROUP_A), "EUR");
  assertEquals(formDefault(client), "EUR");

  // The save invalidates the last currency; the server now knows the EUR bill.
  server.currency = "EUR";
  assertEquals(await refresh(client, server), "EUR");
  assertEquals(formDefault(client), "EUR");
});

Deno.test("#792 saving an EUR bill makes the next default EUR", async () => {
  const client = newClient();
  seedFeed(client, [tx({ id: 1, currency: "USD" })]);
  const server = fakeServer("USD");
  assertEquals(await loadLastCurrency(client, server), "USD");

  client.setQueryData(queryKeys.lastGroupTransactionCurrency(GROUP_A), "EUR");
  assertEquals(formDefault(client), "EUR");
});
