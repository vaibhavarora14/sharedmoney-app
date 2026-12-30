import { assertEquals } from "jsr:@std/assert@1";
import { deliverBudgetAlerts } from "./budget-delivery.ts";

const hint = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
const address = "ExpoPushToken[synthetic_fixture]";

Deno.test("S7–S10/S13 generic delivery has no threshold, group, status, amount or fallback", async () => {
  const messages: unknown[] = [];
  await deliverBudgetAlerts({
    reserve: () => Promise.resolve([hint, hint, second]),
    claim: () => Promise.resolve(address),
    handoff: (content) => {
      messages.push(content);
      return Promise.reject(new Error("uncertain"));
    },
  });
  assertEquals(messages, [{
    to: address,
    title: "Budget update",
    body: "Open the app to check the latest status.",
    data: { event: "group_budget", hint },
  }]);
});

Deno.test("S21/S22/S35 suppress malformed hints, revoked destinations and unknown outcomes", async () => {
  let claims = 0;
  let sends = 0;
  for (const reserve of [
    () => Promise.resolve([]),
    () => Promise.reject(new Error("no reply")),
    () => Promise.resolve(["https://example.invalid/group", hint, second]),
  ]) {
    await deliverBudgetAlerts({
      reserve,
      claim: (id) => {
        claims++;
        return id === hint ? Promise.resolve(null) : Promise.reject(new Error("offline"));
      },
      handoff: async () => { sends++; },
    });
  }
  assertEquals([claims, sends], [2, 0]);
});
