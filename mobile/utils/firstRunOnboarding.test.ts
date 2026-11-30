import { assertEquals } from "jsr:@std/assert@1";
import {
  FIRST_RUN_COPY,
  FIRST_RUN_GROUP_SUGGESTIONS,
  type FirstRunEligibilityInput,
  firstRunOnboardingCompletedProperties,
  firstRunOnboardingSeenKey,
  firstRunOnboardingShownProperties,
  firstRunOnboardingSkippedProperties,
  isDevForceFirstRunEnabled,
  isFirstRunOnboardingSeenValue,
  shouldStartFirstRunOnboarding,
} from "./firstRunOnboarding.ts";

function baseEligibleInput(
  overrides: Partial<FirstRunEligibilityInput> = {},
): FirstRunEligibilityInput {
  return {
    forceDevOverride: false,
    userId: "user-123",
    authLoading: false,
    profileLoading: false,
    profileError: false,
    hasProfile: true,
    needsTerms: false,
    guestNameMissing: false,
    route: "groups",
    hasSelectedGroup: false,
    hasBillSplitToken: false,
    groupsLoaded: true,
    groupsLoading: false,
    groupsFetching: false,
    groupsError: false,
    groupCount: 0,
    initialUrlProcessed: true,
    hasPendingInviteLink: false,
    hasPendingGroupLink: false,
    hasPendingProfileLink: false,
    hasPendingGuestUpgrade: false,
    hasConsumedInviteThisSession: false,
    alreadyShownForUser: false,
    ...overrides,
  };
}

Deno.test("eligible new user with zero groups starts first-run onboarding", () => {
  assertEquals(shouldStartFirstRunOnboarding(baseEligibleInput()), true);
});

Deno.test("does not trigger while auth, profile, or groups are loading or errored", () => {
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ userId: null })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ authLoading: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ profileLoading: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ profileError: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ hasProfile: false })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ groupsLoaded: false })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ groupsLoading: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ groupsFetching: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ groupsError: true })),
    false,
  );
});

Deno.test("waits for terms, guest name, initial URL, and AsyncStorage flag", () => {
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ needsTerms: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ guestNameMissing: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ initialUrlProcessed: false })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ alreadyShownForUser: null })),
    false,
  );
});

Deno.test("existing users and already-shown users never see first-run onboarding", () => {
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ groupCount: 1 })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ alreadyShownForUser: true })),
    false,
  );
});

Deno.test("pending invite, group, profile, bill split, or guest merge blocks onboarding", () => {
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ hasPendingInviteLink: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ hasPendingGroupLink: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ hasPendingProfileLink: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ hasBillSplitToken: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ hasPendingGuestUpgrade: true })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(
      baseEligibleInput({ hasConsumedInviteThisSession: true }),
    ),
    false,
  );
});

Deno.test("only triggers from Home (groups) route without a selected group", () => {
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ route: "profile" })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ route: "settlements" })),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(baseEligibleInput({ hasSelectedGroup: true })),
    false,
  );
});

Deno.test("dev force override bypasses group count and seen flag but respects onboarding and deep links", () => {
  assertEquals(
    shouldStartFirstRunOnboarding(
      baseEligibleInput({
        forceDevOverride: true,
        groupCount: 4,
        alreadyShownForUser: true,
        groupsLoaded: false,
      }),
    ),
    true,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(
      baseEligibleInput({
        forceDevOverride: true,
        needsTerms: true,
      }),
    ),
    false,
  );
  assertEquals(
    shouldStartFirstRunOnboarding(
      baseEligibleInput({
        forceDevOverride: true,
        hasPendingInviteLink: true,
      }),
    ),
    false,
  );
});

Deno.test("isDevForceFirstRunEnabled only honors env var when __DEV__ is true", () => {
  assertEquals(
    isDevForceFirstRunEnabled(false, { EXPO_PUBLIC_FORCE_FIRST_RUN: "true" }),
    false,
  );
  assertEquals(
    isDevForceFirstRunEnabled(false, { EXPO_PUBLIC_FORCE_FIRST_RUN: "1" }),
    false,
  );
  assertEquals(
    isDevForceFirstRunEnabled(true, { EXPO_PUBLIC_FORCE_FIRST_RUN: "true" }),
    true,
  );
  assertEquals(
    isDevForceFirstRunEnabled(true, { EXPO_PUBLIC_FORCE_FIRST_RUN: "1" }),
    true,
  );
  assertEquals(
    isDevForceFirstRunEnabled(true, { EXPO_PUBLIC_FORCE_FIRST_RUN: "false" }),
    false,
  );
  assertEquals(isDevForceFirstRunEnabled(true, {}), false);

  const key = "EXPO_PUBLIC_FORCE_FIRST_RUN";
  const previous = Deno.env.get(key);
  try {
    Deno.env.set(key, "true");
    assertEquals(isDevForceFirstRunEnabled(true), true);
    assertEquals(isDevForceFirstRunEnabled(false), false);
  } finally {
    if (previous === undefined) Deno.env.delete(key);
    else Deno.env.set(key, previous);
  }
});

Deno.test("storage keys are per-user and seen values accept '1' or 'true'", () => {
  assertEquals(
    firstRunOnboardingSeenKey("user-a"),
    "@sharedmoney/first_run_onboarding_seen:user-a",
  );
  assertEquals(
    firstRunOnboardingSeenKey("user-b"),
    "@sharedmoney/first_run_onboarding_seen:user-b",
  );
  assertEquals(isFirstRunOnboardingSeenValue("1"), true);
  assertEquals(isFirstRunOnboardingSeenValue("true"), true);
  assertEquals(isFirstRunOnboardingSeenValue("0"), false);
  assertEquals(isFirstRunOnboardingSeenValue(null), false);
  assertEquals(isFirstRunOnboardingSeenValue(undefined), false);
});

Deno.test("analytics property builders contain only safe enums/booleans and no PII", () => {
  assertEquals(
    firstRunOnboardingShownProperties({ platform: "ios", isGuest: false }),
    { platform: "ios", is_guest: false },
  );
  assertEquals(
    firstRunOnboardingShownProperties({ platform: "web", isGuest: true }),
    { platform: "web", is_guest: true },
  );
  assertEquals(
    firstRunOnboardingSkippedProperties({ step: "group", platform: "android" }),
    { step: "group", platform: "android" },
  );
  assertEquals(
    firstRunOnboardingSkippedProperties({ step: "expense", platform: "ios" }),
    { step: "expense", platform: "ios" },
  );
  assertEquals(
    firstRunOnboardingCompletedProperties({ platform: "android", isGuest: true }),
    { platform: "android", is_guest: true },
  );
});

Deno.test("first-run copy and suggestions are short and defined", () => {
  assertEquals(FIRST_RUN_COPY.title, "Start with one group");
  assertEquals(
    FIRST_RUN_COPY.subtitle,
    "Name it, then add the first expense. Takes a minute.",
  );
  assertEquals(FIRST_RUN_COPY.skipLabel, "Skip for now");
  assertEquals(FIRST_RUN_GROUP_SUGGESTIONS.length > 0, true);
});
