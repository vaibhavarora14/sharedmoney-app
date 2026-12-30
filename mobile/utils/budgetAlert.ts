/** Only a generic event with a server-generated opaque hint can enter this path. */
export function budgetHint(data: Record<string, unknown>): string | null {
  return data.event === "group_budget" && Object.keys(data).length === 2 &&
      typeof data.hint === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.hint)
    ? data.hint : null;
}

interface BudgetEntry<T> {
  cover(): void;
  stillCurrent(): boolean;
  verify(hint: string): Promise<string | null>;
  fetchFresh(id: string): Promise<T>;
  show(group: T): void;
  neutral(): void;
}

// Never pass the hint to ordinary deep-link navigation. Even on a warm tap,
// cover the previous group before resolving anything. A replaced request
// cannot dismiss a later cover or reveal a prior session's data.
export async function openBudgetAlert<T>(data: Record<string, unknown>, entry: BudgetEntry<T>) {
  entry.cover();
  try {
    const hint = budgetHint(data);
    if (hint && entry.stillCurrent()) {
      const id = await entry.verify(hint);
      if (id && entry.stillCurrent()) {
        const group = await entry.fetchFresh(id);
        if (entry.stillCurrent() && await entry.verify(hint) === id && entry.stillCurrent()) {
          entry.show(group);
          return;
        }
      }
    }
  } catch {
    // An alert never confers access, even if ordinary history is available.
  }
  if (entry.stillCurrent()) entry.neutral();
}

// undefined while restoring auth or terms, null when denied. Use an in-memory
// session object, never a user ID alone, to distinguish same-account re-entry.
export interface BudgetAccount { user: { id: string; is_anonymous?: boolean } }
export type Access = BudgetAccount | null | undefined;
type Detail = {
  id: string; kind?: string; user_status?: string;
  members?: { user_id: string; status?: string }[];
};

interface Boundary<T> {
  cover(hidden: boolean): void;
  replace(group: T | null): void;
  verify(hint: string, signal: AbortSignal): Promise<string | null>;
  fresh(id: string, signal: AbortSignal): Promise<T>;
}

// One boundary per native app root. Expose ordinary content only after
// inspecting the native response. No persistent queue or retry on reconnect.
export function budgetBoundary<T extends Detail>(host: Boundary<T>) {
  let access: Access;
  let active = false;
  let disposed = false;
  let pending: {
    hint: string | null;
    controller: AbortController;
    timer: ReturnType<typeof setTimeout>;
    started: boolean;
  } | undefined;

  function cancel() {
    const previous = pending;
    pending = undefined;
    if (previous) {
      clearTimeout(previous.timer);
      previous.controller.abort();
    }
  }

  function finish(group: T | null) {
    cancel();
    host.replace(group);
    if (active && !pending) host.cover(false);
  }

  function advance() {
    const request = pending;
    if (!active || !request || request.started || disposed) return;
    if (!request.hint) return finish(null);
    if (access === undefined) return;
    if (!access?.user.id || access.user.is_anonymous) return finish(null);
    const account = access;
    const signal = request.controller.signal;
    request.started = true;
    void openBudgetAlert<T>({ event: "group_budget", hint: request.hint }, {
      cover: () => host.cover(true),
      stillCurrent: () => active && pending === request && access === account && !disposed,
      verify: hint => host.verify(hint, signal),
      async fetchFresh(id) {
        const group = await host.fresh(id, signal);
        if (group.id !== id || group.kind !== "standard" || group.user_status !== "active" ||
            !group.members?.some(m => m.user_id === account.user.id && m.status === "active")) {
          throw new Error("Unavailable");
        }
        return group;
      },
      show: finish,
      neutral: () => finish(null),
    });
  }

  return {
    access(next: Access) {
      if (disposed || access === next) return;
      const changed = access !== undefined;
      access = next;
      if (pending && changed) return finish(null);
      advance();
    },
    offline() {
      if (pending && !disposed) finish(null);
    },
    pause() {
      if (disposed) return;
      active = false;
      host.cover(true);
      if (pending?.started) finish(null);
    },
    resume() {
      if (disposed) return;
      active = true;
      if (pending) advance();
      else host.cover(false);
    },
    tap(data: Record<string, unknown>) {
      if (disposed || data.event !== "group_budget") return;
      host.cover(true);
      cancel();
      const controller = new AbortController();
      pending = {
        controller, hint: budgetHint(data), started: false,
        timer: setTimeout(() => {
          if (pending?.controller === controller) finish(null);
        }, 12000),
      };
      advance();
    },
    dispose() {
      disposed = true;
      cancel();
    },
  };
}
