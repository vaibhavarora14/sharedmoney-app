/**
 * Bridge from the invite handoff (App.tsx effect, non-React) to the join-step
 * host mounted in the app shell, so the "Is that you?" step and the generic
 * link screen show over every route. Used only while `invite_claim` is on.
 */
import type { InviteClaimAnswer } from "./inviteHandoff";
import type { InviteClaimNotice, InviteClaimViewModel } from "./inviteClaim";

export type InviteClaimPromptState =
  | { kind: "ask"; model: InviteClaimViewModel; busy: boolean }
  | { kind: "notice"; notice: InviteClaimNotice }
  | null;

type Listener = (state: InviteClaimPromptState) => void;

export function createInviteClaimPrompt() {
  let state: InviteClaimPromptState = null;
  let pending: ((answer: InviteClaimAnswer) => void) | null = null;
  const listeners = new Set<Listener>();
  const set = (next: InviteClaimPromptState) => {
    state = next;
    for (const listener of listeners) listener(state);
  };

  return {
    get: () => state,
    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Shows the join step; resolves with the person's answer. */
    ask(model: InviteClaimViewModel): Promise<InviteClaimAnswer> {
      // A newer question replaces an unanswered one, which counts as "later".
      const previous = pending;
      pending = null;
      previous?.("later");
      return new Promise<InviteClaimAnswer>((resolve) => {
        pending = resolve;
        set({ kind: "ask", model, busy: false });
      });
    },
    /** Yes keeps the step up (busy) until the claim finishes; the others close it. */
    answer(answer: InviteClaimAnswer): boolean {
      const resolve = pending;
      if (!resolve) return false;
      pending = null;
      if (answer === "yes" && state?.kind === "ask") set({ ...state, busy: true });
      else set(null);
      resolve(answer);
      return true;
    },
    notice(notice: InviteClaimNotice): void {
      const previous = pending;
      pending = null;
      previous?.("later");
      set({ kind: "notice", notice });
    },
    /** Closes whatever is showing; an unanswered step counts as "later". */
    close(): void {
      const previous = pending;
      pending = null;
      previous?.("later");
      set(null);
    },
    /** Closes a finished (busy) step but never an unanswered one. */
    settle(): void {
      if (!pending && state?.kind === "ask") set(null);
    },
  };
}

export const inviteClaimPrompt = createInviteClaimPrompt();
