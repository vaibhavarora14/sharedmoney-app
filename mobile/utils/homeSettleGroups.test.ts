import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { homeSettleGroups } from "./homeSettleGroups.ts";

Deno.test("home settle lists each group with the viewer's plan line", () => {
  const rows = homeSettleGroups([
    {
      groupId: "g-goa",
      user_status: "active",
      groupName: "Goa trip",
      balances: [
        { user_id: "u-you", participant_id: "p-you", full_name: "You", amount: 2250, currency: "INR" },
        { user_id: "u-asha", participant_id: "p-asha", full_name: "Asha Rao", amount: -2250, currency: "INR" },
        { user_id: "u-rohan", participant_id: "p-rohan", full_name: "Rohan Iyer", amount: 800, currency: "INR" },
        { user_id: "u-meera", participant_id: "p-meera", full_name: "Meera Shah", amount: -800, currency: "INR" },
      ],
    },
    {
      groupId: "g-flat",
      user_status: "active",
      groupName: "Flat 4B",
      balances: [
        { user_id: "u-you", participant_id: "p-you", full_name: "You", amount: -640, currency: "INR" },
        { user_id: "u-asha", participant_id: "p-asha", full_name: "Asha Rao", amount: 640, currency: "INR" },
      ],
    },
    {
      groupId: "g-settled",
      user_status: "active",
      groupName: "Book club",
      balances: [
        { user_id: "u-you", participant_id: "p-you", full_name: "You", amount: 0, currency: "INR" },
        { user_id: "u-meera", participant_id: "p-meera", full_name: "Meera Shah", amount: 0, currency: "INR" },
      ],
    },
  ], "u-you", "p-you");
  assertEquals(rows.map((row) => row.groupName), ["Goa trip", "Flat 4B"]);
  assertEquals(`${rows[0].payment.from.name}→${rows[0].payment.to.name}`, "Asha Rao→You");
  assertEquals(`${rows[1].payment.from.name}→${rows[1].payment.to.name}`, "You→Asha Rao");
});

Deno.test("home settle excludes left, invited and unknown memberships without changing balances", () => {
  const balances = [
    { user_id: "you", participant_id: "p-you", amount: -25, currency: "INR" },
    { user_id: "other", participant_id: "p-other", amount: 25, currency: "INR" },
  ];
  const groups = (["active", "left", "invited", undefined] as const).map((user_status) => ({
    groupId: String(user_status), groupName: String(user_status), user_status, balances,
  }));
  assertEquals(homeSettleGroups(groups, "you").map((row) => row.groupId), ["active"]);
  assertEquals(groups.length, 4);
  assertEquals(groups[1].balances, balances);
});
