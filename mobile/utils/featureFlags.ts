export function isTransactionNotificationsEnabled(
  response: { feature_enabled?: boolean } | undefined,
): boolean {
  return response?.feature_enabled === true;
}

/**
 * Group budgets (#796), flag `group-budgets`. Only an explicit server "yes"
 * shows the Budget row and card: off, unknown, loading or an error is no.
 */
export function isGroupBudgetsEnabled(
  response: { feature_enabled?: boolean } | null | undefined,
): boolean {
  return response?.feature_enabled === true;
}
