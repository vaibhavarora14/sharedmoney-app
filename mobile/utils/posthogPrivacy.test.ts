import { assertEquals } from "jsr:@std/assert@1";
import {
  createExceptionBurstLimiter,
  sanitizePostHogEvent,
  sanitizePostHogUrl,
  scrubPiiText,
  type SanitizedCaptureShape,
} from "./posthogPrivacy.ts";

Deno.test("scrubPiiText strips emails, phones, JWTs, Bearer tokens, and 64-hex capability tokens", () => {
  const token = "a".repeat(64);
  const input =
    `Auth failed for alice+test@example.com phone +1 (415) 555-0199 ` +
    `Bearer secret_abc123 jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig123 ` +
    `url https://sharedmoney.app/join/${token}?email=alice@example.com#section`;

  const scrubbed = scrubPiiText(input);
  assertEquals(scrubbed.includes("alice+test@example.com"), false);
  assertEquals(scrubbed.includes("415"), false);
  assertEquals(scrubbed.includes("secret_abc123"), false);
  assertEquals(scrubbed.includes("eyJhbGciOiJIUzI1NiJ9"), false);
  assertEquals(scrubbed.includes(token), false);
  assertEquals(scrubbed.includes("?email="), false);
  assertEquals(scrubbed.includes("#section"), false);
  assertEquals(
    scrubbed.includes("https://sharedmoney.app/join/:token"),
    true,
  );
});

Deno.test("scrubPiiText preserves UUIDs, ISO timestamps, versions, and Hermes stack line:column", () => {
  const stackLine =
    "TypeError at handleSave (index.android.bundle:1234:56) " +
    "group=7ee1001f-226a-4158-a668-0c3f3d9ac73c at 2026-12-03T15:15:32.123Z v2.77.0 amount=1234.56";

  assertEquals(scrubPiiText(stackLine), stackLine);
});

Deno.test("scrubPiiText scrubs international E.164 and US formatted phone numbers", () => {
  assertEquals(scrubPiiText("Call +447911123456 now"), "Call [redacted-phone] now");
  assertEquals(scrubPiiText("SMS 415-555-0199 failed"), "SMS [redacted-phone] failed");
  assertEquals(scrubPiiText("Dial +91 98765 43210"), "Dial [redacted-phone]");
});

Deno.test("sanitizePostHogUrl handles deep links and HTTP URLs without keeping queries", () => {
  const token = "f".repeat(64);
  assertEquals(
    sanitizePostHogUrl(`https://user:pass@sharedmoney.app/split/${token}?name=Bob#frag`),
    "https://sharedmoney.app/split/:token",
  );
  assertEquals(
    sanitizePostHogUrl(`sharedmoney://join/${token}?invite=abc`),
    "sharedmoney://join/:token",
  );
});

Deno.test("sanitizePostHogEvent strips PII keys and scrubs exception lists & Application Opened URLs", () => {
  const token = "c".repeat(64);
  const inputEvent: SanitizedCaptureShape = {
    event: "$exception",
    properties: {
      email: "user@example.com",
      name: "Bob Example",
      userProfile: {
        fullName: "Bob Example",
        phoneNumber: "+1 415-555-0199",
        userId: "7ee1001f-226a-4158-a668-0c3f3d9ac73c",
      },
      group_name: "Bob's trip",
      description: "Invite Bob Example and bob@example.com",
      detail: "Phone +1 415-555-0199",
      updated_name: true,
      inviteeEmail: "invitee@example.com",
      recoveryPhone: "+1 415-555-0199",
      vpa: "alice@bank",
      url: `sharedmoney://join/${token}?token=abc`,
      $current_url: "https://sharedmoney.app/app/profile?email=user@example.com",
      $os_name: "Android",
      $exception_message: "Could not invite Bob Example at bob@example.com",
      $exception_list: [
        {
          type: "Error",
          value: "Invite failed for user@example.com (+1 415-555-0199)",
          stacktrace: {
            frames: [{ filename: "https://sharedmoney.app/app/index.js?v=1", lineno: 10, colno: 2 }],
          },
        },
      ],
      $exception_steps: [
        { type: "navigation", message: "Visited /join/abc?email=a@b.com" },
      ],
    },
    $set: {
      email: "user@example.com",
      name: "Bob Example",
      $email: "user@example.com",
      $name: "Bob Example",
      is_guest: false,
    },
  };
  const result = sanitizePostHogEvent(inputEvent);

  assertEquals(result?.properties?.email, undefined);
  assertEquals(result?.properties?.name, undefined);
  assertEquals(result?.properties?.userProfile, undefined);
  assertEquals(result?.properties?.group_name, undefined);
  assertEquals(result?.properties?.description, undefined);
  assertEquals(result?.properties?.detail, undefined);
  assertEquals(result?.properties?.updated_name, true);
  assertEquals(result?.properties?.inviteeEmail, undefined);
  assertEquals(result?.properties?.recoveryPhone, undefined);
  assertEquals(result?.properties?.vpa, undefined);
  assertEquals(result?.properties?.$os_name, "Android");
  assertEquals(result?.properties?.url, "sharedmoney://join/:token");
  assertEquals(
    result?.properties?.$current_url,
    "https://sharedmoney.app/app/profile",
  );
  assertEquals(result?.$set, { is_guest: false });
  assertEquals(
    (result?.properties?.$exception_list as Array<{ value: string }>)[0].value,
    "[redacted-exception-message]",
  );
  assertEquals(
    result?.properties?.$exception_message,
    "[redacted-exception-message]",
  );
  assertEquals(
    (result?.properties?.$exception_steps as Array<{ message: string }>)[0].message,
    "[redacted-exception-message]",
  );
});

