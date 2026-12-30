import { assertEquals } from "jsr:@std/assert@1";
import { budgetBoundary, openBudgetAlert } from "./budgetAlert.ts";

const data = { event: "group_budget", hint: "00000000-0000-4000-8000-000000000001" };
for (const mode of ["good", "denied", "departed", "offline", "switched", "extra", "expired"]) {
  Deno.test("S22/S29 delayed budget alert: " + mode, async () => {
    const calls: string[] = [];
    let active = true;
    let round = 0;
    await openBudgetAlert(mode === "extra" ? { ...data, group_id: "fixture" } : data, {
      cover() { calls.push("cover"); },
      stillCurrent: () => active,
      async verify() {
        calls.push("verify");
        if (mode === "offline") throw new Error("offline");
        if (mode === "denied" || mode === "expired" || (mode === "departed" && ++round === 2)) return null;
        return "fixture";
      },
      async fetchFresh(id) {
        calls.push("fetch");
        if (mode === "switched") active = false;
        return id;
      },
      show() { calls.push("show"); },
      neutral() { calls.push("neutral"); },
    });
    const expected = mode === "good" ? ["verify", "fetch", "verify", "show"] :
      mode === "departed" ? ["verify", "fetch", "verify", "neutral"] :
      mode === "switched" ? ["verify", "fetch"] :
      mode === "extra" ? ["neutral"] : ["verify", "neutral"];
    assertEquals(calls, ["cover", ...expected]);
  });
}

const account = { user: { id: "one" } };
const detail = {
  id: "new", kind: "standard", user_status: "active",
  members: [{ user_id: "one", status: "active" }],
};
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
function harness(group = detail) {
  const calls: string[] = [];
  let hidden = true;
  const boundary = budgetBoundary<typeof detail>({
    cover(value) { hidden = value; },
    replace(value) {
      if (!hidden) throw new Error("preview");
      calls.push(value?.id ?? "neutral");
    },
    async verify() { calls.push("verify"); return "new"; },
    async fresh() { calls.push("fresh"); return group; },
  });
  return { boundary, calls, hidden: () => hidden };
}

Deno.test("N3 cold restoration waits behind cover, warm and repeated taps reverify", async () => {
  const { boundary, hidden, calls } = harness();
  boundary.tap(data);
  boundary.resume();
  assertEquals([hidden(), calls.length], [true, 0]);
  boundary.access(account);
  await settle();
  for (let i = 0; i < 2; i++) {
    assertEquals(hidden(), false);
    boundary.pause();
    assertEquals(hidden(), true);
    boundary.tap(data);
    boundary.resume();
    assertEquals(hidden(), true);
    await settle();
  }
  assertEquals(calls, Array(3).fill(["verify", "fresh", "verify", "new"]).flat());
  boundary.dispose();
});

for (const group of [{ ...detail, id: "other" }, { ...detail, kind: "direct" },
  { ...detail, user_status: "left" }, { ...detail, members: [] }]) {
  Deno.test("N3 fresh detail mismatch " + [group.id, group.kind, group.user_status, group.members.length], async () => {
    const { boundary, calls } = harness(group);
    boundary.access(account);
    boundary.resume();
    boundary.tap(data);
    await settle();
    assertEquals(calls, ["verify", "fresh", "neutral"]);
    boundary.dispose();
  });
}

for (const mode of ["sign-out", "new session", "pause", "replacement", "dispose", "another account"]) {
  Deno.test("N3 invalidates in-flight response on " + mode, async () => {
    const { boundary, calls, hidden } = harness();
    boundary.access(account);
    boundary.resume();
    boundary.tap(data);
    await Promise.resolve();
    if (mode === "pause") boundary.pause();
    else if (mode === "replacement") boundary.tap({ ...data, route: "settle" });
    else if (mode === "dispose") boundary.dispose();
    else boundary.access(mode === "sign-out" ? null :
      mode === "new session" ? { ...account } : { user: { id: "two" } });
    await settle();
    assertEquals(calls, ["verify", "fresh", ...(mode === "dispose" ? [] : ["neutral"])]);
    assertEquals(hidden(), mode === "pause" || mode === "dispose");
    boundary.dispose();
  });
}
