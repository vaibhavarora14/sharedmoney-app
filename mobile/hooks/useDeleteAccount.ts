import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sessionCoordinator, supabase } from "../supabase";
import { fetchWithAuth } from "../utils/api";
import { finishAccountDeletion } from "../utils/sessionCoordinator";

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
      queryClient.clear();
      // Capture the outgoing token, then record the signed-out choice before
      // the remote revoke so no tab or process can keep using the account.
      await finishAccountDeletion({
        coordinator: sessionCoordinator,
        revokeGlobal: (accessToken) => supabase.auth.admin.signOut(accessToken, "global"),
        signOut: (options) => supabase.auth.signOut(options),
      });
    },
  });
}