Deno.test("sanitizePostHogEvent drops expected invalid login credentials exceptions and suppressed users", () => {
  assertEquals(
    sanitizePostHogEvent({
      event: "$exception",
      properties: {
        $exception_list: [{ type: "AuthApiError", value: "Invalid login credentials" }],
      },
    }),
    null,
  );
  assertEquals(
    sanitizePostHogEvent(
      { event: "mobile_app_opened", properties: { platform: "ios" } },
      { suppressAll: true },
    ),
    null,
  );
});

Deno.test("sanitizePostHogEvent allows only is_guest on PostHog person updates", () => {
  const setEvent = sanitizePostHogEvent({
    event: "$set",
    properties: {
      $set: {
        is_guest: false,
        email: "person@example.com",
        custom_note: "Ada Lovelace",
      },
    },
  });
  assertEquals(
    setEvent?.properties?.$set as Record<string, unknown>,
    { is_guest: false },
  );

  const identifyEvent = sanitizePostHogEvent({
    event: "$identify",
    $set: { is_guest: true, name: "Guest", phone: "+1 415-555-0199" },
  });
  assertEquals(identifyEvent?.$set as Record<string, unknown>, { is_guest: true });
});

Deno.test("sanitizePostHogEvent preserves SDK-masked replay snapshot payloads", () => {
  const snapshot = {
    event: "$snapshot",
    properties: {
      $snapshot_data: {
        type: 2,
        data: { node: { text: "***", attributes: { value: "***" } } },
      },
      platform: "web",
    },
  };
  assertEquals(sanitizePostHogEvent(snapshot), snapshot);
});

Deno.test("createExceptionBurstLimiter deduplicates double-reports and caps exception floods without blocking product events", () => {
  let clock = 1000;
  const limiter = createExceptionBurstLimiter({
    dedupWindowMs: 10_000,
    maxExceptionsPerWindow: 3,
    rateWindowMs: 60_000,
    now: () => clock,
  });

  const makeException = (msg: string, line = 42) => ({
    event: "$exception",
    properties: {
      $exception_list: [
        {
          type: "Error",
          value: msg,
          stacktrace: { frames: [{ filename: "App.tsx", lineno: line }] },
        },
      ],
    },
  });

  // First occurrence allowed; immediate duplicate dropped.
  assertEquals(
    sanitizePostHogEvent(makeException("Boom A"), { exceptionLimiter: limiter }) !== null,
    true,
  );
  clock += 100;
  assertEquals(
    sanitizePostHogEvent(makeException("Boom A"), { exceptionLimiter: limiter }),
    null,
  );

  // Distinct exceptions up to cap allowed, then 4th distinct within rateWindow dropped.
  clock += 100;
  assertEquals(
    sanitizePostHogEvent(makeException("Boom B", 43), { exceptionLimiter: limiter }) !== null,
    true,
  );
  clock += 100;
  assertEquals(
    sanitizePostHogEvent(makeException("Boom C", 44), { exceptionLimiter: limiter }) !== null,
    true,
  );
  clock += 100;
  assertEquals(
    sanitizePostHogEvent(makeException("Boom D", 45), { exceptionLimiter: limiter }),
    null,
  );

  // Product analytics events bypass the exception rate cap.
  assertEquals(
    sanitizePostHogEvent(
      { event: "expense_created", properties: { amount_bucket: "small" } },
      { exceptionLimiter: limiter },
    )?.event,
    "expense_created",
  );

  // After rateWindow passes, exceptions are allowed again.
  clock += 61_000;
  assertEquals(
    sanitizePostHogEvent(makeException("Boom A"), { exceptionLimiter: limiter }) !== null,
    true,
  );
});
