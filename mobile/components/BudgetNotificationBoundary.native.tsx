import React from "react";
import { View } from "react-native";
import { useBudgetNotificationEntry, type BudgetConnectivity } from "../hooks/useBudgetNotificationEntry.native";
import type { Access } from "../utils/budgetAlert";
import type { GroupWithMembers } from "../types";

// Wrap the preview subtree, including its portal host. Preserve ordinary
// mounted drafts on background/foreground. The owner of any separate native
// presentation must also suppress it while covered.
export function BudgetNotificationBoundary({ access, connectivity, afterNativeDispatch, replace, children }: {
  access: Access;
  connectivity: BudgetConnectivity;
  afterNativeDispatch: (signal: AbortSignal) => Promise<void>;
  replace: (group: GroupWithMembers | null) => void;
  children: (covered: boolean) => React.ReactNode;
}) {
  const covered = useBudgetNotificationEntry(access, connectivity, afterNativeDispatch, replace);
  return (
    <View
      style={{ flex: 1, opacity: covered ? 0 : 1 }}
      pointerEvents={covered ? "none" : "auto"}
      accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
    >
      {children(covered)}
    </View>
  );
}
