import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Keyboard } from "react-native";
import { randomUUID } from "expo-crypto";
import { onlineManager } from "@tanstack/react-query";
import { supabase } from "../supabase";
import type { GroupBudget, GroupBudgetStatus } from "../utils/groupBudget";

type Snapshot = { epoch: string; revision: string; incarnation: string | null };
type View = Snapshot & { scope: string; status?: GroupBudgetStatus; failed?: boolean };
type Operation = Snapshot & { operation: string; remove: boolean; scope: string };
type Action = "prepare" | "lookup" | "totals" | "save" | "remove" | "check";
type Outcome = { outcome: "applied" | "superseded" | "rejected" | "pending" };
const connection = "Unable to connect to the server. Please check your internet connection and try again.";

// Keep the receipt key, never the amount, across dismissal and group navigation.
const unresolved = new Map<string, Operation>();
supabase.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_OUT") unresolved.clear();
});

export function useGroupBudget(group: string, account: string | undefined, eligible: boolean,
  transactions: unknown, groupData: unknown) {
  const scope = eligible && account ? account + "/" + group : "";
  const [view, setView] = useState<View>();
  const [editor, setEditor] = useState<(Snapshot & {scope:string})>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [notice, setNotice] = useState("");
  const generation = useRef(0);
  const lastVerified = useRef<Snapshot | undefined>(undefined);
  const locked = useRef(false);
  const current = scope && view?.scope === scope ? view : undefined;

  const call = useCallback(async <T,>(action: Action, input: object = {}): Promise<T | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const result = await supabase.rpc("group_budget", {
        p_group: group, p_account: account, p_action: action, p_input: input,
      }).abortSignal(controller.signal);
      if (result.error) throw new Error("Budget unavailable");
      return result.data as T | null;
    } finally {
      clearTimeout(timer);
    }
  }, [account, group]);

  const dismiss = useCallback(() => {
    setEditor(undefined);
    setError("");
    setNotice("");
  }, []);

  const refresh = useCallback(async (background = false) => {
    const id = ++generation.current;
    const live = () => generation.current === id;
    locked.current = false;
    setBusy("");
    if (!background) setView(undefined);
    if (!scope || (AppState.currentState && AppState.currentState !== "active") || !onlineManager.isOnline()) {
      setView(undefined);
      return;
    }
    try {
      const snapshot = await call<Snapshot>("lookup");
      if (!live()) return;
      if (!snapshot?.epoch || !snapshot.revision) {
        unresolved.delete(scope);
        setView(undefined);
        dismiss();
        return;
      }
      const previous = lastVerified.current;
      if (previous?.epoch !== snapshot.epoch || previous?.revision !== snapshot.revision) {
        setError("");
        if (previous?.epoch !== snapshot.epoch) setNotice("");
      }
      lastVerified.current = snapshot;
      setEditor(old => old && old.scope === scope && old.epoch === snapshot.epoch &&
        old.revision === snapshot.revision ? old : undefined);
      const op = unresolved.get(scope);
      if (op && op.epoch !== snapshot.epoch) unresolved.delete(scope);
      setUncertain(unresolved.has(scope));
      const next = { ...snapshot, scope };
      setView(old => background && old && old.scope === scope && old.epoch === snapshot.epoch &&
        old.revision === snapshot.revision ? { ...old } : next);
      if (snapshot.incarnation === null) return;
      try {
        const status = await call<GroupBudgetStatus>("totals", snapshot);
        if (!live()) return;
        if (status) setView({ ...next, status });
        else { setView(undefined); dismiss(); }
      } catch {
        // A totals failure only gets a Retry when presence and membership still hold.
        const confirmed = await call<Snapshot>("lookup");
        if (live()) setView(confirmed?.epoch === snapshot.epoch &&
          confirmed.revision === snapshot.revision ? { ...next, failed: true } : undefined);
      }
    } catch {
      if (live()) setView(undefined);
    }
  }, [scope, call, dismiss]);

  useEffect(() => {
    dismiss();
    if (!scope) { setView(undefined); return; }
    const hide = () => {
      ++generation.current;
      setView(undefined);
    };
    const app = AppState.addEventListener("change", state => {
      if (state === "active") void refresh();
      else hide();
    });
    const reconnect = () => void refresh();
    const unsubscribe = onlineManager.subscribe(online => online ? reconnect() : hide());
    const auth = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN" && session?.user.id === account) {
        // Same account may have a new session. A new server handle discards
        // the old editor and unresolved receipt even when the user ID matches.
        setError("");
        setNotice("");
        hide();
        queueMicrotask(reconnect);
      } else if (event === "SIGNED_OUT" || session?.user.id !== account) {
        unresolved.delete(scope);
        hide();
        dismiss();
      }
    });
    if (typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("online", reconnect);
      window.addEventListener("offline", hide);
    }
    return () => {
      ++generation.current;
      app.remove();
      unsubscribe();
      auth.data.subscription.unsubscribe();
      if (typeof window !== "undefined" && window.removeEventListener) {
        window.removeEventListener("online", reconnect);
        window.removeEventListener("offline", hide);
      }
    };
  }, [account, scope, refresh, dismiss]);

  useEffect(() => {
    void refresh();
  }, [refresh, transactions, groupData]);

  useEffect(() => {
    if (!current || busy) return;
    const now = new Date();
    const rollover = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    // Bound the lifetime of a stale permission even without a realtime signal.
    const timer = setTimeout(() => { if (!locked.current) void refresh(rollover > Date.now()); },
      Math.min(60000, rollover - now.getTime()));
    return () => clearTimeout(timer);
  }, [current, refresh, busy]);

  const submit = async (change?: GroupBudget | null) => {
    if (!current || locked.current) return;
    const prior = unresolved.get(scope);
    if ((change === undefined) !== !!prior) return;
    if (!prior && change && current.status && change.amount === current.status.amount &&
        change.currency === current.status.currency && change.period === current.status.period) {
      dismiss();
      return;
    }
    const { epoch, revision, incarnation } = current;
    const op = prior ?? { epoch, revision, incarnation, operation: randomUUID(), scope, remove: change === null };
    const id = ++generation.current;
    locked.current = true;
    const retry = !!error;
    setError("");
    setBusy(prior ? "Checking budget…" : op.remove ? "Removing…" : "Saving…");
    try {
      if (!prior) {
        const verified = await call<Snapshot>("prepare", { epoch, operation: op.operation });
        if (generation.current !== id) return;
        if (!verified || verified.epoch !== epoch || verified.incarnation !== incarnation ||
            ((retry || op.remove || !incarnation) && verified.revision !== revision)) {
          dismiss();
          void refresh();
          return;
        }
        unresolved.set(scope, op);
      }
      const input = { operation: op.operation, epoch: op.epoch, revision: op.revision,
        incarnation: op.incarnation, retry, ...change };
      const receipt = await call<Outcome>(prior ? "check" : op.remove ? "remove" : "save", input);
      if (generation.current !== id) return;
      if (!receipt) { dismiss(); void refresh(); return; }
      if (receipt.outcome === "pending") {
        setUncertain(true);
        setError("Couldn’t confirm the change. Check again.");
        return;
      }
      unresolved.delete(scope);
      setUncertain(false);
      if (receipt.outcome === "rejected") {
        setError(op.remove ? "Couldn’t remove budget. Choose Remove budget to try again." :
          "Couldn’t save budget. Try again.");
        return;
      }
      dismiss();
      if (receipt.outcome === "applied") setNotice(op.remove ? "Budget removed" : "Budget saved");
      void refresh();
    } catch {
      if (generation.current !== id) return;
      const pending = unresolved.has(scope);
      setUncertain(pending);
      setError(pending ? "Couldn’t confirm the change. Check again." : connection);
      void refresh();
    } finally {
      if (generation.current === id) { locked.current = false; setBusy(""); }
    }
  };
  const ready = !!current && (!current.incarnation || !!current.status);
  const editing = !!editor && editor.scope === scope;
  return {
    editing, current, refresh, ready, notice, clearNotice: () => setNotice(""),
    open: () => { if (ready && current) {
      const {epoch,revision,incarnation} = current;
      setEditor({scope,epoch,revision,incarnation});
    } },
    sheet: {
      visible: ready && editing, budget: current?.status ?? null, busy, error, uncertain,
      onDismiss: () => { Keyboard.dismiss(); dismiss(); },
      onSave: (value: GroupBudget) => void submit(value),
      onRemove: () => void submit(null),
      onCheck: () => void submit(),
    },
  };
}
