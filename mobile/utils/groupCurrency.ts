import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../hooks/queryKeys";
import { Transaction } from "../types";

export type GroupCurrencyTransaction = Pick<
  Transaction,
  "id" | "group_id" | "currency" | "created_at"
>;

const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

export function normalizeGroupCurrency(
  currency?: string | null
): string | undefined {
  const normalized = currency?.trim().toUpperCase();
  return normalized && CURRENCY_CODE_PATTERN.test(normalized)
    ? normalized
    : undefined;
}

function belongsToGroup(
  transaction: GroupCurrencyTransaction,
  groupId: string
): boolean {
  // Group-scoped feeds may omit group_id; still accept those rows.
  if (!transaction.group_id) return true;
  return transaction.group_id === groupId;
}

function enteredAtMs(transaction: GroupCurrencyTransaction): number {
  if (!transaction.created_at) return 0;
  const parsed = Date.parse(transaction.created_at);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Returns the currency of the most recently entered transaction in a group.
 * "Entered" uses created_at, then id as a tiebreaker, so backdated expenses
 * still count as the latest if they were added last.
 */
export function getLastEnteredTransactionCurrency(
  transactions: GroupCurrencyTransaction[],
  groupId: string
): string | undefined {
  let latest: GroupCurrencyTransaction | undefined;

  for (const transaction of transactions) {
    if (!belongsToGroup(transaction, groupId)) continue;
    const currency = normalizeGroupCurrency(transaction.currency);
    if (!currency) continue;

    if (!latest) {
      latest = transaction;
      continue;
    }

    const timeDelta = enteredAtMs(transaction) - enteredAtMs(latest);
    if (timeDelta > 0 || (timeDelta === 0 && transaction.id > latest.id)) {
      latest = transaction;
    }
  }

  return normalizeGroupCurrency(latest?.currency);
}

export function resolveGroupDefaultCurrency({
  groupId,
  latestCurrency,
  feedTransactions,
  fallbackCurrency,
}: {
  groupId: string;
  latestCurrency?: string | null;
  feedTransactions: GroupCurrencyTransaction[];
  fallbackCurrency: string;
}): string {
  return (
    normalizeGroupCurrency(latestCurrency) ||
    getLastEnteredTransactionCurrency(feedTransactions, groupId) ||
    fallbackCurrency
  );
}

/**
 * Asks the server for the currency of the group's last-entered bill.
 * Returns null for a group with no bills. Never returns the app default and
 * never reads the loaded list, so the default is never remembered as the
 * group's currency. A failed request throws, so nothing new is stored.
 */
export async function loadGroupLastTransactionCurrency(
  groupId: string,
  fetchLatest: (groupId: string) => Promise<string | null | undefined>
): Promise<string | null> {
  const currency = await fetchLatest(groupId);
  return normalizeGroupCurrency(currency) ?? null;
}

type GroupFeedCache = InfiniteData<{ items?: GroupCurrencyTransaction[] }>;

/**
 * The currency a new bill in the group starts in: the remembered last
 * currency, then the last-entered bill in the loaded list, then the fallback.
 */
export function readGroupFormDefaultCurrency(
  queryClient: QueryClient,
  groupId: string,
  fallbackCurrency: string
): string {
  const feed = queryClient.getQueryData<GroupFeedCache>(
    queryKeys.transactionsFeed(groupId)
  );
  return resolveGroupDefaultCurrency({
    groupId,
    latestCurrency: queryClient.getQueryData<string | null>(
      queryKeys.lastGroupTransactionCurrency(groupId)
    ),
    feedTransactions: feed?.pages?.flatMap((page) =>
      Array.isArray(page?.items) ? page.items : []
    ) ?? [],
    fallbackCurrency,
  });
}
