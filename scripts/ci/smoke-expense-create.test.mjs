import assert from "node:assert/strict";
import test from "node:test";
import {
  redactSecrets,
  resolveSmokeConfig,
  runSmokeExpenseCheck,
  SMOKE_GROUP_NAME,
} from "./smoke-expense-create.mjs";

const BASE_ENV = {
  SM_TEST_EMAIL: "smoke-bot@example.com",
  SM_TEST_PASSWORD: "super-secret-password",
  SM_SUPABASE_URL: "https://example.supabase.co",
  SM_SUPABASE_ANON_KEY: "anon-secret-key",
};

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("resolveSmokeConfig skips safely when required credentials or URLs are missing", async () => {
  const logs = [];
  const result = await runSmokeExpenseCheck({
    env: {
      SM_SUPABASE_URL: "https://example.supabase.co",
      SM_SUPABASE_ANON_KEY: "anon-key",
    },
    fetchImpl: async () => {
      throw new Error("fetch should not be called when secrets are missing");
    },
    log: (msg) => logs.push(msg),
  });

  assert.equal(result.status, "skipped");
  assert.deepEqual(result.missing, ["SM_TEST_EMAIL", "SM_TEST_PASSWORD"]);
  assert.match(logs[0], /^::notice::Skipping post-deploy expense smoke:/);
  assert.match(logs[0], /SM_TEST_EMAIL/);
  assert.match(logs[0], /SM_TEST_PASSWORD/);
});

test("resolveSmokeConfig falls back to EXPO_PUBLIC_* and derives /functions/v1", () => {
  const cfg = resolveSmokeConfig({
    SM_TEST_EMAIL: "smoke@example.com",
    SM_TEST_PASSWORD: "pw",
    EXPO_PUBLIC_SUPABASE_URL: "https://proj.supabase.co/",
    EXPO_PUBLIC_SUPABASE_ANON_KEY: "pub-anon",
  });
  assert.equal(cfg.ready, true);
  assert.equal(cfg.supabaseUrl, "https://proj.supabase.co");
  assert.equal(cfg.apiUrl, "https://proj.supabase.co/functions/v1");
});

