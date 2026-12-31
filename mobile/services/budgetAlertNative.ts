import { requireOptionalNativeModule } from "expo-modules-core";
import type { BudgetAlertNative } from "../utils/budgetAlertStore";

let cached: BudgetAlertNative | null | undefined;

/**
 * The local budget alert store module, or null in builds without it (web,
 * Expo Go, older binaries). Every caller treats null as "alerts off".
 */
export function getBudgetAlertNative(): BudgetAlertNative | null {
  if (cached !== undefined) return cached;
  try {
    cached = requireOptionalNativeModule<BudgetAlertNative>("BudgetAlertStore") ?? null;
  } catch {
    cached = null;
  }
  return cached;
}
