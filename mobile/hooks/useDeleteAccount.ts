import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sessionCoordinator, supabase } from "../supabase";
import { fetchWithAuth } from "../utils/api";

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
      const outgoing = await sessionCoordinator
        .readActiveSession()
        .catch(() => null);
      const tombstone = await sessionCoordinator
        .commitTombstone()
        .catch(() => null);
      if (outgoing?.access_token) {
        await supabase.auth.admin
          .signOut(outgoing.access_token, "global")
          .catch(() => undefined);
      }
      if (!tombstone) {
        await supabase.auth.signOut().catch(() => undefined);
        return;
      }
      const current = await sessionCoordinator
        .isTombstoneCurrent(tombstone.epoch)
        .catch(() => false);
      if (current) {
        await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
      }
    },
  });
}
