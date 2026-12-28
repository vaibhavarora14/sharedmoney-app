import type { useSettlements } from "../hooks/useSettlements";
import type { useTransactions } from "../hooks/useTransactions";

type Entry = { kind: "expense"; id: number } | { kind: "payment"; id: string };

interface EntryQueries {
  refetchTx: ReturnType<typeof useTransactions>["refetch"];
  fetchNextTransactionsPage: ReturnType<typeof useTransactions>["fetchNextPage"];
  refetchSettlements: ReturnType<typeof useSettlements>["refetch"];
  cancelled: () => boolean;
}

// History snapshots lack splits and payers and can outlive a deletion.
// Only open a row returned by a successful refresh of the group's ledger.
export async function resolveGroupEntry(entry: Entry, queries: EntryQueries) {
  try {
    if (entry.kind === "payment") {
      const result = await queries.refetchSettlements({ cancelRefetch: false });
      if (!result.isSuccess || result.isFetching || queries.cancelled()) return null;
      const settlement = result.data.settlements.find((row) => row.id === entry.id);
      return settlement ? { kind: "payment" as const, settlement } : null;
    }

    let result = await queries.refetchTx({ throwOnError: true });
    let checkedPages = 0;
    const seenCursors = new Set<string>();
    while (result.isSuccess && !result.isFetching && !queries.cancelled()) {
      const pages = result.data.pages;
      if (pages.length <= checkedPages) return null;
      for (; checkedPages < pages.length; checkedPages++) {
        const transaction = pages[checkedPages].items.find((row) => row.id === entry.id);
        if (transaction) return { kind: "expense" as const, transaction };
      }
      const { has_more, next_cursor: cursor } = pages[pages.length - 1];
      if (!has_more || !cursor) return null;
      const key = `${cursor.date}:${cursor.id}`;
      if (seenCursors.has(key)) return null;
      seenCursors.add(key);
      result = await queries.fetchNextTransactionsPage({ cancelRefetch: false });
    }
  } catch {
    // If the request failed, keep the group page and its retry controls.
  }
  return null;
}
