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
