import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  GUEST_START_CAPTCHA_MESSAGE,
  GUEST_START_FAILED_MESSAGE,
  GUEST_START_NETWORK_MESSAGE,
  GUEST_START_RATE_LIMIT_MESSAGE,
  GUEST_START_TIMEOUT_MESSAGE,
  GUEST_START_UNAVAILABLE_MESSAGE,
  GuestStartError,
} from "./guestStart.ts";
import { guestStartDisplayMessage, tagGuestStartStage } from "./guestStartMessage.ts";

Deno.test("guest message: GuestStartError keeps its existing message", () => {
  assertEquals(
    guestStartDisplayMessage(new GuestStartError(GUEST_START_RATE_LIMIT_MESSAGE, "RATE_LIMITED", 429)),
    GUEST_START_RATE_LIMIT_MESSAGE,
  );
  assertEquals(
    guestStartDisplayMessage(new GuestStartError(GUEST_START_NETWORK_MESSAGE, "NETWORK_ERROR")),
    GUEST_START_NETWORK_MESSAGE,
  );
});

Deno.test("guest message: a browser check failure shows the existing captcha message", () => {
  for (const raw of ["Captcha failed to load", "Captcha failed"]) {
    assertEquals(
      guestStartDisplayMessage(tagGuestStartStage(new Error(raw), "captcha")),
      GUEST_START_CAPTCHA_MESSAGE,
    );
  }
  assertEquals(
    guestStartDisplayMessage(tagGuestStartStage("not an error", "captcha")),
    GUEST_START_CAPTCHA_MESSAGE,
  );
});

Deno.test("guest message: a raw unmapped session error never shows its text", () => {
  const raw = [
    new Error("Invalid Refresh Token: Refresh Token Not Found"),
    new Error("Invalid login credentials"),
    new Error("Email not confirmed"),
    new Error("Please check your email and confirm your account before signing in."),
    Object.assign(new Error("Session from session_id claim in JWT does not exist"), { status: 403 }),
    new Error(""),
  ];
  for (const err of raw) {
    assertEquals(
      guestStartDisplayMessage(tagGuestStartStage(err, "session")),
      GUEST_START_FAILED_MESSAGE,
    );
  }
  assertEquals(
    guestStartDisplayMessage(tagGuestStartStage("not an error", "session")),
    GUEST_START_FAILED_MESSAGE,
  );
});

Deno.test("guest message: a rate-limited session step shows the existing rate-limit message", () => {
  const limited = [
    Object.assign(new Error("Request rate limit reached"), { status: 429 }),
    Object.assign(new Error("whatever"), { status: 429 }),
    Object.assign(new Error("x"), { code: "over_request_rate_limit" }),
    new Error("Request rate limit reached"),
    new Error("Too many sign-in attempts. Please wait a moment and try again."),
  ];
  for (const err of limited) {
    assertEquals(
      guestStartDisplayMessage(tagGuestStartStage(err, "session")),
      GUEST_START_RATE_LIMIT_MESSAGE,
    );
  }
});

Deno.test("guest message: a network failure at the session step shows the existing network message", () => {
  const offline = [
    new TypeError("Failed to fetch"),
    new TypeError("Network request failed"),
    Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError", status: 0 }),
    new Error("NetworkError when attempting to fetch resource."),
  ];
  for (const err of offline) {
    assertEquals(
      guestStartDisplayMessage(tagGuestStartStage(err, "session")),
      GUEST_START_NETWORK_MESSAGE,
    );
  }
});

Deno.test("guest message: every output is one of the six existing guest messages", () => {
  const allowed = new Set([
    GUEST_START_UNAVAILABLE_MESSAGE,
    GUEST_START_CAPTCHA_MESSAGE,
    GUEST_START_RATE_LIMIT_MESSAGE,
    GUEST_START_FAILED_MESSAGE,
    GUEST_START_NETWORK_MESSAGE,
    GUEST_START_TIMEOUT_MESSAGE,
  ]);
  const texts = [
    "",
    "Captcha failed to load",
    "Invalid login credentials",
    "Email not confirmed",
    "Please check your email and confirm your account before signing in.",
    "Too many sign-in attempts. Please wait a moment and try again.",
    "Failed to fetch",
    "Internal Server Error",
    "<script>alert(1)</script>",
    "Request rate limit reached",
    "Database error saving new user",
  ];
  const statuses = [undefined, 0, 400, 401, 403, 404, 408, 422, 429, 500, 503];
  const names = ["Error", "TypeError", "AuthApiError", "AuthRetryableFetchError", "AuthSessionMissingError"];
  const inputs: unknown[] = [undefined, null, "boom", 42, {}];
  for (const text of texts) {
    for (const status of statuses) {
      for (const name of names) {
        const make = () => Object.assign(new Error(text), { name, status });
        inputs.push(make(), tagGuestStartStage(make(), "session"), tagGuestStartStage(make(), "captcha"));
      }
    }
  }
  for (const message of allowed) {
    inputs.push(new GuestStartError(message, "GUEST_START_FAILED"));
  }
  inputs.push(new GuestStartError("", "GUEST_START_FAILED"));
  for (const input of inputs) {
    const shown = guestStartDisplayMessage(input);
    assert(allowed.has(shown), `unexpected guest message: ${JSON.stringify(shown)}`);
  }
});

Deno.test("guest message: any other error never shows raw text", () => {
  assertEquals(guestStartDisplayMessage(new Error("Captcha failed to load")), GUEST_START_FAILED_MESSAGE);
  assertEquals(guestStartDisplayMessage(new TypeError("fetch is not a function")), GUEST_START_FAILED_MESSAGE);
  assertEquals(guestStartDisplayMessage(undefined), GUEST_START_FAILED_MESSAGE);
  assertEquals(guestStartDisplayMessage("boom"), GUEST_START_FAILED_MESSAGE);
});
