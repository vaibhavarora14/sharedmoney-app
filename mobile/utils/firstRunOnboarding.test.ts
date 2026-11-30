import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  FIRST_RUN_COPY,
  FIRST_RUN_GROUP_SUGGESTIONS,
  type FirstRunEligibilityInput,
  firstRunOnboardingCompletedProperties,
  firstRunOnboardingSeenKey,
  firstRunOnboardingShownProperties,
  firstRunOnboardingSkippedProperties,
  firstRunStep2GroupLabel,
  isDevForceFirstRunEnabled,
  isFirstRunOnboardingSeenValue,
  readFirstRunOpen,
  shouldStartFirstRunOnboarding,
  watchFirstRunCheck,
} from "./firstRunOnboarding.ts";

function baseEligibleInput(
  overrides: Partial<FirstRunEligibilityInput> = {},
): FirstRunEligibilityInput {
  return {
    forceDevOverride: false,
    phase: "open",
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
    groupsFetching: false,
    groupCount: 0,
    ...overrides,
  };
}

function starts(overrides: Partial<FirstRunEligibilityInput>): boolean {
  return shouldStartFirstRunOnboarding(baseEligibleInput(overrides));
}

const USER = "user-123";
const PENDING_KEYS = ["pending_invite_token", "pending_group_deep_link"];

function readOpen(
  stored: Record<string, string>,
  overrides: Partial<Parameters<typeof readFirstRunOpen>[0]> = {},
): Promise<boolean> {
  return readFirstRunOpen({
    userId: USER,
    getItem: (key) => Promise.resolve(stored[key] ?? null),
    pendingLinkKeys: PENDING_KEYS,
    hasPendingGuestUpgrade: () => Promise.resolve(false),
    ...overrides,
  });
}

Deno.test("eligible new user with zero groups starts first-run onboarding", () => {
  assertEquals(starts({}), true);
});

Deno.test("does not trigger while auth, profile, or groups are loading or errored", () => {
  assertEquals(starts({ authLoading: true }), false);
  assertEquals(starts({ profileLoading: true }), false);
  assertEquals(starts({ profileError: true }), false);
  assertEquals(starts({ hasProfile: false }), false);
  // A failed, paused, or first-loading groups query is not a success.
  assertEquals(starts({ groupsLoaded: false }), false);
  assertEquals(starts({ groupsFetching: true }), false);
});

Deno.test("waits for terms, guest name, and the storage answer", () => {
  assertEquals(starts({ needsTerms: true }), false);
  assertEquals(starts({ guestNameMissing: true }), false);
  assertEquals(starts({ phase: null }), false);
});

Deno.test("existing users and finished or running flows never start again", () => {
  assertEquals(starts({ groupCount: 1 }), false);
  assertEquals(starts({ phase: "closed" }), false);
  assertEquals(starts({ phase: "group" }), false);
  assertEquals(starts({ phase: "expense" }), false);
});

Deno.test("only triggers from Home (groups) route without a selected group or bill", () => {
  assertEquals(starts({ route: "profile" }), false);
  assertEquals(starts({ route: "settlements" }), false);
  assertEquals(starts({ hasSelectedGroup: true }), false);
  assertEquals(starts({ hasBillSplitToken: true }), false);
});

Deno.test("dev force override bypasses group count but respects onboarding and links", () => {
  const forced = { forceDevOverride: true };
  assertEquals(starts({ ...forced, groupCount: 4, groupsLoaded: false }), true);
  assertEquals(starts({ ...forced, needsTerms: true }), false);
  assertEquals(starts({ ...forced, phase: "closed" }), false);
});

Deno.test("storage opens the flow for a user with no flag and no saved links", async () => {
  assertEquals(await readOpen({}), true);
});

Deno.test("storage closes the flow for a seen user, only for that user", async () => {
  assertEquals(await readOpen({ [firstRunOnboardingSeenKey(USER)]: "1" }), false);
  assertEquals(await readOpen({ [firstRunOnboardingSeenKey("someone-else")]: "1" }), true);
});

Deno.test("a saved link or a waiting guest merge closes the flow", async () => {
  for (const key of PENDING_KEYS) {
    assertEquals(await readOpen({ [key]: "value" }), false);
  }
  assertEquals(
    await readOpen({}, { hasPendingGuestUpgrade: () => Promise.resolve(true) }),
    false,
  );
});

Deno.test("dev override ignores the seen flag but not a saved link", async () => {
  const seen = { [firstRunOnboardingSeenKey(USER)]: "1" };
  assertEquals(await readOpen(seen, { ignoreSeen: true }), true);
  assertEquals(
    await readOpen({ ...seen, [PENDING_KEYS[0]]: "value" }, { ignoreSeen: true }),
    false,
  );
});

Deno.test("unreadable storage rejects instead of looking like a new user", async () => {
  await assertRejects(() =>
    readOpen({}, { getItem: () => Promise.reject(new Error("storage down")) })
  );
  await assertRejects(() =>
    readOpen({}, { hasPendingGuestUpgrade: () => Promise.reject(new Error("storage down")) })
  );
});

Deno.test("the check reports the storage answer once", async () => {
  const results: boolean[] = [];
  watchFirstRunCheck(Promise.resolve(true), (open) => results.push(open), 5);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assertEquals(results, [true]);
});

Deno.test("the check falls through to Home on error, on no answer, and when it cannot start", async () => {
  const results: boolean[] = [];
  const record = (open: boolean) => results.push(open);
  watchFirstRunCheck(Promise.reject(new Error("storage down")), record, 5);
  watchFirstRunCheck(new Promise<boolean>(() => {}), record, 5);
  watchFirstRunCheck(null, record, 5);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assertEquals(results, [false, false, false]);
});

Deno.test("a cancelled check never reports", async () => {
  const results: boolean[] = [];
  const cancel = watchFirstRunCheck(Promise.resolve(true), (open) => results.push(open), 5);
  cancel();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assertEquals(results, []);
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
  assertEquals(FIRST_RUN_COPY.step1Label, "Step 1 of 2");
  assertEquals(FIRST_RUN_COPY.title, "Start with one group");
  assertEquals(
    FIRST_RUN_COPY.subtitle,
    "Name it, then add the first expense. Takes a minute.",
  );
  assertEquals(FIRST_RUN_COPY.groupNameLabel, "Group name");
  assertEquals(FIRST_RUN_COPY.groupNamePlaceholder, "Goa trip");
  assertEquals(FIRST_RUN_COPY.ctaLabel, "Create and add expense");
  assertEquals(FIRST_RUN_COPY.skipLabel, "Skip for now");
  assertEquals(FIRST_RUN_COPY.step2Label, "Step 2 of 2");
  assertEquals(FIRST_RUN_COPY.step2Title, "Add your first expense");
  assertEquals(
    FIRST_RUN_COPY.soloSplitHint,
    "Just you for now. You can invite people after saving.",
  );
  assertEquals(firstRunStep2GroupLabel("Goa trip"), "in Goa trip");
  assertEquals(firstRunStep2GroupLabel("  Flat 4B  "), "in Flat 4B");
  assertEquals(firstRunStep2GroupLabel(""), null);
  assertEquals(firstRunStep2GroupLabel(null), null);
  assertEquals(FIRST_RUN_GROUP_SUGGESTIONS.length > 0, true);
});
