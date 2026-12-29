import { assertEquals } from "jsr:@std/assert@1";
import {
  GUEST_START_CAPTCHA_MESSAGE,
  GUEST_START_FAILED_MESSAGE,
  GUEST_START_NETWORK_MESSAGE,
  GUEST_START_RATE_LIMIT_MESSAGE,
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

Deno.test("guest message: the mapped session-stage auth error is shown as is", () => {
  const mapped = new Error("Too many sign-in attempts. Please wait a moment and try again.");
  assertEquals(
    guestStartDisplayMessage(tagGuestStartStage(mapped, "session")),
    mapped.message,
  );
  assertEquals(
    guestStartDisplayMessage(tagGuestStartStage(new Error(""), "session")),
    GUEST_START_FAILED_MESSAGE,
  );
});

Deno.test("guest message: any other error never shows raw text", () => {
  assertEquals(guestStartDisplayMessage(new Error("Captcha failed to load")), GUEST_START_FAILED_MESSAGE);
  assertEquals(guestStartDisplayMessage(new TypeError("fetch is not a function")), GUEST_START_FAILED_MESSAGE);
  assertEquals(guestStartDisplayMessage(undefined), GUEST_START_FAILED_MESSAGE);
  assertEquals(guestStartDisplayMessage("boom"), GUEST_START_FAILED_MESSAGE);
});
