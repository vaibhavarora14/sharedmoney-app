/**
 * Pure PostHog identity helpers (no RN / SDK imports) so Deno unit tests can
 * cover seed-user gating and person-property shaping.
 */

/** Fixed auth.users ids from supabase/seed.sql (Maestro / local E2E). */
export const SEED_AUTH_USER_IDS = new Set([
  "11111111-1111-1111-1111-111111111111", // alice@test.com
  "22222222-2222-2222-2222-222222222222", // bob@test.com
  "33333333-3333-3333-3333-333333333333", // charlie@test.com
  "44444444-4444-4444-4444-444444444444", // diana@test.com
]);

export type AnalyticsPersonProperties = {
  /** True while the Supabase user is anonymous. False after they link or merge. */
  is_guest?: boolean;
};

/**
 * Local seed identities must never become PostHog distinct_ids when a build
 * points at SharedMoney Production (common for Maestro release builds).
 */
export function isSeedAuthUserId(userId: string | null | undefined): boolean {
  if (!userId) return false;
  return SEED_AUTH_USER_IDS.has(userId);
}

/**
 * Keep only non-PII person props (`is_guest`) before identify().
 * Never attach email, name, or other PII to PostHog person profiles.
 */
export function buildAnalyticsPersonProperties(
  input?: AnalyticsPersonProperties | null,
): AnalyticsPersonProperties | undefined {
  if (!input) return undefined;

  if (input.is_guest === true || input.is_guest === false) {
    return { is_guest: input.is_guest };
  }

  return undefined;
}

/** Stable key so we re-identify only when non-PII person props change. */
export function analyticsPersonPropertiesKey(
  props?: AnalyticsPersonProperties | null,
): string {
  if (!props) return "";
  const guest = props.is_guest === true ? "1" : props.is_guest === false ? "0" : "";
  return `guest=${guest}`;
}
