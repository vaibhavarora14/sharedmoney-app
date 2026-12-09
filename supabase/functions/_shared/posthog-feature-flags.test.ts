import { assertEquals } from "jsr:@std/assert@1";
import {
  evaluatePostHogBooleanFlag,
  LocalFlagProvider,
  PostHogFlagProvider,
  TRANSACTION_NOTIFICATIONS_FLAG_KEY,
  transactionNotificationsEnabled,
} from "./posthog-feature-flags.ts";

function collectKeys(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    return value.flatMap(collectKeys);
  }
  const keys: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    keys.push(k, ...collectKeys(v));
  }
  return keys;
}

Deno.test("PostHog flag evaluation sends authenticated targeting properties and returns true", async () => {
  let requestBody: Record<string, unknown> | null = null;
  const enabled = await evaluatePostHogBooleanFlag({
    key: TRANSACTION_NOTIFICATIONS_FLAG_KEY,
    distinctId: "user-123",
    personProperties: { tenant_id: "5" },
    projectToken: "public-project-token",
    fetchImpl: async (_input, init) => {
      requestBody = JSON.parse(String((init as { body?: BodyInit } | undefined)?.body));
      return Response.json({
        flags: {
          [TRANSACTION_NOTIFICATIONS_FLAG_KEY]: { enabled: true },
        },
        errorsWhileComputingFlags: false,
      });
    },
  });

  assertEquals(enabled, true);
  assertEquals(requestBody, {
    api_key: "public-project-token",
    distinct_id: "user-123",
    person_properties: { tenant_id: "5" },
    evaluation_contexts: ["production", "notifications"],
  });
});

Deno.test("PostHog flag evaluation strips email and name PII from personProperties", async () => {
  let requestBody: Record<string, unknown> | null = null;
  const enabled = await evaluatePostHogBooleanFlag({
    key: TRANSACTION_NOTIFICATIONS_FLAG_KEY,
    distinctId: "user-123",
    personProperties: {
      email: "user@example.com",
      name: "Test User",
      $email: "user@example.com",
      $name: "Test User",
      tenant_id: "5",
    },
    projectToken: "public-project-token",
    fetchImpl: async (_input, init) => {
      requestBody = JSON.parse(String((init as { body?: BodyInit } | undefined)?.body));
      return Response.json({
        flags: {
          [TRANSACTION_NOTIFICATIONS_FLAG_KEY]: { enabled: true },
        },
        errorsWhileComputingFlags: false,
      });
    },
  });

  assertEquals(enabled, true);
  assertEquals(requestBody, {
    api_key: "public-project-token",
    distinct_id: "user-123",
    person_properties: { tenant_id: "5" },
    evaluation_contexts: ["production", "notifications"],
  });
});

Deno.test("PostHog flag evaluation fails closed without configuration", async () => {
  let called = false;
  const enabled = await evaluatePostHogBooleanFlag({
    key: TRANSACTION_NOTIFICATIONS_FLAG_KEY,
    distinctId: "user-123",
    personProperties: { tenant_id: "5" },
    projectToken: "",
    fetchImpl: async () => {
      called = true;
      return Response.json({});
    },
  });

  assertEquals(enabled, false);
  assertEquals(called, false);
});

Deno.test("PostHog flag evaluation fails closed on remote errors and malformed responses", async () => {
  const cases: Array<() => Promise<Response>> = [
    async () => new Response("unavailable", { status: 503 }),
    async () => Response.json({ errorsWhileComputingFlags: true, flags: {} }),
    async () => Response.json({ flags: { [TRANSACTION_NOTIFICATIONS_FLAG_KEY]: { enabled: "yes" } } }),
    async () => { throw new Error("offline"); },
  ];

  for (const fetchImpl of cases) {
    assertEquals(await evaluatePostHogBooleanFlag({
      key: TRANSACTION_NOTIFICATIONS_FLAG_KEY,
      distinctId: "user-123",
      personProperties: { tenant_id: "5" },
      projectToken: "public-project-token",
      fetchImpl,
    }), false);
  }
});

Deno.test("LocalFlagProvider defaults to enabling flags in self-hosted environments", async () => {
  const provider = new LocalFlagProvider();
  assertEquals(await provider.isEnabled(TRANSACTION_NOTIFICATIONS_FLAG_KEY), true);
  assertEquals(await provider.isEnabled("any-arbitrary-feature"), true);

  const restrictedProvider = new LocalFlagProvider("transaction-notifications");
  assertEquals(await restrictedProvider.isEnabled("transaction-notifications"), true);
  assertEquals(await restrictedProvider.isEnabled("other-feature"), false);

  const disabledProvider = new LocalFlagProvider("none");
  assertEquals(await disabledProvider.isEnabled(TRANSACTION_NOTIFICATIONS_FLAG_KEY), false);
});

Deno.test("transactionNotificationsEnabled integrates with pluggable provider", async () => {
  const localProvider = new LocalFlagProvider();
  const enabled = await transactionNotificationsEnabled("user-123", "user@example.com", localProvider);
  assertEquals(enabled, true);

  const missingEmail = await transactionNotificationsEnabled("user-123", null, localProvider);
  assertEquals(missingEmail, false);
});

Deno.test("transactionNotificationsEnabled sends distinct_id to /flags without email or name PII", async () => {
  let requestUrl = "";
  let rawBody = "";
  let requestBody: Record<string, unknown> | null = null;

  const provider = new PostHogFlagProvider(
    "public-project-token",
    "https://us.i.posthog.com",
    async (input, init) => {
      requestUrl = String(input);
      rawBody = String((init as { body?: BodyInit } | undefined)?.body);
      requestBody = JSON.parse(rawBody);
      return Response.json({
        flags: {
          [TRANSACTION_NOTIFICATIONS_FLAG_KEY]: { enabled: true },
        },
        errorsWhileComputingFlags: false,
      });
    },
  );

  const enabled = await transactionNotificationsEnabled("user-123", "User@Example.com", provider);
  assertEquals(enabled, true);
  assertEquals(requestUrl, "https://us.i.posthog.com/flags?v=2");
  assertEquals(requestBody?.["distinct_id"], "user-123");
  assertEquals(requestBody?.["person_properties"], undefined);

  const allKeys = collectKeys(requestBody).map((k) => k.toLowerCase());
  assertEquals(allKeys.some((k) => k === "email" || k === "$email" || k === "name" || k === "$name"), false);
  assertEquals(rawBody.toLowerCase().includes("user@example.com"), false);

  // Missing email still returns false locally without hitting PostHog
  let fetchCalledForMissingEmail = false;
  const noCallProvider = new PostHogFlagProvider(
    "public-project-token",
    "https://us.i.posthog.com",
    async () => {
      fetchCalledForMissingEmail = true;
      return Response.json({});
    },
  );
  assertEquals(await transactionNotificationsEnabled("user-123", null, noCallProvider), false);
  assertEquals(await transactionNotificationsEnabled("user-123", "", noCallProvider), false);
  assertEquals(fetchCalledForMissingEmail, false);
});

