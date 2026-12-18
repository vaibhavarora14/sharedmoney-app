import { useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext";
import { Settlement, SettlementsResponse } from "../types";
import { fetchWithAuth } from "../utils/api";
import type { SettlementCreateInput } from "../utils/peopleSettlements";
import { recordSettlementBatch } from "../utils/settlementBatch";
import { guestEventProps, isGuestUser } from "../utils/guestMode";
import { maybeRequestInAppReviewAfterSettlement } from "../utils/inAppReviewPrompt";
import { captureIdentifiedAnalyticsEvent } from "../utils/posthogAnalytics";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";
import { blockedSettlementGroupsKey, recordWithMembershipRecovery } from "../utils/settlementMembership";
import { queryKeys } from "./queryKeys";
import { reportExpenseSaveFailure } from "../utils/expenseSaveFailedEvent";
import { runMutationFailureEffects } from "../utils/expenseFailureAnalytics";

export async function fetchSettlements(groupId: string): Promise<SettlementsResponse> {
  const response = await fetchWithAuth(`/settlements?group_id=${groupId}`);
  if (!response.ok) {
    throw new Error(`Failed to fetch settlements: ${response.status}`);
  }
  return response.json();
}

function invalidateSettlementAdjacents(queryClient: QueryClient, groupId?: string) {
  if (!groupId) return;
  queryClient.invalidateQueries({ queryKey: queryKeys.settlements(groupId) });
  queryClient.invalidateQueries({ queryKey: ["balances"] }); // Invalidate all balances (including global)
  queryClient.invalidateQueries({ queryKey: queryKeys.balances(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.groupStats(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.activity(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.myActivityRoot });
}

export function useSettlements(
  groupId?: string | null,
  options?: { enabled?: boolean },
) {
  const { user } = useAuth();
  const enabledOption = options?.enabled;

  const query = useQuery<SettlementsResponse, Error>({
    // Guarded by `enabled`, so groupId is always non-null inside queryFn
    queryKey: groupId ? queryKeys.settlements(groupId) : queryKeys.settlements(""),
    queryFn: () => fetchSettlements(groupId as string),
    enabled: !!user?.id && !!groupId && enabledOption !== false,
    staleTime: 30_000,
  });

  const settlements = useMemo(
    () => query.data?.settlements ?? [],
    [query.data?.settlements]
  );
  const data = useMemo(() => ({ settlements }), [settlements]);

  return {
    data,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error ?? null,
    refetch: query.refetch,
  };
}

export function useBlockedSettlementGroups() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const queryKey = blockedSettlementGroupsKey(user?.id);
  return useQuery<string[]>({
    queryKey,
    // Written only by setQueryData (recordWithMembershipRecovery). useQuery logs
    // "No queryFn was passed" on every dev render without one, so this keeps the
    // cached list: a refetch never changes it.
    queryFn: () => queryClient.getQueryData<string[]>(queryKey) ?? [],
    initialData: [],
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;
}

export function useCreateSettlements(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const mutation = useMutation<SettlementsResponse[], Error, SettlementCreateInput[]>({
    retry: false,
    mutationFn: (settlements) => recordSettlementBatch(settlements, (settlementData) =>
      recordWithMembershipRecovery(queryClient, user?.id, settlementData.group_id, async () => {
        const response = await fetchWithAuth("/settlements", {
          method: "POST",
          body: JSON.stringify({
            group_id: settlementData.group_id,
            from_participant_id: settlementData.from_participant_id,
            to_participant_id: settlementData.to_participant_id,
            amount: settlementData.amount,
            currency: settlementData.currency,
            notes: settlementData.notes,
          }),
        });
        if (!response.ok) {
          throw new Error("Failed to record settlements");
        }
        return response.json() as Promise<SettlementsResponse>;
      })),
    onSuccess: (_data, settlements) => {
      const groupIds = [...new Set(settlements.map((item) => item.group_id))];
      for (const groupId of groupIds) {
        invalidateSettlementAdjacents(queryClient, groupId);
      }
      // Seed caches from successful creates when response includes settlements
      for (const createdPayload of _data) {
        const created =
          createdPayload &&
          typeof createdPayload === "object" &&
          "settlement" in createdPayload
            ? (createdPayload as { settlement?: Settlement }).settlement
            : null;
        if (!created?.id || !created.group_id) continue;
        queryClient.setQueryData<SettlementsResponse>(
          queryKeys.settlements(created.group_id),
          (old) => {
            const current = old?.settlements ?? [];
            return {
              settlements: [
                created,
                ...current.filter((item) => item.id !== created.id),
              ],
            };
          }
        );
      }
      captureIdentifiedAnalyticsEvent(
        user?.id,
        ANALYTICS_EVENTS.SETTLEMENT_RECORDED,
        {
          settlement_count: settlements.length,
          currency: settlements[0]?.currency,
          multi_group: groupIds.length > 1,
          ...guestEventProps(user),
        },
      );
      onSuccess?.();
      if (_data.length > 0) {
        void maybeRequestInAppReviewAfterSettlement({
          userId: user?.id,
          isGuest: isGuestUser(user),
        });
      }
    },
    onError: (error) => {
      reportExpenseSaveFailure({
        user,
        operation: "settle_create",
        error,
      });
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: (mutation.error as Error | null) ?? null,
  };
}

export function useCreateSettlement(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  interface CreateSettlementInput {
    group_id: string;
    from_participant_id: string;
    to_participant_id: string;
    amount: number;
    currency: string;
    notes?: string;
    date?: string;
    client_request_id?: string;
    /** Stripped before the request. */
    analytics?: Record<string, string | number | boolean>;
  }

  const mutation = useMutation<SettlementsResponse, Error, CreateSettlementInput>({
    retry: false,
    mutationFn: (settlementData) => recordWithMembershipRecovery(
      queryClient, user?.id, settlementData.group_id, async () => {
        const { analytics: _analytics, ...payload } = settlementData;
        const response = await fetchWithAuth("/settlements", {
          method: "POST",
          body: JSON.stringify(payload),
        });

        if (!response.ok) {
          throw new Error("Failed to create settlement");
        }

        return response.json();
      }),
    onSuccess: (data, variables) => {
      const created =
        data && typeof data === "object" && "settlement" in data
          ? (data as { settlement?: Settlement }).settlement
          : null;

      if (created?.id && variables.group_id) {
        queryClient.setQueryData<SettlementsResponse>(
          queryKeys.settlements(variables.group_id),
          (old) => {
            const current = old?.settlements ?? [];
            return {
              settlements: [
                created,
                ...current.filter((item) => item.id !== created.id),
              ],
            };
          }
        );
      }

      invalidateSettlementAdjacents(queryClient, variables.group_id);
      captureIdentifiedAnalyticsEvent(
        user?.id,
        ANALYTICS_EVENTS.SETTLEMENT_RECORDED,
        {
          settlement_count: 1,
          currency: variables.currency,
          multi_group: false,
          group_id: variables.group_id,
          ...variables.analytics,
          ...guestEventProps(user),
        },
      );
      onSuccess?.();
      void maybeRequestInAppReviewAfterSettlement({
        userId: user?.id,
        isGuest: isGuestUser(user),
      });
    },
    onError: (error) => {
      reportExpenseSaveFailure({
        user,
        operation: "settle_create",
        error,
      });
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: (mutation.error as Error | null) ?? null,
  };
}

export function useUpdateSettlement(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  interface UpdateSettlementInput {
    id: string;
    amount?: number;
    currency?: string;
    notes?: string;
    group_id?: string;
    from_participant_id?: string;
    to_participant_id?: string;
    date?: string;
  }

  const mutation = useMutation<SettlementsResponse, Error, UpdateSettlementInput>({
    mutationFn: async (settlementData) => {
      const response = await fetchWithAuth("/settlements", {
        method: "PUT",
        body: JSON.stringify(settlementData),
      });

      if (!response.ok) {
        throw new Error("Failed to update settlement");
      }

      return response.json();
    },
    onSuccess: (data, variables) => {
      const updated =
        data && typeof data === "object" && "settlement" in data
          ? (data as { settlement?: Settlement }).settlement
          : null;
      const groupId =
        variables.group_id ||
        updated?.group_id;

      if (updated?.id && groupId) {
        queryClient.setQueryData<SettlementsResponse>(
          queryKeys.settlements(groupId),
          (old) => {
            const current = old?.settlements ?? [];
            const without = current.filter((item) => item.id !== updated.id);
            return { settlements: [updated, ...without] };
          }
        );
      }

      invalidateSettlementAdjacents(queryClient, groupId);
      onSuccess?.();
    },
    onError: (error) => {
      reportExpenseSaveFailure({
        user,
        operation: "settle_edit",
        error,
      });
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: (mutation.error as Error | null) ?? null,
  };
}

export function useDeleteSettlement(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  interface DeleteSettlementInput {
    id: string;
    groupId?: string;
  }

  const mutation = useMutation<DeleteSettlementInput, Error, DeleteSettlementInput, { groupId?: string, previous?: SettlementsResponse }>({
    mutationFn: async (variables) => {
      const response = await fetchWithAuth(`/settlements?id=${variables.id}`, {
        method: "DELETE",
      });

      if (!response.ok && response.status !== 204) {
        throw new Error("Failed to delete settlement");
      }

      return variables;
    },
    onMutate: async (variables: DeleteSettlementInput) => {
      const groupId = variables.groupId;
      if (!groupId) return { groupId, previous: undefined };

      await queryClient.cancelQueries({ queryKey: queryKeys.settlements(groupId) });
      const previous = queryClient.getQueryData<SettlementsResponse>(
        queryKeys.settlements(groupId)
      );

      queryClient.setQueryData<SettlementsResponse>(
        queryKeys.settlements(groupId),
        (old) => {
          const current = old?.settlements ?? [];
          return {
            settlements: current.filter((s) => s.id !== variables.id),
          };
        }
      );

      return { groupId, previous };
    },
    onError: (error, _variables, context: any) => {
      runMutationFailureEffects({
        operation: "settle_delete",
        error,
        rollback: () => {
          if (context?.groupId && context.previous) {
            queryClient.setQueryData(
              queryKeys.settlements(context.groupId),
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
    onSuccess: (_data, variables, context: any) => {
      invalidateSettlementAdjacents(queryClient, variables.groupId);
      if (context?.groupId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.settlements(context.groupId),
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
