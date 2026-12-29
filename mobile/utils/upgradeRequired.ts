/**
 * HTTP 426 (Upgrade Required) handling shared by every request path (#804).
 *
 * The server answers 426 when the app is below the minimum supported
 * version. Signed-in calls (fetchWithAuth) and signed-out calls (guest start,
 * WhatsApp code) all route a 426 through `handleUpgradeRequired`, which shows
 * the existing full-screen update message via the UpgradeProvider.
 *
 * Pure: no React or React Native imports, so Deno tests can run it.
 * UpgradeContext registers the real trigger with `setGlobalUpgradeTrigger`.
 */

export const UPGRADE_REQUIRED_STATUS = 426;
export const DEFAULT_UPGRADE_REQUIRED_MESSAGE = "Please update your app to continue.";

export type UpgradeTrigger = (message?: string, details?: string) => void;

let globalUpgradeTrigger: UpgradeTrigger | null = null;

/** Called by UpgradeProvider on mount (and with null on unmount). */
export function setGlobalUpgradeTrigger(trigger: UpgradeTrigger | null): void {
  globalUpgradeTrigger = trigger;
}

/**
 * Show the force-update screen if the UpgradeProvider is mounted.
 * Safe to call from outside React (request helpers).
 */
export function triggerGlobalUpgrade(message?: string, details?: string): void {
  if (globalUpgradeTrigger) {
    globalUpgradeTrigger(message, details);
  } else {
    console.warn("UpgradeProvider not mounted, cannot show upgrade modal");
  }
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Read `{ error, details }` from a 426 body (already parsed JSON or the
 * `parseApiErrorBody` result). Anything unreadable falls back to the default
 * message, as fetchWithAuth always did.
 */
export function readUpgradeRequiredBody(
  body: unknown,
): { message: string; details?: string } {
  const record = body && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : null;
  const message = readNonEmptyString(record?.error) ?? DEFAULT_UPGRADE_REQUIRED_MESSAGE;
  const details = readNonEmptyString(record?.details);
  return details ? { message, details } : { message };
}

/**
 * If `status` is 426, show the update screen and return true. Otherwise do
 * nothing and return false, so callers keep their normal error handling.
 */
export function handleUpgradeRequired(
  status: number,
  body: unknown,
  trigger: UpgradeTrigger = triggerGlobalUpgrade,
): boolean {
  if (status !== UPGRADE_REQUIRED_STATUS) return false;
  const { message, details } = readUpgradeRequiredBody(body);
  trigger(message, details);
  return true;
}
