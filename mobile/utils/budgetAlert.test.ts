import { assertEquals } from "jsr:@std/assert@1";
import { openBudgetAlert } from "./budgetAlert.ts";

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
