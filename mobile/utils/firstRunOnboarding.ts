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
  groupNameLabel: "Group name",
  groupNamePlaceholder: "Goa trip",
  ctaLabel: "Create and add expense",
  skipLabel: "Skip for now",
  step2Label: "Step 2 of 2",
  step2Title: "Add your first expense",
  soloSplitHint: "Just you for now. You can invite people after saving.",
} as const;

export function firstRunStep2GroupLabel(groupName?: string | null): string | null {
  const trimmed = groupName?.trim();
  return trimmed ? `in ${trimmed}` : null;
}

export const FIRST_RUN_GROUP_SUGGESTIONS = [
  "Trip",
  "Flatmates",
  "Dinner",
  "Friends",
] as const;

export type FirstRunStep = "group" | "expense";

/**
 * One state per signed-in user. `open` means the flow may still start, the two
 * steps mean it is on screen, and `closed` is final until the next sign-in.
 * No phase at all (null) means storage has not answered yet.
 */
export type FirstRunPhase = "open" | FirstRunStep | "closed";

/** Home is never held back longer than this while storage and links settle. */
export const FIRST_RUN_CHECK_TIMEOUT_MS = 3_000;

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

/**
 * What storage says about starting the flow for this user. Rejects when storage
 * cannot be read, so an unknown answer is never mistaken for a new user.
 */
export async function readFirstRunOpen(input: {
  userId: string;
  getItem: (key: string) => Promise<string | null>;
  /** Links saved for after sign-in. Any of them takes priority over the flow. */
  pendingLinkKeys: readonly string[];
  hasPendingGuestUpgrade: () => Promise<boolean>;
  /** Dev-only override (`__DEV__ && EXPO_PUBLIC_FORCE_FIRST_RUN`). */
  ignoreSeen?: boolean;
}): Promise<boolean> {
  const [seen, guestUpgrade, pendingLinks] = await Promise.all([
    input.getItem(firstRunOnboardingSeenKey(input.userId)),
    input.hasPendingGuestUpgrade(),
    Promise.all(input.pendingLinkKeys.map((key) => input.getItem(key))),
  ]);
  if (guestUpgrade || pendingLinks.some(Boolean)) return false;
  return input.ignoreSeen === true || !isFirstRunOnboardingSeenValue(seen);
}

/**
 * Reports the check once and returns a cancel function. A rejection, or no
 * answer in time, reports false so the app falls through to Home. Pass null
 * while the check cannot start yet; the time limit still applies.
 */
export function watchFirstRunCheck(
  check: Promise<boolean> | null,
  onSettled: (open: boolean) => void,
  timeoutMs: number = FIRST_RUN_CHECK_TIMEOUT_MS,
): () => void {
  let done = false;
  const settle = (open: boolean) => {
    if (done) return;
    cancel();
    onSettled(open);
  };
  const timer = setTimeout(() => settle(false), timeoutMs);
  const cancel = () => {
    done = true;
    clearTimeout(timer);
  };
  check?.then(settle, () => settle(false));
  return cancel;
}

export interface FirstRunEligibilityInput {
  /** Dev-only override (`__DEV__ && EXPO_PUBLIC_FORCE_FIRST_RUN`). */
  forceDevOverride?: boolean;
  phase: FirstRunPhase | null;
  authLoading: boolean;
  profileLoading: boolean;
  profileError: boolean;
  hasProfile: boolean;
  needsTerms: boolean;
  guestNameMissing: boolean;
  route: string;
  hasSelectedGroup: boolean;
  hasBillSplitToken: boolean;
  /** The groups query succeeded. Loading, paused, and failed are all false. */
  groupsLoaded: boolean;
  groupsFetching: boolean;
  groupCount: number;
}

/**
 * Decide whether to enter the first-run "Create your first group -> Add expense"
 * flow for the current signed-in user. The seen flag, saved links, and links
 * opened this session are already folded into `phase`.
 */
export function shouldStartFirstRunOnboarding(
  input: FirstRunEligibilityInput,
): boolean {
  if (input.phase !== "open") return false;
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
  if (input.forceDevOverride) return true;
  return input.groupsLoaded && !input.groupsFetching && input.groupCount === 0;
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
