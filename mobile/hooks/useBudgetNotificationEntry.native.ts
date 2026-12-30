import { useLayoutEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import * as Notifications from "expo-notifications";
import { onlineManager } from "@tanstack/react-query";
import { supabase } from "../supabase";
import type { GroupWithMembers } from "../types";
import { fetchWithAuth } from "../utils/api";
import { budgetBoundary, type Access } from "../utils/budgetAlert";

// Mount above the native preview tree, independent of inbox availability.
// The host must hide visual and accessibility trees (including portals) while
// covered and replace prior detail before revealing the next frame. A null
// replacement means neutral entry, never a return to the previous group.
export function useBudgetNotificationEntry(
  access: Access,
  replace: (group: GroupWithMembers | null) => void,
) {
  const [covered, setCovered] = useState(true);
  const current = useRef({ access, replace });
  const boundary = useRef<ReturnType<typeof budgetBoundary<GroupWithMembers>> | null>(null);
  useLayoutEffect(() => {
    current.current = { access, replace };
    boundary.current?.access(access);
  }, [access, replace]);

  useLayoutEffect(() => {
    const gate = budgetBoundary<GroupWithMembers>({
      cover: setCovered,
      replace: group => current.current.replace(group),
      async verify(hint, signal) {
        if (!onlineManager.isOnline() || signal.aborted) return null;
        const result = await supabase.rpc("open_budget_alert", { p_hint: hint })
          .abortSignal(signal).retry(false);
        return !result.error && typeof result.data === "string" &&
            /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(result.data)
          ? result.data : null;
      },
      async fresh(id, signal) {
        if (signal.aborted || !onlineManager.isOnline()) throw new Error("Unavailable");
        // Bypass all query caches and keep an expired alert from signing out
        // an unrelated account. Late responses are discarded by the boundary.
        const response = await fetchWithAuth("/groups/" + id, { cache: "no-store" }, "throw", 8000);
        if (signal.aborted || !response.ok) throw new Error("Unavailable");
        return response.json();
      },
    });
    boundary.current = gate;
    gate.access(current.current.access);
    function inspect(response?: Notifications.NotificationResponse) {
      try {
        const last = Notifications.getLastNotificationResponse();
        const data = (response ?? last)?.notification.request.content.data;
        if (data?.event !== "group_budget") return;
        gate.tap(data as Record<string, unknown>);
        if (last?.notification.request.content.data?.event === "group_budget" &&
            (!response || (last.notification.request.identifier === response.notification.request.identifier &&
              last.notification.request.content.data.hint === data.hint))) {
          Notifications.clearLastNotificationResponse();
        }
      } catch {
        // No supported native read means no proof of a safe destination.
        gate.tap({ event: "group_budget" });
      }
    }
    const listener = Notifications.addNotificationResponseReceivedListener(inspect);
    const lifecycle = AppState.addEventListener("change", state => {
      if (state !== "active") return gate.pause();
      inspect();
      gate.resume();
    });
    const auth = supabase.auth.onAuthStateChange(event => {
      if (event === "SIGNED_OUT") gate.access(null);
    });
    inspect();
    if (AppState.currentState === "active") gate.resume();
    return () => {
      gate.dispose();
      boundary.current = null;
      listener.remove();
      lifecycle.remove();
      auth.data.subscription.unsubscribe();
    };
  }, []);
  return covered;
}
