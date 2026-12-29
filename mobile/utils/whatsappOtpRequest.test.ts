import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { WhatsAppOtpApiError } from "./whatsappOtpApiError.ts";
import { postWhatsAppOtpRequest } from "./whatsappOtpRequest.ts";

const API_URL = "https://project.example/functions/v1";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function spy() {
  const calls: Array<[string | undefined, string | undefined]> = [];
  return {
    calls,
    fn: (message?: string, details?: string) => {
      calls.push([message, details]);
    },
  };
}

const UPGRADE_DETAILS = JSON.stringify({ minVersion: "9.0.0", storeUrlAndroid: "https://play.example" });

Deno.test("WhatsApp code request: 426 shows the update screen with message and details", async () => {
  const trigger = spy();
  const error = await assertRejects(
    () =>
      postWhatsAppOtpRequest({
        apiUrl: API_URL,
        appVersion: "2.69.4",
        isDevelopment: false,
        body: { action: "send", phone: "+10000000000" },
        onUpgradeRequired: trigger.fn,
        fetchImpl: () =>
          Promise.resolve(jsonResponse({
            error: "Please update SharedMoney to continue.",
            code: "UPGRADE_REQUIRED",
            details: UPGRADE_DETAILS,
          }, 426)),
      }),
    WhatsAppOtpApiError,
  );
  assertEquals(trigger.calls, [["Please update SharedMoney to continue.", UPGRADE_DETAILS]]);
  // The form's own error handling is unchanged: same error shape as before.
  assertEquals(error.code, "UPGRADE_REQUIRED");
  assertEquals(error.status, 426);
});

Deno.test("WhatsApp code request: other errors keep today's handling and never trigger the update screen", async () => {
  const cases: Array<[number, unknown, string]> = [
    [429, { error: "Too many", code: "RATE_LIMITED", details: "retry_after=30" }, "RATE_LIMITED"],
    [502, { error: "Send failed", code: "WHATSAPP_SEND_FAILED" }, "WHATSAPP_SEND_FAILED"],
    [500, null, "GATEWAY_ERROR"],
    [404, null, "FEATURE_DISABLED"],
  ];
  for (const [status, body, code] of cases) {
    const trigger = spy();
    const error = await assertRejects(
      () =>
        postWhatsAppOtpRequest({
          apiUrl: API_URL,
          appVersion: "2.95.1",
          isDevelopment: false,
          body: { action: "send", phone: "+10000000000" },
          onUpgradeRequired: trigger.fn,
          fetchImpl: () => Promise.resolve(jsonResponse(body, status)),
        }),
      WhatsAppOtpApiError,
    );
    assertEquals(error.code, code, String(status));
    assertEquals(error.status, status);
    assertEquals(trigger.calls.length, 0, String(status));
  }
});

Deno.test("WhatsApp code request: success, headers, network and config errors", async () => {
  let url = "";
  let init: RequestInit | undefined;
  const payload = await postWhatsAppOtpRequest({
    apiUrl: API_URL,
    appVersion: "2.95.1",
    isDevelopment: false,
    body: { action: "send", phone: "+10000000000" },
    fetchImpl: (input, options) => {
      url = String(input);
      init = options;
      return Promise.resolve(jsonResponse({ sent: true, resend_after: 30 }));
    },
  });
  assertEquals(payload, { sent: true, resend_after: 30 });
  assertEquals(url, `${API_URL}/whatsapp-otp`);
  assertEquals(init?.method, "POST");
  assertEquals((init?.headers as Record<string, string>)["X-App-Version"], "2.95.1");

  const network = await assertRejects(
    () =>
      postWhatsAppOtpRequest({
        apiUrl: API_URL,
        appVersion: "2.95.1",
        isDevelopment: false,
        body: {},
        fetchImpl: () => Promise.reject(new TypeError("Network request failed")),
      }),
    WhatsAppOtpApiError,
  );
  assertEquals(network.code, "NETWORK_ERROR");

  const timeout = await assertRejects(
    () =>
      postWhatsAppOtpRequest({
        apiUrl: API_URL,
        appVersion: "2.95.1",
        isDevelopment: false,
        body: {},
        fetchImpl: () => Promise.reject(new DOMException("Aborted", "AbortError")),
      }),
    WhatsAppOtpApiError,
  );
  assertEquals(timeout.code, "TIMEOUT_ERROR");

  const missing = await assertRejects(
    () =>
      postWhatsAppOtpRequest({
        apiUrl: undefined,
        appVersion: "2.95.1",
        isDevelopment: false,
        body: {},
        fetchImpl: () => Promise.reject(new Error("no call")),
      }),
    WhatsAppOtpApiError,
  );
  assertEquals(missing.code, "NETWORK_ERROR");
});
