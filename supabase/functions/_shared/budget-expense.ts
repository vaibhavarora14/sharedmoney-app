import { createClient } from "@supabase/supabase-js";
import { scheduleBackgroundWork } from "./background.ts";
import { deliverBudgetAlerts } from "./budget-delivery.ts";
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from "./env.ts";

interface CommittedExpense {
  id: number;
  group_id?: string | null;
  type: string;
  updated_at?: string;
}

export function afterBudgetExpense(tx: CommittedExpense, actor: string): void {
  if (!tx.group_id || tx.type !== "expense" || !tx.updated_at || !SUPABASE_SERVICE_ROLE_KEY) return;
  scheduleBackgroundWork(dispatch(tx, actor).catch(() => undefined), "budget-delivery");
}

async function dispatch(tx: CommittedExpense, actor: string) {
  if (!SUPABASE_SERVICE_ROLE_KEY) return;
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  await deliverBudgetAlerts({
    async reserve() {
      const { data, error } = await admin.rpc("reserve_budget_alerts", {
        p_group: tx.group_id, p_tx: tx.id, p_stamp: tx.updated_at, p_actor: actor,
      });
      return !error && Array.isArray(data) ? data : [];
    },
    async claim(hint) {
      const { data, error } = await admin.rpc("claim_budget_phone", { p_hint: hint });
      return !error && typeof data === "string" ? data : null;
    },
    async handoff(message) {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const access = Deno.env.get("EXPO_ACCESS_TOKEN");
      if (access) headers.Authorization = "Bearer " + access;
      const response = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(3000),
        body: JSON.stringify(message),
      });
      await response.body?.cancel();
    },
  });
}
