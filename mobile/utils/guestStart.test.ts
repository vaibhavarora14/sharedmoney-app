import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  canStartGuestSession,
  GUEST_START_CAPTCHA_MESSAGE,
  GUEST_START_FAILED_MESSAGE,
  GUEST_START_RATE_LIMIT_MESSAGE,
  GUEST_START_UNAVAILABLE_MESSAGE,
  GuestStartError,
  type GuestStartTokens,
  guestStartErrorFromResponse,
  parseGuestStartTokens,
  requestGuestStart,
  startGuestSession,
} from "./guestStart.ts";

const API_URL = "https://project.example/functions/v1";
const TOKENS: GuestStartTokens = { access_token: "access", refresh_token: "refresh" };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ---------------------------------------------------------------------------
// Platform gate
// ---------------------------------------------------------------------------

Deno.test("guest start is offered only on web with a Turnstile site key", () => {
  assertEquals(canStartGuestSession("site-key", "web"), true);
  assertEquals(canStartGuestSession(undefined, "web"), false);
  assertEquals(canStartGuestSession("  ", "web"), false);
  assertEquals(canStartGuestSession("site-key", "ios"), false);
  assertEquals(canStartGuestSession("site-key", "android"), false);
});

// ---------------------------------------------------------------------------
// requestGuestStart
// ---------------------------------------------------------------------------

Deno.test("requestGuestStart posts the captcha token and returns only the tokens", async () => {
  let url = "";
  let init: RequestInit | undefined;
  const tokens = await requestGuestStart({
    apiUrl: API_URL,
    captchaToken: "turnstile-token",
    appVersion: "9.9.9",
    fetchImpl: (input, options) => {
      url = String(input);
      init = options;
      return Promise.resolve(jsonResponse({
        session: { ...TOKENS, expires_in: 3600, expires_at: 1, token_type: "bearer" },
      }));
    },
  });
  assertEquals(tokens, TOKENS);
  assertEquals(url, `${API_URL}/guest-start`);
  assertEquals(init?.method, "POST");
  assertEquals(JSON.parse(String(init?.body)), { captchaToken: "turnstile-token" });
  const headers = init?.headers as Record<string, string>;
  assertEquals(headers["X-App-Version"], "9.9.9");
  assertEquals("Authorization" in headers, false);
});

Deno.test("requestGuestStart maps server refusals to user-facing errors", async () => {
  const cases: Array<[number, unknown, string, string]> = [
    [404, { code: "GUEST_START_UNAVAILABLE" }, "GUEST_START_UNAVAILABLE", GUEST_START_UNAVAILABLE_MESSAGE],
    [503, { code: "GUEST_START_UNAVAILABLE" }, "GUEST_START_UNAVAILABLE", GUEST_START_UNAVAILABLE_MESSAGE],
    [403, { code: "CAPTCHA_FAILED" }, "CAPTCHA_FAILED", GUEST_START_CAPTCHA_MESSAGE],
    [400, { code: "CAPTCHA_REQUIRED" }, "CAPTCHA_FAILED", GUEST_START_CAPTCHA_MESSAGE],
    [429, { code: "GUEST_START_RATE_LIMITED" }, "RATE_LIMITED", GUEST_START_RATE_LIMIT_MESSAGE],
    [503, { code: "CAPTCHA_UNAVAILABLE" }, "GUEST_START_FAILED", GUEST_START_FAILED_MESSAGE],
    [502, { code: "GUEST_START_FAILED" }, "GUEST_START_FAILED", GUEST_START_FAILED_MESSAGE],
    [500, null, "GUEST_START_FAILED", GUEST_START_FAILED_MESSAGE],
  ];
  for (const [status, body, code, message] of cases) {
    const error = await assertRejects(
      () =>
        requestGuestStart({
          apiUrl: API_URL,
          captchaToken: "t",
          fetchImpl: () => Promise.resolve(jsonResponse(body, status)),
        }),
      GuestStartError,
    );
    assertEquals(error.code, code, `${status} ${JSON.stringify(body)}`);
    assertEquals(error.message, message);
    assertEquals(error.status, status);
  }
});

