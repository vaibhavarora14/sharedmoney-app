import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../supabase";
import { budgetAlertsWipeForSignOut } from "../services/budgetAlerts";
import { fetchWithAuth } from "../utils/api";
import { finishDeletedAccountSession } from "../utils/deleteAccountFlow";

export function useDeleteAccount() {
  const queryClient = useQueryClient();

  return useMutation<void, Error>({
    mutationFn: async () => {
      const response = await fetchWithAuth("/delete-account", {
        method: "DELETE",
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(
          (errorData as any).message ||
            (errorData as any).error ||
            `Failed to delete account: ${response.status}`
        );
      }
    },
    onSuccess: async () => {
      await finishDeletedAccountSession({
        wipeLocalAlerts: budgetAlertsWipeForSignOut,
        clearQueries: () => queryClient.clear(),
        signOut: () => supabase.auth.signOut(),
      });
    },
  });
}
