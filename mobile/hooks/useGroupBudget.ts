import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext";
import type { Group, GroupWithMembers } from "../types";
import { fetchWithAuth } from "../utils/api";
import type { GroupBudget, GroupBudgetStatus } from "../utils/groupBudget";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";
import { captureAnalyticsEvent } from "../utils/posthogAnalytics";
import { queryKeys } from "./queryKeys";

/**
 * Lives under the group's balances key, so every place that already refreshes
 * balances after an expense, settlement or realtime change refreshes the
 * budget too.
 */
export const groupBudgetQueryKey = (groupId: string) =>
  [...queryKeys.balances(groupId), "budget"] as const;

export function useGroupBudget(groupId: string, options?: { enabled?: boolean }) {
  const { user } = useAuth();
  return useQuery<GroupBudgetStatus | null, Error>({
    queryKey: groupBudgetQueryKey(groupId),
    queryFn: async () => {
      const response = await fetchWithAuth(`/groups/${groupId}/budget`);
      const body = (await response.json()) as { budget?: GroupBudgetStatus | null };
      return body.budget ?? null;
    },
    enabled: !!user?.id && !!groupId && options?.enabled !== false,
    staleTime: 30_000,
  });
}

/** Sets, changes (budget) or clears (null) the group's budget. */
export function useUpdateGroupBudget() {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: async (variables: { groupId: string; budget: GroupBudget | null }) => {
      const response = await fetchWithAuth(`/groups/${variables.groupId}`, {
        method: "PATCH",
        body: JSON.stringify({ budget: variables.budget }),
      });
      return response.json() as Promise<Group>;
    },
    onSuccess: (result, variables) => {
      const budgetFields = {
        budget_amount: result.budget_amount ?? null,
        budget_currency: result.budget_currency ?? null,
        budget_period: result.budget_period ?? null,
      };
      queryClient.setQueryData<GroupWithMembers | null>(
        queryKeys.group(variables.groupId),
        (current) => (current ? { ...current, ...budgetFields } : current),
      );
      queryClient.invalidateQueries({ queryKey: groupBudgetQueryKey(variables.groupId) });
      captureAnalyticsEvent(ANALYTICS_EVENTS.GROUP_UPDATED, {
        updated_budget: variables.budget ? variables.budget.period : "cleared",
      });
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
  };
}