Deno.test("requestGuestStart: network failure, timeout, and missing config", async () => {
  const network = await assertRejects(
    () =>
      requestGuestStart({
        apiUrl: API_URL,
        captchaToken: "t",
        fetchImpl: () => Promise.reject(new TypeError("Network request failed")),
      }),
    GuestStartError,
  );
  assertEquals(network.code, "NETWORK_ERROR");

  const timeout = await assertRejects(
    () =>
      requestGuestStart({
        apiUrl: API_URL,
        captchaToken: "t",
        timeoutMs: 10,
        fetchImpl: (_input, init) =>
          new Promise((_resolve, reject) => {
            (init as { signal?: AbortSignal } | undefined)?.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")));
          }),
      }),
    GuestStartError,
  );
  assertEquals(timeout.code, "TIMEOUT_ERROR");

  const missing = await assertRejects(
    () => requestGuestStart({ apiUrl: undefined, captchaToken: "t", fetchImpl: () => Promise.reject(new Error("no call")) }),
    GuestStartError,
  );
  assertEquals(missing.code, "GUEST_START_UNAVAILABLE");
});

Deno.test("a 200 without both tokens is a failure, not a half session", () => {
  for (const payload of [null, {}, { session: null }, { session: { access_token: "a" } }, { session: { access_token: "a", refresh_token: "" } }]) {
    let threw = false;
    try {
      parseGuestStartTokens(payload);
    } catch (error) {
      threw = error instanceof GuestStartError && error.code === "GUEST_START_FAILED";
    }
    assert(threw, JSON.stringify(payload));
  }
  assertEquals(guestStartErrorFromResponse(404, null).code, "GUEST_START_UNAVAILABLE");
  assertEquals(guestStartErrorFromResponse(504, null).code, "TIMEOUT_ERROR");
});

// ---------------------------------------------------------------------------
// startGuestSession (AuthContext.signInAnonymously flow)
// ---------------------------------------------------------------------------

function flowDeps(overrides: Partial<Parameters<typeof startGuestSession>[0]> = {}) {
  const calls = { captcha: 0, post: [] as string[], setSession: [] as GuestStartTokens[] };
  const deps: Parameters<typeof startGuestSession>[0] = {
    platform: "web",
    siteKey: "site-key",
    getCaptchaToken: () => {
      calls.captcha += 1;
      return Promise.resolve("turnstile-token");
    },
    postGuestStart: (token) => {
      calls.post.push(token);
      return Promise.resolve(TOKENS);
    },
    setSession: (tokens) => {
      calls.setSession.push(tokens);
      return Promise.resolve({ error: null });
    },
    ...overrides,
  };
  return { deps, calls };
}

Deno.test("web: token → guest-start → setSession with the returned tokens", async () => {
  const { deps, calls } = flowDeps();
  assertEquals(await startGuestSession(deps), { ok: true });
  assertEquals(calls.post, ["turnstile-token"]);
  assertEquals(calls.setSession, [TOKENS]);
});

Deno.test("native and keyless web never call the server (no unprotected path)", async () => {
  for (const overrides of [{ platform: "ios" }, { platform: "android" }, { siteKey: undefined }]) {
    const { deps, calls } = flowDeps(overrides);
    const result = await startGuestSession(deps);
    assertEquals(result.ok, false);
    if (!result.ok) {
      assertEquals(result.stage, "unavailable");
      assertEquals(result.error.message, GUEST_START_UNAVAILABLE_MESSAGE);
    }
    assertEquals(calls.captcha, 0);
    assertEquals(calls.post.length, 0);
    assertEquals(calls.setSession.length, 0);
  }
});

Deno.test("no captcha token → unavailable, server not called", async () => {
  const { deps, calls } = flowDeps({ getCaptchaToken: () => Promise.resolve(undefined) });
  const result = await startGuestSession(deps);
  assertEquals(result.ok ? "ok" : result.stage, "unavailable");
  assertEquals(calls.post.length, 0);
});

