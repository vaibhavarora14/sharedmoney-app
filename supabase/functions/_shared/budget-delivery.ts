import { isValidExpoPushToken } from "./notification-contract.ts";

export interface BudgetDelivery {
  reserve(): Promise<string[]>;
  claim(hint: string): Promise<string | null>;
  handoff(message: ReturnType<typeof budgetMessage>): Promise<void>;
}

const opaque = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// Explicit allowlist. No expense or notification snapshot enters this formatter.
function budgetMessage(to: string, hint: string) {
  return {
    to,
    title: "Budget update",
    body: "Open the app to check the latest status.",
    data: { event: "group_budget", hint },
  };
}

export async function deliverBudgetAlerts(delivery: BudgetDelivery): Promise<void> {
  try {
    const hints = await delivery.reserve();
    const sent = new Set<string>();
    for (const hint of new Set(hints)) {
      if (typeof hint !== "string" || !opaque.test(hint)) continue;
      try {
        const address = await delivery.claim(hint);
        if (!isValidExpoPushToken(address) || sent.has(address)) continue;
        sent.add(address);
        await delivery.handoff(budgetMessage(address, hint));
      } catch {
        // Claims remain consumed even if the provider reply was lost.
      }
    }
  } catch {
    // Never retry an uncertain reservation or include provider data in errors.
  }
}
