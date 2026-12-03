import { assertEquals } from "jsr:@std/assert@1";
import {
  ONBOARDING_REPLAY_CONFIG,
  shouldRecordOnboardingReplay,
} from "./onboardingReplay.ts";

Deno.test("onboarding replay covers auth, first group, and first expense only", () => {
  assertEquals(
    shouldRecordOnboardingReplay({
      screenName: "auth",
      isAuthenticated: false,
    }),
    true,
  );
  assertEquals(
    shouldRecordOnboardingReplay({
      screenName: "groups",
      isAuthenticated: true,
      groupsLoaded: true,
      groupCount: 0,
    }),
    true,
  );
  assertEquals(
    shouldRecordOnboardingReplay({
      screenName: "transaction-form",
      isAuthenticated: true,
      firstRunPhase: "expense",
    }),
    true,
  );
  assertEquals(
    shouldRecordOnboardingReplay({
      screenName: "groups",
      isAuthenticated: true,
      groupsLoaded: true,
      groupCount: 2,
      firstRunPhase: "closed",
    }),
    false,
  );
  assertEquals(
    shouldRecordOnboardingReplay({
      screenName: "create-group",
      isAuthenticated: true,
      groupsLoaded: true,
      groupCount: 0,
    }),
    true,
  );
  assertEquals(
    shouldRecordOnboardingReplay({
      screenName: "create-group",
      isAuthenticated: true,
      groupsLoaded: true,
      groupCount: 3,
      firstRunPhase: "closed",
    }),
    false,
  );
  assertEquals(
    shouldRecordOnboardingReplay({
      screenName: "transaction-form",
      isAuthenticated: true,
      groupsLoaded: true,
      groupCount: 3,
      firstRunPhase: "closed",
    }),
    false,
  );
});

Deno.test("onboarding replay waits for auth and group state to resolve", () => {
  assertEquals(
    shouldRecordOnboardingReplay({
      screenName: "auth",
      isAuthenticated: false,
      authLoading: true,
    }),
    false,
  );
  assertEquals(
    shouldRecordOnboardingReplay({
      screenName: "groups",
      isAuthenticated: true,
      groupsLoaded: false,
      groupCount: 0,
    }),
    false,
  );
});

Deno.test("replay settings mask content, disable optional capture, and start off", () => {
  assertEquals(ONBOARDING_REPLAY_CONFIG.enableSessionReplayAtInit, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.native.maskAllTextInputs, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.native.maskAllImages, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.native.maskAllSandboxedViews, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.nativeConsoleCapture, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.nativeNetworkCapture, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.native.captureTouches, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.nativeExceptionConsoleCapture, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.nativeDisableGeoip, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.nativeUncaughtExceptionCapture, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.nativeUnhandledRejectionCapture, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.nativeExceptionStepsEnabled, false);

  assertEquals(ONBOARDING_REPLAY_CONFIG.web.disable_session_recording, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.webIpCapture, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.webExceptionAutocapture, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.webUnhandledRejectionCapture, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.webExceptionConsoleCapture, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.webConsoleCapture, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.web.autocapture, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.web.capture_pageview, false);
  assertEquals(ONBOARDING_REPLAY_CONFIG.web.person_profiles, "identified_only");
  assertEquals(ONBOARDING_REPLAY_CONFIG.web.persistence, "memory");
  assertEquals(ONBOARDING_REPLAY_CONFIG.web.session_recording.maskAllInputs, true);
  assertEquals(ONBOARDING_REPLAY_CONFIG.web.session_recording.maskTextSelector, "*");
  assertEquals(
    ONBOARDING_REPLAY_CONFIG.web.session_recording.recordCrossOriginIframes,
    false,
  );
});
