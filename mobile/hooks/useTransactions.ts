import { useMemo } from "react";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext";
import { GroupWithMembers, Participant, Transaction } from "../types";
import { fetchWithAuth } from "../utils/api";
import { getDefaultCurrency } from "../utils/currency";
import {
  createTransactionResponseError,
  readTransactionResponseJson,
  runMutationFailureEffects,
} from "../utils/expenseFailureAnalytics";
import { buildExpenseCreatedDetails } from "../utils/expenseCreatedAnalytics";
import { readExpenseRuntime, reportExpenseSaveFailure } from "../utils/expenseSaveFailedEvent";
import {
  loadGroupLastTransactionCurrency,
  normalizeGroupCurrency,
  readGroupFormDefaultCurrency,
} from "../utils/groupCurrency";
import {
  extractSplitAmongParticipantIds,
  resolveGroupDefaultSplitAmong,
} from "../utils/groupSplit";
import { countActiveGroupMembers } from "../utils/inAppReviewEligibility";
import { maybeRequestInAppReviewAfterExpense } from "../utils/inAppReviewPrompt";
import { maybePromptAppUpdateAfterExpense } from "../utils/inAppUpdatePrompt";
import { maybeShowInvitePromptAfterExpense } from "../utils/invitePrompt";
import {
  isFirstExpenseInFeed,
  resolveInvitePromptGroupContext,
} from "../utils/invitePromptEligibility";
import { guestEventProps } from "../utils/guestMode";
import { captureIdentifiedAnalyticsEvent } from "../utils/posthogAnalytics";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";
import {
  mapInfiniteTransactions,
  replaceOptimisticTransactionInFeed,
  resolveCreatedTransaction,
} from "../utils/transactionOptimisticCache";
import { queryKeys } from "./queryKeys";

export interface TransactionsCursor {
  date: string;
  id: number;
}

export interface TransactionsPageResponse {
  items: Transaction[];
  has_more: boolean;
  next_cursor: TransactionsCursor | null;
}

export type TransactionListSort = "date" | "created_at";

interface FetchTransactionsPageArgs {
  groupId?: string | null;
  cursor?: TransactionsCursor | null;
  limit?: number;
  sort?: TransactionListSort;
}

const TRANSACTIONS_PAGE_SIZE = 30;

export async function fetchTransactionsPage({
  groupId,
  cursor,
  limit = TRANSACTIONS_PAGE_SIZE,
  sort = "date",
}: FetchTransactionsPageArgs): Promise<TransactionsPageResponse> {
  const params = new URLSearchParams();
  if (groupId) {
    params.set("group_id", groupId);
  }
  params.set("limit", String(limit));
  if (sort !== "date") {
    params.set("sort", sort);
  }
  if (cursor) {
    params.set("cursor_date", cursor.date);
    params.set("cursor_id", String(cursor.id));
  }

  const endpoint = `/transactions?${params.toString()}`;
  const response = await fetchWithAuth(endpoint);
  if (!response.ok) {
    throw new Error(`Failed to fetch transactions: ${response.status}`);
  }
  const payload = await response.json();
  return {
    items: Array.isArray(payload?.items) ? payload.items : [],
    has_more: payload?.has_more === true,
    next_cursor:
      payload?.next_cursor &&
      typeof payload.next_cursor.date === "string" &&
      typeof payload.next_cursor.id === "number"
        ? payload.next_cursor
        : null,
  };
}

export async function fetchTransactions(groupId?: string | null): Promise<Transaction[]> {
  const firstPage = await fetchTransactionsPage({ groupId });
  return firstPage.items;
}

export async function fetchLatestGroupTransaction(
  groupId: string
): Promise<Transaction | null> {
  const page = await fetchTransactionsPage({
    groupId,
    limit: 1,
    sort: "created_at",
  });
  return page.items[0] ?? null;
}

export async function fetchLatestGroupTransactionCurrency(
  groupId: string
): Promise<string | null> {
  const transaction = await fetchLatestGroupTransaction(groupId);
  return normalizeGroupCurrency(transaction?.currency) ?? null;
}

export async function fetchLatestGroupExpenseSplitAmong(
  groupId: string
): Promise<string[] | null> {
  const page = await fetchTransactionsPage({
    groupId,
    limit: TRANSACTIONS_PAGE_SIZE,
    sort: "created_at",
  });
  return resolveGroupDefaultSplitAmong({
    groupId,
    latestSplitAmong: null,
    feedTransactions: page.items,
  }) ?? null;
}

