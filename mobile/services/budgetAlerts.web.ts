// Budget alerts are phone-only (#828). Web keeps no local alert state.
import type { PushRegistrationSource } from "../utils/budgetAlertInstallation";

export function budgetAlertsHandleSessionChange(_userId: string | null, _guest: boolean): void {}
export function budgetAlertsWipeForSignOut(): void {}
export function budgetAlertsOnPushRegistered(_token: string, _source: PushRegistrationSource): void {}
export function budgetAlertsOnPushDisabled(): void {}
export function budgetAlertsOnForeground(): void {}
export function decideNotificationPresentation(_notification: unknown): boolean | null {
  return null;
}