Deno.test("server refusal is returned as-is and no session is set", async () => {
  const refusal = new GuestStartError(GUEST_START_RATE_LIMIT_MESSAGE, "RATE_LIMITED", 429);
  const { deps, calls } = flowDeps({ postGuestStart: () => Promise.reject(refusal) });
  const result = await startGuestSession(deps);
  assertEquals(result, { ok: false, stage: "server", error: refusal });
  assertEquals(calls.setSession.length, 0);
});

Deno.test("setSession failure is reported at the session stage", async () => {
  const authError = new Error("Invalid Refresh Token");
  const { deps } = flowDeps({ setSession: () => Promise.resolve({ error: authError }) });
  assertEquals(await startGuestSession(deps), { ok: false, stage: "session", error: authError });
});

Deno.test("captcha widget errors and unexpected errors propagate to the caller", async () => {
  const { deps } = flowDeps({ getCaptchaToken: () => Promise.reject(new Error("Captcha failed")) });
  await assertRejects(() => startGuestSession(deps), Error, "Captcha failed");
  const { deps: deps2 } = flowDeps({ postGuestStart: () => Promise.reject(new Error("boom")) });
  await assertRejects(() => startGuestSession(deps2), Error, "boom");
});

// ---------------------------------------------------------------------------
// 426 Upgrade Required while signed out (#804)
// ---------------------------------------------------------------------------

type RequestGuestStartInput = Parameters<typeof requestGuestStart>[0];

Deno.test("requestGuestStart: a 426 shows the update screen with message and details", async () => {
  const calls: Array<[string | undefined, string | undefined]> = [];
  const details = JSON.stringify({ minVersion: "9.0.0", storeUrlIos: "https://apps.example" });
  const input = {
    apiUrl: API_URL,
    captchaToken: "t",
    onUpgradeRequired: (message?: string, d?: string) => {
      calls.push([message, d]);
    },
    fetchImpl: () =>
      Promise.resolve(jsonResponse({
        error: "Please update SharedMoney to continue.",
        code: "UPGRADE_REQUIRED",
        details,
      }, 426)),
  };
  const error = await assertRejects(
    () => requestGuestStart(input as RequestGuestStartInput),
    GuestStartError,
  );
  assertEquals(calls, [["Please update SharedMoney to continue.", details]]);
  // The guest error itself is unchanged.
  assertEquals(error.code, "GUEST_START_FAILED");
  assertEquals(error.status, 426);
});

Deno.test("requestGuestStart: other refusals never show the update screen", async () => {
  for (const status of [400, 403, 404, 429, 500, 503]) {
    let called = 0;
    const input = {
      apiUrl: API_URL,
      captchaToken: "t",
      onUpgradeRequired: () => {
        called++;
      },
      fetchImpl: () => Promise.resolve(jsonResponse({ error: "x" }, status)),
    };
    await assertRejects(() => requestGuestStart(input as RequestGuestStartInput), GuestStartError);
    assertEquals(called, 0, String(status));
  }
});

Deno.test("guest rate limit carries the server delay to the button", async () => {
  const error = await assertRejects(() => requestGuestStart({
    apiUrl: API_URL, captchaToken: "proof",
    fetchImpl: async () => new Response("{}", { status: 429, headers: { "Retry-After": "3600" } }),
  }), GuestStartError);
  assertEquals(Reflect.get(error, "retryAfterSeconds"), 3600);
});

Deno.test("a stalled response body is a timeout, not a malformed session", async () => {
  const error = await assertRejects(() => requestGuestStart({
    apiUrl: API_URL, captchaToken: "proof", timeoutMs: 5,
    fetchImpl: async (_, init) => new Response(new ReadableStream({
      start(controller) {
        (init as { signal?: AbortSignal } | undefined)?.signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
      },
    })),
  }), GuestStartError);
  assertEquals(error.code, "TIMEOUT_ERROR");
});

Deno.test("only a coded shutdown confirms guest starts are off", () => {
  const confirmed = (status: number, body: unknown) =>
    Reflect.get(guestStartErrorFromResponse(status, body), "confirmedShutdown") === true;
  assertEquals(confirmed(404, { code: "GUEST_START_UNAVAILABLE" }), true);
  assertEquals(confirmed(404, null), false);
  assertEquals(confirmed(503, { code: "GUEST_START_UNAVAILABLE" }), false);
});
