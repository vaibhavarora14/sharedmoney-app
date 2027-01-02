import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext";
import { supabase } from "../supabase";
import { fetchWithAuth } from "../utils/api";
import type { BillSplitSession } from "../utils/billSplit";
import { isBenignConnectivityError } from "../utils/networkErrors";
import type { ExistingPerson } from "../utils/peoplePicker";

/** Thrown when a bill-link fetch failed for connectivity reasons (Retry UI). */
export class BillSplitNetworkError extends Error {
  constructor(message = "You're offline") {
    super(message);
    this.name = "BillSplitNetworkError";
  }
}

/**
 * People you already share a group with. `withAccounts` (expense picker)
 * also returns each person's account id, so a known person who has the app is
 * added as themselves rather than as a new name.
 */
export function useBillSplitPeople(options: { withAccounts?: boolean;preserveEditor?:boolean } = {}) {
  const { user } = useAuth();
  const withAccounts = options.withAccounts === true;
  return useQuery<ExistingPerson[]>({
    queryKey: withAccounts
      ? ["bill-split-known-people", user?.id, "with-accounts"]
      : ["bill-split-known-people", user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const response = await fetchWithAuth(billSplitPeoplePath(withAccounts),{},options.preserveEditor?"throw":"sign-out-local");
      if (!response.ok) throw new Error("Could not load known people.");
      return response.json();
    },
    staleTime: 60_000,
  });
}

export function billSplitPeoplePath(withAccounts: boolean): string {
  return withAccounts
    ? "/participants?directory=true&with_accounts=1"
    : "/participants?directory=true";
}

function isOfflineBillRead(status: number, error: { message: string }) {
  if (Platform.OS !== "android") return isBenignConnectivityError(error);

  // Only transport failures without an HTTP response qualify. A refused
  // connection can look identical to a disconnected device in Expo fetch.
  if (status !== 0 || /timeout|timed out|abort|cancel/i.test(error.message)) return false;
  if (!/fetch failed|network request failed|failed to fetch/i.test(error.message)) return false;
  try {
    const signal = requireOptionalNativeModule<{ isDisconnected(): boolean }>("BillConnectivity");
    return signal?.isDisconnected() === true;
  } catch {
    // No reliable snapshot (e.g. denied access). Keep the generic Retry UI.
    return false;
  }
}

export async function readBillSplit(token: string): Promise<BillSplitSession | null> {
  const { data, error, status } = await supabase.rpc("get_bill_split_session", { p_token: token });
  if (error) {
    // Dead/expired tokens return null data with no error from the RPC.
    // Preserve connectivity failures so the screen can show "You're offline" + Retry.
    if (isOfflineBillRead(status, error)) {
      throw new BillSplitNetworkError();
    }
    throw new Error("Could not load this bill. Please try again.");
  }
  return data as BillSplitSession | null;
}

export async function confirmBillSplit(token: string, participantId: string): Promise<BillSplitSession | null> {
  const { data, error } = await supabase.rpc("confirm_bill_split_share", {
    p_token: token, p_participant_id: participantId,
  });
  if (error) throw new Error("Could not confirm your share. Please try again.");
  return data as BillSplitSession | null;
}
