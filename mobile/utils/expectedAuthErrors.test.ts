import { assertEquals } from "jsr:@std/assert@1";
import { mapAuthFailureReason } from "./authFunnelEvents.ts";
import {
  INVALID_CREDENTIALS_USER_MESSAGE,
  isExpectedAuthError,
  isExpectedAuthErrorEvent,
} from "./expectedAuthErrors.ts";

function authApiError(message: string, code?: string, status = 400) {
  return Object.assign(new Error(message), {
    name: "AuthApiError",
    status,
    code,
  });
}

function exceptionEvent(...values: Array<string | undefined>) {
  return {
    exception: {
      values: values.map((value) => ({ type: "AuthApiError", value })),
    },
  };
}

Deno.test("wrong email/password is expected, by code or message (REACT-NATIVE-2N)", () => {
  assertEquals(
    isExpectedAuthError(
      authApiError("Invalid login credentials", "invalid_credentials"),
    ),
    true,
  );
  assertEquals(
    isExpectedAuthError(authApiError("Reworded by server", "invalid_credentials")),
    true,
  );
  assertEquals(isExpectedAuthError(authApiError("Invalid login credentials")), true);
  assertEquals(isExpectedAuthError({ message: " INVALID LOGIN CREDENTIALS " }), true);
});

Deno.test("other auth errors and non-errors are not expected", () => {
  assertEquals(
    isExpectedAuthError(authApiError("Email not confirmed", "email_not_confirmed")),
    false,
  );
  assertEquals(
    isExpectedAuthError(
      authApiError("Request rate limit reached", "over_request_rate_limit", 429),
    ),
    false,
  );
  assertEquals(
    isExpectedAuthError(authApiError("Internal server error", "unexpected_failure", 500)),
    false,
  );
  assertEquals(isExpectedAuthError(new Error("Network request failed")), false);
  assertEquals(isExpectedAuthError({ status: 400 }), false);
  for (const value of [null, undefined, "", 400]) {
    assertEquals(isExpectedAuthError(value), false);
  }
});

Deno.test("Sentry safety net drops only exact invalid-credentials events", () => {
  assertEquals(isExpectedAuthErrorEvent(exceptionEvent("Invalid login credentials")), true);
  assertEquals(isExpectedAuthErrorEvent(exceptionEvent("invalid LOGIN credentials")), true);

  assertEquals(
    isExpectedAuthErrorEvent(exceptionEvent("Sync failed: Invalid login credentials")),
    false,
  );
  assertEquals(
    isExpectedAuthErrorEvent(exceptionEvent("Invalid login credentials", "Sync failed")),
    false,
  );
  assertEquals(isExpectedAuthErrorEvent(exceptionEvent("Email not confirmed")), false);
  assertEquals(isExpectedAuthErrorEvent(exceptionEvent(undefined)), false);
  assertEquals(isExpectedAuthErrorEvent({ message: "Invalid login credentials" }), false);
  assertEquals(isExpectedAuthErrorEvent({ exception: { values: [] } }), false);
  assertEquals(isExpectedAuthErrorEvent(null), false);
});

Deno.test("friendly sign-in error keeps its analytics reason", () => {
  assertEquals(
    mapAuthFailureReason(
      Object.assign(new Error(INVALID_CREDENTIALS_USER_MESSAGE), {
        code: "invalid_credentials",
      }),
    ),
    "invalid_credentials",
  );
});