function getCachedGroupFeedTransactions(
  queryClient: QueryClient,
  groupId: string
): Transaction[] {
  const feed = queryClient.getQueryData<InfiniteData<TransactionsPageResponse>>(
    queryKeys.transactionsFeed(groupId)
  );
  return feed?.pages?.flatMap((page) =>
    Array.isArray(page?.items) ? page.items : []
  ) ?? [];
}

export function getGroupFormDefaultCurrency(
  queryClient: QueryClient,
  groupId: string
): string {
  return readGroupFormDefaultCurrency(queryClient, groupId, getDefaultCurrency());
}

export function getGroupFormDefaultSplitAmong(
  queryClient: QueryClient,
  groupId: string
): string[] | undefined {
  return resolveGroupDefaultSplitAmong({
    groupId,
    latestSplitAmong: queryClient.getQueryData<string[] | null>(
      queryKeys.lastGroupExpenseSplitAmong(groupId)
    ),
    feedTransactions: getCachedGroupFeedTransactions(queryClient, groupId),
  });
}

function invalidateTransactionAdjacents(queryClient: QueryClient, groupId?: string | null) {
  if (!groupId) return;
  queryClient.invalidateQueries({ queryKey: queryKeys.transactionsFeed(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.transactions(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.lastGroupTransactionCurrency(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.lastGroupExpenseSplitAmong(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.groupStats(groupId) });
  queryClient.invalidateQueries({ queryKey: ["balances"] }); // Invalidate all balances (including global)
  queryClient.invalidateQueries({ queryKey: queryKeys.balances(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.activity(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.myActivityRoot });
}

function resolveActiveGroupMemberCount(
  queryClient: QueryClient,
  groupId: string | undefined,
): number {
  if (!groupId) return 0;
  const participants = queryClient.getQueryData<Participant[]>(
    queryKeys.participants(groupId),
  );
  return countActiveGroupMembers(participants);
}

function resolveInvitePromptContext(
  queryClient: QueryClient,
  groupId: string | undefined,
) {
  if (!groupId) {
    return resolveInvitePromptGroupContext(undefined);
  }
  const group = queryClient.getQueryData<GroupWithMembers>(
    queryKeys.group(groupId),
  );
  return resolveInvitePromptGroupContext(group);
}

export function useGroupLastTransactionCurrency(groupId?: string | null) {
  const { user } = useAuth();

  return useQuery({
    queryKey: groupId
      ? queryKeys.lastGroupTransactionCurrency(groupId)
      : queryKeys.lastGroupTransactionCurrency(""),
    queryFn: () => {
      if (groupId) {
        return loadGroupLastTransactionCurrency(
          groupId,
          fetchLatestGroupTransactionCurrency
        );
      }
      return null;
    },
    enabled: !!user?.id && !!groupId,
    staleTime: 30_000,
  });
}

export function useGroupLastExpenseSplitAmong(groupId?: string | null) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  return useQuery({
    queryKey: groupId
      ? queryKeys.lastGroupExpenseSplitAmong(groupId)
      : queryKeys.lastGroupExpenseSplitAmong(""),
    queryFn: () => {
      if (groupId) {
        const cachedSplit = getGroupFormDefaultSplitAmong(queryClient, groupId);
        if (cachedSplit && cachedSplit.length > 0) return cachedSplit;
        return fetchLatestGroupExpenseSplitAmong(groupId);
      }
      return null;
    },
    enabled: !!user?.id && !!groupId,
    staleTime: 30_000,
  });
}

export function useTransactions(
  groupId?: string | null,
  options?: { enabled?: boolean },
) {
  const { user } = useAuth();
  const enabledOption = options?.enabled;

  const query = useInfiniteQuery({
    queryKey: groupId ? queryKeys.transactionsFeed(groupId) : queryKeys.transactionsFeed(""),
    queryFn: ({ pageParam }: { pageParam: TransactionsCursor | null }) =>
      fetchTransactionsPage({ groupId, cursor: pageParam }),
    initialPageParam: null as TransactionsCursor | null,
    getNextPageParam: (lastPage) => (
      lastPage?.has_more && lastPage?.next_cursor ? lastPage.next_cursor : null
    ),
    enabled: !!user?.id
      && enabledOption !== false
      && (!!groupId || groupId === null || groupId === undefined),
    staleTime: 30_000,
  });

  const pages = query.data?.pages;
  const flattenedData = useMemo(() => {
    if (!Array.isArray(pages)) return [];
    return pages.flatMap((page) =>
      Array.isArray(page?.items) ? page.items : []
    );
  }, [pages]);

  return {
    data: flattenedData,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isFetched: query.isFetched,
    isFetchingNextPage: query.isFetchingNextPage,
    hasNextPage: query.hasNextPage,
    fetchNextPage: query.fetchNextPage,
    error: query.error ?? null,
    refetch: query.refetch,
  };
}

// Types for mutation inputs to improve type safety
interface BaseTransactionInput extends Omit<Transaction, "created_at" | "user_id"> {
  group_id: string;
}

type CreateTransactionInput = Omit<BaseTransactionInput, "id"> & {
  client_request_id?: string;
  recoveringDraft?: boolean;
  /** Stripped before the request. Debts from quick settle set source and group_kind. */
  analytics?: Record<string, string | number | boolean>;
};
type UpdateTransactionInput = BaseTransactionInput & {
  /** Stripped before the request. */
  analytics?: Record<string, string | number | boolean>;
};

// Mutation hooks
export function useCreateTransaction(onSuccess?: () => void, recoverDraft = false) {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const mutation = useMutation<
    Transaction | null,
    Error,
    CreateTransactionInput,
    {
      previous?: InfiniteData<TransactionsPageResponse>;
      previousLatestCurrency?: string | null;
      previousLatestSplitAmong?: string[] | null;
      groupId?: string;
      optimisticId?: number;
    }
  >({
    mutationFn: async (transactionData) => {
      const { analytics: _analytics, recoveringDraft: _retry, ...payload } = transactionData;
      const response = await fetchWithAuth("/transactions", {
        method: "POST",
        body: JSON.stringify(payload),
      }, recoverDraft && payload.client_request_id ? "throw" : "sign-out-local");

      if (!response.ok) {
        throw await createTransactionResponseError(
          response,
          "Failed to create transaction",
        );
      }

      return response.status === 204
        ? null
        : await readTransactionResponseJson<Transaction>(response);
    },
    onMutate: async (variables) => {
      const groupId = variables.group_id;
      if (!groupId || variables.recoveringDraft) return { groupId, previous: undefined };

      await queryClient.cancelQueries({ queryKey: queryKeys.transactionsFeed(groupId) });
      await queryClient.cancelQueries({
        queryKey: queryKeys.lastGroupTransactionCurrency(groupId),
      });
      await queryClient.cancelQueries({
        queryKey: queryKeys.lastGroupExpenseSplitAmong(groupId),
      });
      const previous = queryClient.getQueryData<InfiniteData<TransactionsPageResponse>>(
        queryKeys.transactionsFeed(groupId)
      );
      const previousLatestCurrency = queryClient.getQueryData<string | null>(
        queryKeys.lastGroupTransactionCurrency(groupId)
      );
      const previousLatestSplitAmong = queryClient.getQueryData<string[] | null>(
        queryKeys.lastGroupExpenseSplitAmong(groupId)
      );

      const optimisticId = Date.now();
      const { analytics: _ignoredAnalytics, ...optimisticSource } = variables;
      const optimisticEntry: Transaction = {
        ...(optimisticSource as Transaction),
        id: optimisticId,
        created_at: new Date().toISOString(),
      };

      queryClient.setQueryData<InfiniteData<TransactionsPageResponse>>(
        queryKeys.transactionsFeed(groupId),
        (old) => {
          if (!old || old.pages.length === 0) {
            return {
              pages: [{ items: [optimisticEntry], has_more: false, next_cursor: null }],
              pageParams: [null],
            };
          }

          return {
            ...old,
            pages: old.pages.map((page, index) => (
              index === 0
                ? { ...page, items: [optimisticEntry, ...page.items] }
                : page
            )),
          };
        }
      );

      const latestCurrency = normalizeGroupCurrency(variables.currency);
      if (latestCurrency) {
        queryClient.setQueryData(
          queryKeys.lastGroupTransactionCurrency(groupId),
          latestCurrency
        );
      }

      const latestSplitAmong = extractSplitAmongParticipantIds(variables);
      if (latestSplitAmong.length > 0) {
        queryClient.setQueryData(
          queryKeys.lastGroupExpenseSplitAmong(groupId),
          latestSplitAmong
        );
      }

      return {
        previous,
        previousLatestCurrency,
        previousLatestSplitAmong,
        groupId,
        optimisticId,
      };
    },
    onError: (error, _variables, context) => {
      if (context?.groupId && !_variables.recoveringDraft) {
        if (context.previous) {
          queryClient.setQueryData(
            queryKeys.transactionsFeed(context.groupId),
            context.previous
          );
        }
        queryClient.setQueryData(
          queryKeys.lastGroupTransactionCurrency(context.groupId),
          context.previousLatestCurrency
        );
        queryClient.setQueryData(
          queryKeys.lastGroupExpenseSplitAmong(context.groupId),
          context.previousLatestSplitAmong
        );
      }

      // React Query calls this once per failed mutation before mutateAsync
      // rejects to the expense form, quick-settle debt, or recurring add.
      reportExpenseSaveFailure({
        user,
        operation: "create",
        error,
      });
    },
    onSuccess: (data, variables, context) => {
      const groupId = variables.group_id || context?.groupId;
      if (variables.recoveringDraft || (data?.group_id && data.group_id!==groupId)) {
        // A replay returns the original row. Never merge the submitted values
        // or group into that row, or count the same expense twice.
        for (const id of new Set([groupId,data?.group_id])) {
          if (!id) continue;
          if (context?.optimisticId && id===groupId) {
            queryClient.setQueryData<InfiniteData<TransactionsPageResponse>>(
              queryKeys.transactionsFeed(id), old=>replaceOptimisticTransactionInFeed(old,context.optimisticId!,null)
            );
          }
          invalidateTransactionAdjacents(queryClient,id);
          void queryClient.invalidateQueries({queryKey:queryKeys.transactionsFeed(id)});
          void queryClient.invalidateQueries({queryKey:queryKeys.lastGroupTransactionCurrency(id)});
          void queryClient.invalidateQueries({queryKey:queryKeys.lastGroupExpenseSplitAmong(id)});
        }
        return;
      }
      const created = resolveCreatedTransaction(data, variables as Partial<Transaction>);

      // Replace temp optimistic id immediately so create → edit/delete
      // before refetch cannot 404 with Date.now() ids.
      if (groupId && context?.optimisticId != null) {
        queryClient.setQueryData<InfiniteData<TransactionsPageResponse>>(
          queryKeys.transactionsFeed(groupId),
          (old) =>
            replaceOptimisticTransactionInFeed(old, context.optimisticId!, created)
        );
      }

      invalidateTransactionAdjacents(queryClient, groupId);
      if (groupId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.transactionsFeed(groupId),
        });
      }
      const details = variables.type === "expense"
        ? buildExpenseCreatedDetails(
            created ?? variables,
            variables.analytics?.split_type,
            readExpenseRuntime(),
            variables.analytics?.intentional_solo,
          )
        : {};
      captureIdentifiedAnalyticsEvent(user?.id, ANALYTICS_EVENTS.EXPENSE_CREATED, {
        currency: variables.currency,
        split_count: extractSplitAmongParticipantIds(variables).length,
        ...(groupId ? { group_id: groupId } : {}),
        ...variables.analytics,
        ...details,
        ...guestEventProps(user),
      });
      onSuccess?.();
      // After save UI settles: solo first-expense invite, then maybe an
      // update, then maybe a review. Never blocks the mutation; never throws.
      // Skip later prompts when an earlier one was scheduled so sheets do
      // not stack.
      void (async () => {
        const inviteContext = resolveInvitePromptContext(queryClient, groupId);
        const invitePromptScheduled = await maybeShowInvitePromptAfterExpense({
          userId: user?.id,
          groupId,
          groupName: inviteContext.groupName,
          amount: variables.amount,
          currency: variables.currency,
          transactionType: variables.type,
          isFirstExpense: isFirstExpenseInFeed(context?.previous),
          activeMemberCount: inviteContext.activeMemberCount,
          groupKind: inviteContext.groupKind,
        });
        if (invitePromptScheduled) return;
        const updatePromptScheduled = await maybePromptAppUpdateAfterExpense({
          userId: user?.id,
          transactionType: variables.type,
        });
        if (updatePromptScheduled) return;
        await maybeRequestInAppReviewAfterExpense({
          userId: user?.id,
          transactionType: variables.type,
          groupMemberCount: resolveActiveGroupMemberCount(queryClient, groupId),
        });
      })();
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: (mutation.error as Error | null) ?? null,
  };
}

export function useUpdateTransaction(onSuccess?: () => void, preserveEditor=false) {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const mutation = useMutation<
    Transaction | null,
    Error,
    UpdateTransactionInput,
    { previous?: InfiniteData<TransactionsPageResponse>; groupId: string }
  >({
    mutationFn: async (transactionData) => {
      const { analytics: _analytics, ...payload } = transactionData;
      const response = await fetchWithAuth("/transactions", {
        method: "PUT",
        body: JSON.stringify(payload),
      },preserveEditor?"throw":"sign-out-local");

      if (!response.ok) {
        throw await createTransactionResponseError(
          response,
          "Failed to update transaction",
        );
      }

      return response.status === 204
        ? null
        : await readTransactionResponseJson<Transaction>(response);
    },
    onMutate: async (variables) => {
      const groupId = variables.group_id;
      if (!groupId) return { groupId, previous: undefined };

      await queryClient.cancelQueries({ queryKey: queryKeys.transactionsFeed(groupId) });
      const previous = queryClient.getQueryData<InfiniteData<TransactionsPageResponse>>(
        queryKeys.transactionsFeed(groupId)
      );

      const { analytics: _ignoredAnalytics, ...optimisticPatch } = variables;
      queryClient.setQueryData<InfiniteData<TransactionsPageResponse>>(
        queryKeys.transactionsFeed(groupId),
        (old) => mapInfiniteTransactions(
          old,
          (tx) => tx.id === variables.id ? { ...tx, ...optimisticPatch } : tx
        )
      );

      return { previous, groupId };
    },
    onError: (error, _variables, context) => {
      if (context?.groupId && context.previous) {
        queryClient.setQueryData(
          queryKeys.transactionsFeed(context.groupId),
          context.previous
        );
      }

      reportExpenseSaveFailure({
        user,
        operation: "edit",
        error,
      });
    },
    onSuccess: (_data, variables, context) => {
      const groupId = variables.group_id;
      invalidateTransactionAdjacents(queryClient, groupId);
      if (context?.groupId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.transactionsFeed(context.groupId),
        });
      }
      onSuccess?.();
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: (mutation.error as Error | null) ?? null,
  };
}

export function useDeleteTransaction(onSuccess?: () => void, preserveEditor=false) {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const mutation = useMutation<
    { id: number; group_id?: string },
    Error,
    { id: number; group_id?: string },
    { previous?: InfiniteData<TransactionsPageResponse>; groupId?: string }
  >({
    mutationFn: async (variables) => {
      const response = await fetchWithAuth(`/transactions?id=${variables.id}`, {
        method: "DELETE",
      },preserveEditor?"throw":"sign-out-local");

      if (!response.ok) {
        throw new Error("Failed to delete transaction");
      }

      return variables;
    },
    onMutate: async (variables) => {
      const groupId = variables.group_id;
      if (!groupId) return { groupId, previous: undefined };

      await queryClient.cancelQueries({ queryKey: queryKeys.transactionsFeed(groupId) });
      const previous = queryClient.getQueryData<InfiniteData<TransactionsPageResponse>>(
        queryKeys.transactionsFeed(groupId)
      );

      queryClient.setQueryData<InfiniteData<TransactionsPageResponse>>(
        queryKeys.transactionsFeed(groupId),
        (old) => mapInfiniteTransactions(old, (tx) => (
          tx.id === variables.id ? null : tx
        ))
      );

      return { previous, groupId };
    },
    onError: (error, _variables, context) => {
      runMutationFailureEffects({
        operation: "delete",
        error,
        rollback: () => {
          if (context?.groupId && context.previous) {
            queryClient.setQueryData(
              queryKeys.transactionsFeed(context.groupId),
              context.previous
            );
          }
        },
        report: (operation, failure) => reportExpenseSaveFailure({
          user,
          operation,
          error: failure,
        }),
      });
    },
    onSuccess: (_data, variables, context) => {
      const groupId = variables.group_id;
      invalidateTransactionAdjacents(queryClient, groupId);
      if (context?.groupId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.transactionsFeed(context.groupId),
        });
      }
      onSuccess?.();
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: (mutation.error as Error | null) ?? null,
  };
}
