import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createBindRequester, createRevokeRequester } from "./budgetAlertApi.ts";
import type { BindRequest } from "./budgetAlertInstallation.ts";

const REQUEST: BindRequest = {
  installation_id: "00000000-0000-4000-8000-000000000001",
  installation_key: "A".repeat(43),
  seq: 3,
  push_token: "ExponentPushToken[synthetic]",
  platform: "android",
  alert_contract: 1,
};
const SECRET = btoa(String.fromCharCode(...new Array(32).fill(7)));

function errorWith(status?: number, code?: string): Error {
  return Object.assign(new Error("x"), { status, code });
}

Deno.test("bind sends the alert_installation action with the throw policy", async () => {
  let seen: { endpoint: string; body: unknown; method?: string; policy: string } | null = null;
  const bind = createBindRequester(async (endpoint, options, policy) => {
    seen = { endpoint, body: JSON.parse(String(options.body)), method: options.method, policy };
    return new Response(JSON.stringify({ status: "bound", hint_secret: SECRET }), { status: 200 });
  });
  assertEquals(await bind(REQUEST), { ok: true, hintSecret: SECRET });
  assertEquals(seen, {
    endpoint: "/notifications",
    method: "PUT",
    policy: "throw",
    body: { action: "alert_installation", ...REQUEST },
  });
});

Deno.test("bind maps confirmed, errors and odd bodies", async () => {
  const respond = (body: unknown, status = 200) =>
    createBindRequester(async () => new Response(JSON.stringify(body), { status }));
  assertEquals(await respond({ status: "confirmed", hint_secret: SECRET })(REQUEST), { ok: true, hintSecret: SECRET });
  assertEquals(await respond({ status: "other" })(REQUEST), { ok: false, status: 200, code: null });
  const thrower = (error: unknown) => createBindRequester(() => Promise.reject(error));
  assertEquals(await thrower(errorWith(409, "ALERT_INSTALLATION_KEY_MISMATCH"))(REQUEST), {
    ok: false,
    status: 409,
    code: "ALERT_INSTALLATION_KEY_MISMATCH",
  });
  assertEquals(await thrower(errorWith(404, "NOT_FOUND"))(REQUEST), { ok: false, status: 404, code: "NOT_FOUND" });
  assertEquals(await thrower(errorWith(401))(REQUEST), { ok: false, status: 401, code: null });
  assertEquals(await thrower(new Error("network"))(REQUEST), { ok: false, status: null, code: null });
  assertEquals(await thrower(null)(REQUEST), { ok: false, status: null, code: null });
});

Deno.test("revoke posts to the sessionless endpoint without credentials", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const revoke = createRevokeRequester({
    apiUrl: "https://api.example.test/functions/v1",
    appVersion: "9.9.9",
    fetchImpl: async (url, init) => {
      seen = { url: String(url), init: init ?? {} };
      return new Response(null, { status: 204 });
    },
  });
  assertEquals(await revoke({ installation_id: "id-1", installation_key: "k", seq: 4 }), 204);
  const captured = seen as unknown as { url: string; init: RequestInit };
  assertEquals(captured.url, "https://api.example.test/functions/v1/alert-installation-revoke");
  assertEquals(captured.init.method, "POST");
  assertEquals(captured.init.headers, { "Content-Type": "application/json", "X-App-Version": "9.9.9" });
  assertEquals(JSON.parse(String(captured.init.body)), { installation_id: "id-1", installation_key: "k", seq: 4 });
});

Deno.test("revoke rejects when offline, unconfigured or timed out", async () => {
  await assertRejects(() =>
    createRevokeRequester({ apiUrl: "https://x.test", fetchImpl: () => Promise.reject(new TypeError("offline")) })({
      installation_id: "i",
      installation_key: "k",
      seq: 1,
    })
  );
  await assertRejects(() => createRevokeRequester({ apiUrl: undefined })({ installation_id: "i", installation_key: "k", seq: 1 }));
  await assertRejects(() =>
    createRevokeRequester({
      apiUrl: "https://x.test",
      timeoutMs: 5,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => (init as { signal?: AbortSignal } | undefined)?.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    })({ installation_id: "i", installation_key: "k", seq: 1 })
  );
});
