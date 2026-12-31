import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorStatus } from "../types/api";
import { useAuth } from "../contexts/AuthContext";
import { fetchWithAuth } from "../utils/api";
import {
  budgetHasCurrencyConversion,
  type GroupBudget,
  type GroupBudgetStatus,
} from "../utils/groupBudget";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";
import { captureAnalyticsEvent } from "../utils/posthogAnalytics";
import { queryKeys } from "./queryKeys";

/**
 * GET /groups/:id/budget. `feature_enabled` is false when the `group-budgets`
 * flag is off for this user; the answer then carries no budget.
 */
export interface GroupBudgetResponse {
  feature_enabled: boolean;
  budget: GroupBudgetStatus | null;
}

/**
 * Lives under the group's balances key, so every place that already refreshes
 * balances after an expense, settlement or realtime change refreshes the
 * budget too.
 */
export const groupBudgetQueryKey = (groupId: string, userId?: string) =>
  [...queryKeys.balances(groupId), "budget", userId] as const;

export async function fetchGroupBudget(groupId: string): Promise<GroupBudgetResponse> {
  try {
    const response = await fetchWithAuth(`/groups/${groupId}/budget`);
    const body = (await response.json()) as Partial<GroupBudgetResponse> | null;
    const featureEnabled = body?.feature_enabled === true;
    return {
      feature_enabled: featureEnabled,
      budget: featureEnabled ? body?.budget ?? null : null,
    };
  } catch (error) {
    // Access loss clears the previous answer. A transient failure keeps Retry.
    if ([401, 403, 404].includes(errorStatus(error) ?? 0)) {
      return { feature_enabled: false, budget: null };
    }
    throw error;
  }
}

export function useGroupBudget(groupId: string, options?: { enabled?: boolean }) {
  const { user } = useAuth();
  return useQuery<GroupBudgetResponse, Error>({
    queryKey: groupBudgetQueryKey(groupId, user?.id),
    queryFn: () => fetchGroupBudget(groupId),
    enabled: !!user?.id && !!groupId && options?.enabled !== false,
    staleTime: 30_000,
  });
}

/** Sets, changes (budget) or clears (null) the group's budget. */
export function useUpdateGroupBudget() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: async (variables: {
      groupId: string;
      budget: GroupBudget | null;
      /** True when the sheet opened on a saved budget. */
      hadBudget: boolean;
    }) => {
      const response = await fetchWithAuth(`/groups/${variables.groupId}`, {
        method: "PATCH",
        body: JSON.stringify({ budget: variables.budget }),
      });
      return response.json() as Promise<{ budget_status?: GroupBudgetStatus | null }>;
    },
    onError: (error, variables) => {
      if (errorStatus(error) === 403) {
        queryClient.setQueryData<GroupBudgetResponse>(
          groupBudgetQueryKey(variables.groupId, user?.id),
          { feature_enabled: false, budget: null },
        );
      }
    },
    onSuccess: (result, variables) => {
      const status = variables.budget ? result?.budget_status ?? null : null;
      queryClient.setQueryData<GroupBudgetResponse>(
        groupBudgetQueryKey(variables.groupId, user?.id),
        { feature_enabled: true, budget: status },
      );
      // Refetch so the card matches the server even if the PATCH answer had no status.
      queryClient.invalidateQueries({ queryKey: groupBudgetQueryKey(variables.groupId, user?.id) });

      if (variables.budget) {
        captureAnalyticsEvent(ANALYTICS_EVENTS.GROUP_BUDGET_SET, {
          period: variables.budget.period,
          has_currency_conversion: budgetHasCurrencyConversion(status),
        });
      } else if (variables.hadBudget) {
        captureAnalyticsEvent(ANALYTICS_EVENTS.GROUP_BUDGET_REMOVED);
      }
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
  };
}
