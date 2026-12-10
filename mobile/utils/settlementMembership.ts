import type { QueryClient } from "@tanstack/react-query";
import type { Group } from "../types";
import { ApiError, errorStatus } from "../types/api";
import { queryKeys } from "../hooks/queryKeys";

export function hasActiveSettlementMembership(group?: Pick<Group, "user_status">): boolean {
  return group?.user_status === "active";
}

export function isSettlementMembershipError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.cause) return isSettlementMembershipError(error.cause);
  const status = errorStatus(error);
  return (status === undefined || status === 403)
    && /^not an active group member$/i.test(error.message.trim());
}

export function shouldReportSettlementError(error: unknown): boolean {
  return !isSettlementMembershipError(error);
}

// Keep a denied group blocked for this signed-in session, even if an older
// in-flight groups response arrives after the 403. Auth clears the query cache.
export const blockedSettlementGroupsKey = (userId?: string) =>
  ["blockedSettlementGroups", userId ?? ""] as const;

export async function recordWithMembershipRecovery<T>(
  queryClient: QueryClient,
  userId: string | undefined,
  groupId: string,
  post: () => Promise<T>,
): Promise<T> {
  const key = blockedSettlementGroupsKey(userId);
  const blocked = queryClient.getQueryData<string[]>(key) ?? [];
  const group = queryClient.getQueryData<Group[]>(queryKeys.groups)
    ?.find((item) => item.id === groupId);
  if (blocked.includes(groupId)) {
    throw new ApiError("Not an active group member", { status: 403 });
  }
  try {
    if (group && !hasActiveSettlementMembership(group)) {
      throw new ApiError("Not an active group member", { status: 403 });
    }
    return await post();
  } catch (error) {
    if (isSettlementMembershipError(error)) {
      queryClient.setQueryData<string[]>(key, (old = []) =>
        old.includes(groupId) ? old : [...old, groupId]);
      // Refresh membership and every balance view, including partial batch wins.
      void queryClient.invalidateQueries({ queryKey: queryKeys.groups });
      void queryClient.invalidateQueries({ queryKey: queryKeys.group(groupId) });
      void queryClient.invalidateQueries({ queryKey: ["balances"] });
    }
    throw error;
  }
}
