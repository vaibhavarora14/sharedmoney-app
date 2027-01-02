import { assertEquals } from "jsr:@std/assert@1";
import {
  createSignInBackoffTracker,
  formatSignInBackoffLabel,
  isSignInFailure,
  SIGN_IN_BACKOFF_STEPS_SECONDS,
  signInBackoffSeconds,
} from "./signInBackoff.ts";
import { classifySocialAuthFailure, createSocialAuthError } from "./socialAuth.ts";

function fakeClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

Deno.test("waits grow 1, 2, 4, 8, 16, then stay at 30 seconds", () => {
  assertEquals([...SIGN_IN_BACKOFF_STEPS_SECONDS], [1, 2, 4, 8, 16, 30]);
  assertEquals(
    [1, 2, 3, 4, 5, 6, 7, 12, 50].map(signInBackoffSeconds),
    [1, 2, 4, 8, 16, 30, 30, 30, 30],
  );
  assertEquals(signInBackoffSeconds(0), 0);
  assertEquals(signInBackoffSeconds(-1), 0);
});

Deno.test("tracker applies the sequence to consecutive failures of one button", () => {
  const clock = fakeClock();
  const tracker = createSignInBackoffTracker(clock.now);
  const waits: number[] = [];
  for (let i = 0; i < 7; i++) {
    waits.push(tracker.recordFailure("google"));
    assertEquals(tracker.remainingSeconds("google"), waits[i]);
    // Let the wait finish before the next try (no automatic retry happens).
    clock.advance(waits[i] * 1000);
    assertEquals(tracker.remainingSeconds("google"), 0);
  }
  assertEquals(waits, [1, 2, 4, 8, 16, 30, 30]);
  assertEquals(tracker.failureCount("google"), 7);
});

Deno.test("countdown label reads m:ss", () => {
  assertEquals(formatSignInBackoffLabel(4), "Try again in 0:04");
  assertEquals(formatSignInBackoffLabel(30), "Try again in 0:30");
  assertEquals(formatSignInBackoffLabel(1), "Try again in 0:01");
  assertEquals(formatSignInBackoffLabel(16), "Try again in 0:16");
});

Deno.test("remaining seconds count down every second and round up", () => {
  const clock = fakeClock();
  const tracker = createSignInBackoffTracker(clock.now);
  tracker.recordFailure("guest");
  tracker.recordFailure("guest");
  tracker.recordFailure("guest"); // third failure: 4 s
  assertEquals(tracker.remainingSeconds("guest"), 4);
  clock.advance(1);
  assertEquals(tracker.remainingSeconds("guest"), 4);
  clock.advance(999);
  assertEquals(tracker.remainingSeconds("guest"), 3);
  clock.advance(2500);
  assertEquals(tracker.remainingSeconds("guest"), 1);
  clock.advance(500);
  assertEquals(tracker.remainingSeconds("guest"), 0);
});

Deno.test("a successful sign-in resets every button's count", () => {
  const clock = fakeClock();
  const tracker = createSignInBackoffTracker(clock.now);
  tracker.recordFailure("google");
  tracker.recordFailure("google");
  tracker.recordFailure("apple");
  tracker.reset();
  assertEquals(tracker.failureCount("google"), 0);
  assertEquals(tracker.failureCount("apple"), 0);
  assertEquals(tracker.remainingSeconds("google"), 0);
  assertEquals(tracker.recordFailure("google"), 1);
});

Deno.test("a fresh tracker (app reopened) starts with no waits", () => {
  const first = createSignInBackoffTracker(fakeClock().now);
  first.recordFailure("google");
  const reopened = createSignInBackoffTracker(fakeClock().now);
  assertEquals(reopened.failureCount("google"), 0);
  assertEquals(reopened.remainingSeconds("google"), 0);
});

Deno.test("buttons back off independently", () => {
  const clock = fakeClock();
  const tracker = createSignInBackoffTracker(clock.now);
  tracker.recordFailure("google");
  tracker.recordFailure("google");
  tracker.recordFailure("google");
  assertEquals(tracker.remainingSeconds("google"), 4);
  assertEquals(tracker.remainingSeconds("apple"), 0);
  assertEquals(tracker.remainingSeconds("guest"), 0);
  assertEquals(tracker.recordFailure("apple"), 1);
  assertEquals(tracker.failureCount("google"), 3);
  assertEquals(tracker.failureCount("guest"), 0);
});

Deno.test("closing the Google or Apple sheet yourself is not a failure", () => {
  // AuthContext.handleSocialAuthFailure returns { error: null } for a cancel.
  assertEquals(isSignInFailure(null), false);
  assertEquals(isSignInFailure(undefined), false);
  // Defensive: a classified cancel error is never counted either.
  const cancelled = createSocialAuthError(
    classifySocialAuthFailure({
      provider: "apple",
      stage: "native_request",
      code: "ERR_REQUEST_CANCELED",
      message: "The user canceled the authorization attempt",
    }),
  );
  assertEquals(cancelled.socialAuthKind, "cancelled");
  assertEquals(isSignInFailure(cancelled), false);
  const googleCancel = createSocialAuthError(
    classifySocialAuthFailure({
      provider: "google",
      stage: "browser_session",
      message: "cancel",
      cancelled: true,
    }),
  );
  assertEquals(isSignInFailure(googleCancel), false);

  const clock = fakeClock();
  const tracker = createSignInBackoffTracker(clock.now);
  tracker.recordFailure("apple");
  clock.advance(1000);
  assertEquals(tracker.recordResult("apple", { error: null }), 0);
  assertEquals(tracker.recordResult("apple", { error: cancelled }), 0);
  assertEquals(tracker.failureCount("apple"), 1);
  assertEquals(tracker.remainingSeconds("apple"), 0);
});

Deno.test("real failures are counted through recordResult", () => {
  const clock = fakeClock();
  const tracker = createSignInBackoffTracker(clock.now);
  const failure = createSocialAuthError(
    classifySocialAuthFailure({
      provider: "google",
      stage: "token_exchange",
      message: "Something broke",
    }),
  );
  assertEquals(isSignInFailure(failure), true);
  assertEquals(isSignInFailure(new Error("Could not start a guest session. Try again.")), true);
  assertEquals(tracker.recordResult("google", { error: failure }), 1);
  assertEquals(tracker.remainingSeconds("google"), 1);
});

Deno.test("no automatic retry: the tracker only reports, listeners hear changes", () => {
  const clock = fakeClock();
  const tracker = createSignInBackoffTracker(clock.now);
  let notified = 0;
  const unsubscribe = tracker.subscribe(() => {
    notified++;
  });
  tracker.recordFailure("guest");
  assertEquals(notified, 1);
  clock.advance(5000);
  // Wait over: nothing is retried and nothing fires; the button is just free.
  assertEquals(tracker.remainingSeconds("guest"), 0);
  assertEquals(notified, 1);
  tracker.reset();
  assertEquals(notified, 2);
  unsubscribe();
  tracker.recordFailure("guest");
  assertEquals(notified, 2);
});

Deno.test("guest respects the longer wait without affecting other providers", () => {
  const clock = fakeClock();
  const tracker = createSignInBackoffTracker(clock.now);
  assertEquals(tracker.recordResult("guest", { error: { retryAfterSeconds: 3600 } }), 3600);
  assertEquals(formatSignInBackoffLabel(tracker.remainingSeconds("guest")), "Try again in 60:00");
  assertEquals(tracker.remainingSeconds("google"), 0);
  clock.advance(3600000);
  assertEquals(tracker.recordResult("guest", { error: { retryAfterSeconds: 1 } }), 2);
});