test("happy path creates throwaway group, creates + edits expense, deletes expense, and archives group without logging secrets", async () => {
  const requests = [];
  const logs = [];
  const groupUuid = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const participantUuid = "pppppppp-pppp-pppp-pppp-pppppppppppp";

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || "GET";
    const parsedBody = init.body ? JSON.parse(init.body) : undefined;
    requests.push({ url, method, body: parsedBody, headers: init.headers });

    if (url.endsWith("/auth/v1/token?grant_type=password")) {
      return jsonResponse(200, {
        access_token: "jwt-access-secret-token",
        user: { id: "user-123" },
      });
    }
    if (url.endsWith("/functions/v1/groups") && method === "GET") {
      return jsonResponse(200, []);
    }
    if (url.endsWith("/functions/v1/groups") && method === "POST") {
      assert.equal(parsedBody.name, SMOKE_GROUP_NAME);
      return jsonResponse(201, {
        id: groupUuid,
        name: SMOKE_GROUP_NAME,
        created_by: "user-123",
      });
    }
    if (url.includes(`/participants?group_id=${groupUuid}`) && method === "GET") {
      return jsonResponse(200, [
        { id: participantUuid, user_id: "user-123", type: "member" },
      ]);
    }
    if (url.endsWith("/functions/v1/transactions") && method === "POST") {
      assert.equal(parsedBody.amount, 1);
      assert.equal(parsedBody.group_id, groupUuid);
      assert.equal(parsedBody.paid_by_participant_id, participantUuid);
      return jsonResponse(201, {
        id: 987,
        amount: 1,
        group_id: groupUuid,
        payers: [{ participant_id: participantUuid, amount: 1 }],
      });
    }
    if (url.endsWith("/functions/v1/transactions") && method === "PUT") {
      assert.equal(parsedBody.id, 987);
      assert.equal(parsedBody.amount, 2);
      return jsonResponse(200, {
        id: 987,
        amount: 2,
        group_id: groupUuid,
        payers: [{ participant_id: participantUuid, amount: 2 }],
      });
    }
    if (url.endsWith("/functions/v1/transactions?id=987") && method === "DELETE") {
      return jsonResponse(200, { success: true });
    }
    if (url.endsWith(`/functions/v1/groups/${groupUuid}/archive`) && method === "POST") {
      return jsonResponse(200, { group_id: groupUuid, archived_at: "2026-12-03T00:00:00Z" });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  const result = await runSmokeExpenseCheck({
    env: BASE_ENV,
    fetchImpl: fakeFetch,
    log: (msg) => logs.push(msg),
    uuid: () => "11111111-2222-3333-4444-555555555555",
  });

  assert.equal(result.status, "passed");
  assert.equal(result.transactionId, 987);
  assert.equal(result.createdSmokeGroup, true);
  assert.deepEqual(
    requests.map((r) => `${r.method} ${new URL(r.url).pathname}`),
    [
      "POST /auth/v1/token",
      "GET /functions/v1/groups",
      "POST /functions/v1/groups",
      "GET /functions/v1/participants",
      "POST /functions/v1/transactions",
      "PUT /functions/v1/transactions",
      "DELETE /functions/v1/transactions",
      `POST /functions/v1/groups/${groupUuid}/archive`,
    ],
  );
  assert.deepEqual(logs, [
    "signed in",
    "created smoke group",
    "created expense id=987",
    "edited expense id=987",
    "deleted expense id=987",
    "archived smoke group",
    "cleaned up",
  ]);
  const combinedLogs = logs.join("\n");
  for (const secret of [
    BASE_ENV.SM_TEST_EMAIL,
    BASE_ENV.SM_TEST_PASSWORD,
    BASE_ENV.SM_SUPABASE_ANON_KEY,
    "jwt-access-secret-token",
  ]) {
    assert.equal(combinedLogs.includes(secret), false);
  }
});

test("reuses existing solo smoke group without archiving it again", async () => {
  const requests = [];
  const existingGroupId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const participantUuid = "pppppppp-pppp-pppp-pppp-pppppppppppp";

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || "GET";
    requests.push(`${method} ${new URL(url).pathname}`);

    if (url.endsWith("/auth/v1/token?grant_type=password")) {
      return jsonResponse(200, {
        access_token: "token",
        user: { id: "user-123" },
      });
    }
    if (url.endsWith("/functions/v1/groups") && method === "GET") {
      return jsonResponse(200, [
        {
          id: existingGroupId,
          name: SMOKE_GROUP_NAME,
          created_by: "user-123",
          user_status: "active",
          archived_at: "2026-11-01T00:00:00Z",
        },
      ]);
    }
    if (url.endsWith(`/functions/v1/groups/${existingGroupId}`) && method === "GET") {
      return jsonResponse(200, {
        id: existingGroupId,
        created_by: "user-123",
        members: [{ user_id: "user-123", status: "active" }],
      });
    }
    if (url.includes(`/participants?group_id=${existingGroupId}`)) {
      return jsonResponse(200, [
        { id: participantUuid, user_id: "user-123", type: "member" },
      ]);
    }
    if (url.endsWith("/functions/v1/transactions") && method === "POST") {
      return jsonResponse(201, { id: 42, amount: 1 });
    }
    if (url.endsWith("/functions/v1/transactions") && method === "PUT") {
      return jsonResponse(200, { id: 42, amount: 2 });
    }
    if (url.endsWith("/functions/v1/transactions?id=42") && method === "DELETE") {
      return jsonResponse(200, { success: true });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  const result = await runSmokeExpenseCheck({
    env: BASE_ENV,
    fetchImpl: fakeFetch,
    log: () => {},
  });

  assert.equal(result.status, "passed");
  assert.equal(result.createdSmokeGroup, false);
  assert.equal(
    requests.some((r) => r.includes("/archive")),
    false,
  );
});

test("always deletes created expense and archives throwaway group when edit returns 500 TRANSACTION_PAYER_ERROR", async () => {
  const requests = [];
  const groupUuid = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  const participantUuid = "pppppppp-pppp-pppp-pppp-pppppppppppp";

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || "GET";
    requests.push(`${method} ${new URL(url).pathname}`);

    if (url.endsWith("/auth/v1/token?grant_type=password")) {
      return jsonResponse(200, { access_token: "token", user: { id: "user-123" } });
    }
    if (url.endsWith("/functions/v1/groups") && method === "GET") {
      return jsonResponse(200, []);
    }
    if (url.endsWith("/functions/v1/groups") && method === "POST") {
      return jsonResponse(201, { id: groupUuid, created_by: "user-123" });
    }
    if (url.includes(`/participants?group_id=${groupUuid}`)) {
      return jsonResponse(200, [
        { id: participantUuid, user_id: "user-123", type: "member" },
      ]);
    }
    if (url.endsWith("/functions/v1/transactions") && method === "POST") {
      return jsonResponse(201, { id: 555, amount: 1 });
    }
    if (url.endsWith("/functions/v1/transactions") && method === "PUT") {
      return jsonResponse(500, {
        error: "Failed to update transaction payers",
        code: "TRANSACTION_PAYER_ERROR",
      });
    }
    if (url.endsWith("/functions/v1/transactions?id=555") && method === "DELETE") {
      return jsonResponse(200, { success: true });
    }
    if (url.endsWith(`/functions/v1/groups/${groupUuid}/archive`) && method === "POST") {
      return jsonResponse(200, { group_id: groupUuid });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  await assert.rejects(
    () =>
      runSmokeExpenseCheck({
        env: BASE_ENV,
        fetchImpl: fakeFetch,
        log: () => {},
      }),
    /Edit expense failed: HTTP 500 \(TRANSACTION_PAYER_ERROR\)/,
  );

  assert.equal(requests.includes("DELETE /functions/v1/transactions"), true);
  assert.equal(requests.includes(`POST /functions/v1/groups/${groupUuid}/archive`), true);
});

test("cleanup failure surfaces an error so leftover smoke rows cannot pass silently", async () => {
  const existingGroupId = "dddddddd-dddd-dddd-dddd-dddddddddddd";
  const participantUuid = "pppppppp-pppp-pppp-pppp-pppppppppppp";

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || "GET";
    if (url.endsWith("/auth/v1/token?grant_type=password")) {
      return jsonResponse(200, { access_token: "token", user: { id: "user-123" } });
    }
    if (url.endsWith("/functions/v1/groups") && method === "GET") {
      return jsonResponse(200, [
        {
          id: existingGroupId,
          name: SMOKE_GROUP_NAME,
          created_by: "user-123",
          user_status: "active",
        },
      ]);
    }
    if (url.endsWith(`/functions/v1/groups/${existingGroupId}`) && method === "GET") {
      return jsonResponse(200, {
        id: existingGroupId,
        created_by: "user-123",
        members: [{ user_id: "user-123", status: "active" }],
      });
    }
    if (url.includes(`/participants?group_id=${existingGroupId}`)) {
      return jsonResponse(200, [
        { id: participantUuid, user_id: "user-123", type: "member" },
      ]);
    }
    if (url.endsWith("/functions/v1/transactions") && method === "POST") {
      return jsonResponse(201, { id: 777, amount: 1 });
    }
    if (url.endsWith("/functions/v1/transactions") && method === "PUT") {
      return jsonResponse(200, { id: 777, amount: 2 });
    }
    if (url.endsWith("/functions/v1/transactions?id=777") && method === "DELETE") {
      return jsonResponse(500, { error: "Delete failed", code: "INTERNAL_ERROR" });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  await assert.rejects(
    () =>
      runSmokeExpenseCheck({
        env: BASE_ENV,
        fetchImpl: fakeFetch,
        log: () => {},
        warn: () => {},
      }),
    /Delete expense id=777 failed: HTTP 500 \(INTERNAL_ERROR\)/,
  );
});

test("redactSecrets masks credentials in error text", () => {
  const masked = redactSecrets(
    "Failed for smoke@example.com with token=abc123",
    ["smoke@example.com", "abc123"],
  );
  assert.equal(masked, "Failed for [REDACTED] with token=[REDACTED]");
});
