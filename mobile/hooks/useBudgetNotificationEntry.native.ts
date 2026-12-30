import { useLayoutEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import * as Notifications from "expo-notifications";
import { supabase } from "../supabase";
import type { GroupWithMembers } from "../types";
import { getAuthToken } from "../utils/api";
import { APP_VERSION } from "../constants/version";
import { authenticatedRequestHeaders } from "../utils/authenticatedRequestHeaders";
import { budgetBoundary, type Access } from "../utils/budgetAlert";

// A native source must provide current and transition evidence. Unknown
// connectivity is not proof, even when the query library defaults online.
export interface BudgetConnectivity {
  online(): boolean | undefined;
  subscribe(listener: (online: boolean | undefined) => void): () => void;
}

// Mount above the native preview tree, independent of inbox availability.
// The host must hide visual and accessibility trees (including portals) while
// covered and replace prior detail before revealing the next frame. A null
// replacement means neutral entry, never a return to the previous group.
export function useBudgetNotificationEntry(
  access: Access,
  connectivity: BudgetConnectivity,
  // Must resolve only AFTER native intent delivery (including forwarded
  // actions) has settled for this activation. AppState alone is insufficient.
  afterNativeDispatch: (signal: AbortSignal) => Promise<void>,
  replace: (group: GroupWithMembers | null) => void,
) {
  const [covered, setCovered] = useState(true);
  // An Expo response can arrive twice (native snapshot and listener).
  // Once dropped offline, a duplicate cannot prove a distinct tap. Remember
  // only existing native request IDs for this mounted root, never payloads.
  const dropped = useRef(new Set<string>());
  const current = useRef({ access, replace, afterNativeDispatch });
  const boundary = useRef<ReturnType<typeof budgetBoundary<GroupWithMembers>> | null>(null);
  useLayoutEffect(() => {
    current.current = { access, replace, afterNativeDispatch };
    boundary.current?.access(access);
  }, [access, replace, afterNativeDispatch]);

  useLayoutEffect(() => {
    setCovered(true);
    let outstanding: string | undefined;
    const gate = budgetBoundary<GroupWithMembers>({
      cover: setCovered,
      replace(group) {
        outstanding = undefined;
        current.current.replace(group);
      },
      async verify(hint, signal) {
        if (connectivity.online() !== true || signal.aborted) return null;
        const result = await supabase.rpc("open_budget_alert", { p_hint: hint })
          .abortSignal(signal).retry(false);
        return !result.error && typeof result.data === "string" &&
            /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(result.data)
          ? result.data : null;
      },
      async fresh(id, signal) {
        if (signal.aborted || connectivity.online() !== true) throw new Error("Unavailable");
        // Bypass all query caches and keep an expired alert from signing out
        // an unrelated account. Late responses are discarded by the boundary.
        const api = process.env.EXPO_PUBLIC_API_URL;
        const credential = await getAuthToken();
        if (!api || !credential || signal.aborted) throw new Error("Unavailable");
        const response = await fetch(api + "/groups/" + id, {
          cache: "no-store", signal, headers: authenticatedRequestHeaders(credential, APP_VERSION),
        });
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
        const id = (response ?? last)?.notification.request.identifier;
        outstanding = id;
        if (id && connectivity.online() !== true) dropped.current.add(id);
        gate.tap(id && !dropped.current.has(id)
          ? data as Record<string, unknown> : { event: "group_budget" });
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
    const disconnect = connectivity.subscribe(online => {
      if (online !== true) {
        if (outstanding) dropped.current.add(outstanding);
        gate.offline();
      }
    });
    const listener = Notifications.addNotificationResponseReceivedListener(inspect);
    let activation: AbortController | undefined;
    function activate() {
      activation?.abort();
      const controller = new AbortController();
      activation = controller;
      const { signal } = controller;
      const timeout = setTimeout(() => {
        controller.abort();
        gate.tap({ event: "group_budget" });
        gate.resume();
      }, 12000);
      signal.addEventListener("abort", () => clearTimeout(timeout));
      void (async () => {
        try {
          await current.current.afterNativeDispatch(signal);
          if (!signal.aborted) inspect();
        } catch {
          if (!signal.aborted) gate.tap({ event: "group_budget" });
        }
        clearTimeout(timeout);
        if (!signal.aborted) gate.resume();
      })();
    }
    const lifecycle = AppState.addEventListener("change", state => {
      if (state !== "active") {
        activation?.abort();
        gate.pause();
      } else activate();
    });
    const auth = supabase.auth.onAuthStateChange(event => {
      if (event === "SIGNED_OUT") gate.access(null);
    });
    inspect();
    if (AppState.currentState === "active") activate();
    return () => {
      activation?.abort();
      gate.dispose();
      boundary.current = null;
      listener.remove();
      disconnect();
      lifecycle.remove();
      auth.data.subscription.unsubscribe();
    };
  }, [connectivity]);
  return covered;
}
