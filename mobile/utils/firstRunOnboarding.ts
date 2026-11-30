/**
 * Pure eligibility rules, storage keys, copy, and PII-safe analytics payloads
 * for SP-22 ("first-expense onboarding").
 *
 * Analytics properties are strictly enums, booleans, and platform tags — never
 * group names, user names, emails, phones, or amounts.
 */

export const FIRST_RUN_COPY = {
  step1Label: "Step 1 of 2",
  title: "Start with one group",
  subtitle: "Name it, then add the first expense. Takes a minute.",
  ctaLabel: "Create & add expense",
  skipLabel: "Skip for now",
  step2Hint: "Step 2 of 2 · Add your first expense",
} as const;

export const FIRST_RUN_GROUP_SUGGESTIONS = [
  "Trip",
  "Flatmates",
  "Dinner",
  "Friends",
] as const;

export type FirstRunStep = "group" | "expense";

export function firstRunOnboardingSeenKey(userId: string): string {
  return `@sharedmoney/first_run_onboarding_seen:${userId}`;
}

export function isFirstRunOnboardingSeenValue(
  value: string | null | undefined,
): boolean {
  return value === "1" || value === "true";
}

/**
 * Dev-only escape hatch for screenshot/QA verification.
 * Default path reads `process.env.EXPO_PUBLIC_FORCE_FIRST_RUN` directly so
 * Expo/Metro can inline it in web and native bundles.
 * Always returns false in production (`isDev === false`).
 */
export function isDevForceFirstRunEnabled(
  isDev: boolean,
  env?: Record<string, string | undefined>,
): boolean {
  if (!isDev) return false;
  const value = env
    ? env.EXPO_PUBLIC_FORCE_FIRST_RUN
    : process.env.EXPO_PUBLIC_FORCE_FIRST_RUN;
  return value === "true" || value === "1";
}

export interface FirstRunEligibilityInput {
  /** Dev-only override (`__DEV__ && EXPO_PUBLIC_FORCE_FIRST_RUN`). */
  forceDevOverride?: boolean;
  userId: string | null | undefined;
  authLoading: boolean;
  profileLoading: boolean;
  profileError: boolean;
  hasProfile: boolean;
  needsTerms: boolean;
  guestNameMissing: boolean;
  route: string;
  hasSelectedGroup: boolean;
  hasBillSplitToken: boolean;
  groupsLoaded: boolean;
  groupsLoading: boolean;
  groupsFetching?: boolean;
  groupsError: boolean;
  groupCount: number;
  initialUrlProcessed: boolean;
  hasPendingInviteLink: boolean;
  hasPendingGroupLink: boolean;
  hasPendingProfileLink: boolean;
  hasPendingGuestUpgrade?: boolean;
  hasConsumedInviteThisSession?: boolean;
  alreadyShownForUser: boolean | null;
}

/**
 * Decide whether to enter the first-run "Create your first group -> Add expense"
 * flow for the current signed-in user.
 */
export function shouldStartFirstRunOnboarding(
  input: FirstRunEligibilityInput,
): boolean {
  if (!input.userId) return false;
  if (
    input.authLoading ||
    input.profileLoading ||
    input.profileError ||
    !input.hasProfile
  ) {
    return false;
  }
  if (input.needsTerms || input.guestNameMissing) return false;
  if (input.hasBillSplitToken) return false;
  if (input.route !== "groups" || input.hasSelectedGroup) return false;
  if (!input.initialUrlProcessed) return false;
  if (
    input.hasPendingInviteLink ||
    input.hasPendingGroupLink ||
    input.hasPendingProfileLink ||
    input.hasPendingGuestUpgrade ||
    input.hasConsumedInviteThisSession
  ) {
    return false;
  }

  if (input.forceDevOverride) {
    return true;
  }

  if (!input.groupsLoaded || input.groupsLoading || input.groupsFetching || input.groupsError) {
    return false;
  }
  if (input.groupCount > 0) return false;
  if (input.alreadyShownForUser !== false) return false;

  return true;
}

export function firstRunOnboardingShownProperties(input: {
  platform: string;
  isGuest: boolean;
}): { platform: string; is_guest: boolean } {
  return {
    platform: input.platform,
    is_guest: input.isGuest,
  };
}

export function firstRunOnboardingSkippedProperties(input: {
  step: FirstRunStep;
  platform: string;
}): { step: FirstRunStep; platform: string } {
  return {
    step: input.step,
    platform: input.platform,
  };
}

export function firstRunOnboardingCompletedProperties(input: {
  platform: string;
  isGuest: boolean;
}): { platform: string; is_guest: boolean } {
  return {
    platform: input.platform,
    is_guest: input.isGuest,
  };
}
