import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { Balance } from "../types";
import {
  groupListDenseAmountText,
  groupListDenseSubline,
  isViewerGroupSettled,
  partitionActiveGroupsBySettlement,
  resolveGroupListBalanceDisplay,
  shellGroupsWithoutBills,
} from "./groupListBalanceDisplay.ts";

function balance(
  userId: string,
  amount: number,
  currency = "INR",
): Balance {
  return {
    user_id: userId,
    participant_id: `p-${userId}`,
    amount,
    currency,
    full_name: userId,
  };
}

Deno.test("loading never reads as even or settled", () => {
  const display = resolveGroupListBalanceDisplay({
    loading: true,
    balances: [balance("me", 0)],
    currentUserId: "me",
  });
  assertEquals(display.kind, "loading");
  assertEquals(groupListDenseSubline(display), "");
});

Deno.test("viewer net zero is even / Settled", () => {
  const display = resolveGroupListBalanceDisplay({
    balances: [balance("me", 0), balance("asha", 0)],
    currentUserId: "me",
  });
  assertEquals(display.kind, "even");
  assertEquals(groupListDenseSubline(display), "Settled");
  assertEquals(groupListDenseAmountText(display), "");
});

Deno.test("owed and owe sublines keep the amount on the side", () => {
  const owed = resolveGroupListBalanceDisplay({
    balances: [balance("me", 2250)],
    currentUserId: "me",
  });
  assertEquals(owed.kind, "amount");
  if (owed.kind !== "amount") return;
  assertEquals(groupListDenseSubline(owed), "You're owed");
  assertEquals(groupListDenseAmountText(owed).includes("2,250"), true);

  const owe = resolveGroupListBalanceDisplay({
    balances: [balance("me", -800)],
    currentUserId: "me",
  });
  assertEquals(groupListDenseSubline(owe), "You owe");
});

Deno.test("missing group after balances resolve is treated as settled", () => {
  assertEquals(isViewerGroupSettled(undefined, "me"), true);
  assertEquals(isViewerGroupSettled([balance("me", 12)], "me"), false);
  assertEquals(isViewerGroupSettled([balance("me", 0.004)], "me"), true);
});

Deno.test("settled groups fold only after balances are ready", () => {
  const groups = [{ id: "open" }, { id: "even" }];
  const balances = [
    { group_id: "open", balances: [balance("me", 40)] },
    { group_id: "even", balances: [balance("me", 0)] },
  ];
  const waiting = partitionActiveGroupsBySettlement(groups, balances, "me", false);
  assertEquals(waiting.openGroups.map((group) => group.id), ["open", "even"]);
  assertEquals(waiting.settledGroups.length, 0);

  const ready = partitionActiveGroupsBySettlement(groups, balances, "me", true);
  assertEquals(ready.openGroups.map((group) => group.id), ["open"]);
  assertEquals(ready.settledGroups.map((group) => group.id), ["even"]);
});

Deno.test("shell: a group with no bills stays active; settled needs bills", () => {
  const activity = { action: "added" };
  const groups = [
    { id: "empty", last_activity: null },
    { id: "open", last_activity: activity },
    { id: "settled", last_activity: activity },
    { id: "unknown" },
  ];
  const balances = [
    { group_id: "empty", balances: [] },
    { group_id: "open", balances: [balance("me", 25)] },
    { group_id: "settled", balances: [balance("me", 0)] },
    { group_id: "unknown", balances: [balance("me", 0)] },
  ];
  const ready = shellGroupsWithoutBills(
    groups,
    partitionActiveGroupsBySettlement(groups, balances, "me", true),
    true,
  );
  assertEquals(ready.openGroups.map((group) => group.id), ["empty", "open"]);
  assertEquals(ready.settledGroups.map((group) => group.id), ["settled", "unknown"]);
  assertEquals([...ready.noBillGroupIds], ["empty"]);

  const waiting = shellGroupsWithoutBills(
    groups,
    partitionActiveGroupsBySettlement(groups, balances, "me", false),
    false,
  );
  assertEquals(waiting.openGroups.map((group) => group.id), ["empty", "open", "settled", "unknown"]);
  assertEquals(waiting.settledGroups.length, 0);
  assertEquals([...waiting.noBillGroupIds], ["empty"]);

  // Stale cache: no history yet, but a balance already shows. Keep the balance row.
  const stale = [{ id: "fresh", last_activity: null }];
  const staleResult = shellGroupsWithoutBills(
    stale,
    partitionActiveGroupsBySettlement(stale, [{ group_id: "fresh", balances: [balance("me", -10)] }], "me", true),
    true,
  );
  assertEquals(staleResult.openGroups.map((group) => group.id), ["fresh"]);
  assertEquals(staleResult.noBillGroupIds.size, 0);
});

Deno.test("secondary amounts keep their sign and exclude other members and zero balances", () => {
  const balances = [balance("me",500),balance("me",-40,"USD"),balance("other",9000,"GBP"),balance("me",0,"EUR")];
  const currentUserId = "me";
  const display = resolveGroupListBalanceDisplay({balances,currentUserId});
  assertEquals(display.kind === "amount" && display.addition,"also −$40");
  const many = resolveGroupListBalanceDisplay({balances:[...balances,balance("me",20,"EUR")],currentUserId});
  assertEquals(many.kind === "amount" && many.addition,"2 more currencies");
});

Deno.test("unconvertible debt keeps its negative sign beside a positive unified balance", () => {
  const display = resolveGroupListBalanceDisplay({
    balances: [balance("me", 500), balance("me", -40, "USD")],
    currentUserId: "me", unifyEnabled: true, settlementCurrency: "INR",
    rateBook: { usdRates: { USD: 1 }, overrides: {} },
  });
  if (display.kind !== "amount") throw Error("expected two balances");
  assertEquals(display.addition, "also −$40");
  assertEquals(display.headline, "₹500");
});
