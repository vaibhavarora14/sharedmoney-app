import { assertEquals } from "jsr:@std/assert@1";
import { encodeMyActivityCursor, type MyActivityQuery } from "./load-my-activity.ts";
import type { MyActivityLoader } from "./my-activity-handler.ts";

// error-handler reads these at import time.
Deno.env.set("SUPABASE_URL", Deno.env.get("SUPABASE_URL") || "http://127.0.0.1:54321");
Deno.env.set("SUPABASE_ANON_KEY", Deno.env.get("SUPABASE_ANON_KEY") || "test-anon-key");

const { handleMyActivityRequest } = await import("./my-activity-handler.ts");

const H2 = "d1d1d1d1-0000-4000-8000-000000000002";

async function respond(query: string, loaded?: Awaited<ReturnType<MyActivityLoader>>) {
  const seen: MyActivityQuery[] = [];
  const response = await handleMyActivityRequest(new URLSearchParams(query), (parsed) => {
    seen.push(parsed);
    return Promise.resolve(loaded ?? { kind: "ok", body: { activities: [], has_more: false, next_cursor: null } });
  });
  return { response, seen, body: await response.json() };
}

Deno.test("handler: parsed limit, cursor and kind reach the loader", async () => {
  const cursor = encodeMyActivityCursor({ changed_at: "2026-12-15T10:12:00", id: H2 });
  const { response, seen, body } = await respond(`limit=20&kind=payments&before=${cursor}`);
  assertEquals(response.status, 200);
  assertEquals(seen, [{ limit: 20, kind: "payments", cursor: { changed_at: "2026-12-15T10:12:00", id: H2 } }]);
  assertEquals(body, { activities: [], has_more: false, next_cursor: null });
});

Deno.test("handler: bad cursor or kind is a 400 and never calls the loader", async () => {
  for (const query of ["before=%%%", "kind=needs_you", "limit=ten"]) {
    const { response, seen, body } = await respond(query);
    assertEquals(response.status, 400, query);
    assertEquals(body.code, "VALIDATION_ERROR");
    assertEquals(seen.length, 0);
  }
});

Deno.test("handler: a missing function is a clean 503; RPC errors are error responses", async () => {
  const missing = await respond("", { kind: "unavailable" });
  assertEquals(missing.response.status, 503);
  assertEquals(missing.body.code, "NOT_AVAILABLE");
  const failed = await respond("", { kind: "error", error: new Error("boom"), context: "test" });
  assertEquals(failed.response.status, 500);
  assertEquals(typeof failed.body.error, "string");
});
