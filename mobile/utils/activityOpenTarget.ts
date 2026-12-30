import type { ActivityItem, Settlement, Transaction } from "../types";

/**
 * What an Activity row opens: the bill or the payment it is about, or the
 * group page when there is nothing left to open (deleted bills and payments,
 * rows without an id).
 */
export type ActivityOpenTarget =
  | { kind: "expense"; groupId: string; id: number; snapshot: Transaction | null }
  | { kind: "payment"; groupId: string; id: string; snapshot: Settlement | null }
  | { kind: "group"; groupId: string };

type ActivityLike = Pick<ActivityItem, "type" | "group_id" | "transaction_id" | "settlement_id"> & {
  details?: Partial<Pick<ActivityItem["details"], "transaction" | "settlement">> | null;
};

export function activityOpenTarget(activity: ActivityLike): ActivityOpenTarget {
  const groupId = activity.group_id;
  const type = String(activity.type ?? "");
  if (type.endsWith("_deleted")) return { kind: "group", groupId };
  // Deletion clears the live link, but the history snapshot still has its old id.
  if (type.startsWith("transaction")) {
    const id = activity.transaction_id;
    if (typeof id === "number" && Number.isFinite(id)) {
      return { kind: "expense", groupId, id, snapshot: activity.details?.transaction ?? null };
    }
    return { kind: "group", groupId };
  }
  if (type.startsWith("settlement")) {
    const id = activity.settlement_id;
    if (typeof id === "string" && id.length > 0) {
      return { kind: "payment", groupId, id, snapshot: activity.details?.settlement ?? null };
    }
  }
  return { kind: "group", groupId };
}
