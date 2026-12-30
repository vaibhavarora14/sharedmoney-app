import type { QueryClient } from "@tanstack/react-query";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext";
import { Participant } from "../types";
import { fetchWithAuth } from "../utils/api";
import { ApiError } from "../types/api";
import { ExistingPerson } from "../utils/peoplePicker";
import { captureIdentifiedAnalyticsEvent } from "../utils/posthogAnalytics";
import { ANALYTICS_EVENTS } from "../utils/posthogEvents";
import { queryKeys } from "./queryKeys";

export async function fetchParticipants(
  groupId: string,
  recoverDraft = false,
): Promise<Participant[]> {
  const response = await fetchWithAuth(`/participants?group_id=${groupId}`, {}, recoverDraft ? "throw" : "sign-out-local");
  if (!response.ok) {
    throw new Error(`Failed to fetch participants: ${response.status}`);
  }
  return response.json();
}

export function useParticipants(
  groupId: string | null,
  options?: { enabled?: boolean; recoverDraft?: boolean },
) {
  const { user } = useAuth();
  const enabledOption = options?.enabled;

  const query = useQuery<Participant[], Error>({
    queryKey: groupId
      ? queryKeys.participants(groupId)
      : queryKeys.participants(""),
    queryFn: () => fetchParticipants(groupId as string, options?.recoverDraft),
    enabled: !!user?.id && !!groupId && enabledOption !== false,
    placeholderData: [],
    staleTime: 60_000,
  });

  return {
    data: query.data ?? [],
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error ?? null,
    refetch: query.refetch,
  };
}

export async function fetchExistingPeople(
  groupId: string, preserveEditor=false,
): Promise<ExistingPerson[]> {
  const response = await fetchWithAuth(
    `/participants?available_for_group_id=${encodeURIComponent(groupId)}`,{},preserveEditor?"throw":"sign-out-local",
  );
  if (!response.ok) {
    throw new Error(`Failed to fetch existing people: ${response.status}`);
  }
  return response.json();
}

export function useExistingPeople(groupId: string | null, enabled = true, preserveEditor=false) {
  const { user } = useAuth();
  const query = useQuery<ExistingPerson[], Error>({
    queryKey: ["existing-people", groupId],
    queryFn: () => fetchExistingPeople(groupId as string,preserveEditor),
    enabled: Boolean(user?.id && groupId && enabled),
    placeholderData: [],
    staleTime: 60_000,
  });

  return {
    data: query.data ?? [],
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error ?? null,
    refetch: query.refetch,
  };
}

function invalidateParticipantAdjacents(
  queryClient: QueryClient,
  groupId: string,
) {
  queryClient.invalidateQueries({ queryKey: queryKeys.participants(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.group(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.invitations(groupId) });
  queryClient.invalidateQueries({
    queryKey: queryKeys.transactionsFeed(groupId),
  });
  queryClient.invalidateQueries({ queryKey: queryKeys.balances(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.groupStats(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.activity(groupId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.myActivityRoot });
  queryClient.invalidateQueries({ queryKey: queryKeys.settlements(groupId) });
}

export function useInviteParticipant(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const mutation = useMutation({
    mutationFn: async (
      variables: {
        groupId: string;
        participantId: string;
        email?: string | null;
      },
    ) => {
      const response = await fetchWithAuth(
        `/participants/${variables.participantId}/invite`,
        {
          method: "POST",
          body: JSON.stringify({
            email: variables.email || null,
          }),
        },
      );

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to invite person");
      }

      return response.json() as Promise<{
        invitation?: boolean;
        invitation_id?: string | null;
        message?: string;
      }>;
    },
    onSuccess: (data, variables) => {
      invalidateParticipantAdjacents(queryClient, variables.groupId);
      // Inviter-side growth event; never attach raw invitee email (person identify has it).
      if (data?.invitation_id) {
        captureIdentifiedAnalyticsEvent(
          user?.id,
          ANALYTICS_EVENTS.MEMBER_INVITED,
          {
            group_id: variables.groupId,
            invite_type: "email_invite",
          },
        );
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

export interface ConnectParticipantResult {
  participant?: Participant | null;
  connected?: boolean;
  merged?: boolean;
  already_connected?: boolean;
  code?: string;
  message?: string;
}

export function useConnectParticipant(onSuccess?: () => void) {
  const queryClient = useQueryClient();

  const mutation = useMutation<ConnectParticipantResult, Error, {
    groupId: string;
    participantId: string;
    email?: string | null;
    phone?: string | null;
    countryCode?: string | null;
  }>({
    mutationFn: async (variables) => {
      const response = await fetchWithAuth(
        `/participants/${variables.participantId}/connect`,
        {
          method: "POST",
          body: JSON.stringify({
            email: variables.email || null,
            phone: variables.phone || null,
            country_code: variables.countryCode || null,
          }),
        },
      );

      // fetchWithAuth throws an ApiError for non-2xx now; if we reach here the
      // response is OK. Still keep a defensive guard for older callers.
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new ApiError(errorData.error || "Failed to connect account", {
          code: errorData.code,
          status: response.status,
        });
      }

      return response.json() as Promise<ConnectParticipantResult>;
    },
    onSuccess: (_data, variables) => {
      invalidateParticipantAdjacents(queryClient, variables.groupId);
      onSuccess?.();
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: (mutation.error as Error | null) ?? null,
  };
}

export interface UpdateParticipantContactInput {
  groupId: string;
  participantId: string;
  fullName?: string;
  email?: string | null;
  phone?: string | null;
  countryCode?: string | null;
}

export function useUpdateParticipantContact(onSuccess?: () => void, preserveEditor=false, deferRefresh?:(id:string)=>void) {
  const queryClient = useQueryClient();

  const mutation = useMutation<Participant, Error, UpdateParticipantContactInput>({
    mutationFn: async (variables) => {
      const body: Record<string, unknown> = {};
      if (variables.fullName !== undefined) body.full_name = variables.fullName;
      if (variables.email !== undefined) body.email = variables.email;
      if (variables.phone !== undefined) body.phone = variables.phone;
      if (variables.countryCode !== undefined) {
        body.country_code = variables.countryCode;
      }

      const response = await fetchWithAuth(
        `/participants/${variables.participantId}`,
        { method: "PATCH", body: JSON.stringify(body) },
        preserveEditor?"throw":"sign-out-local",
      );

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new ApiError(errorData.error || "Failed to update contact", {
          code: errorData.code,
          status: response.status,
        });
      }

      return response.json() as Promise<Participant>;
    },
    onSuccess: (updatedParticipant, variables) => {
      queryClient.setQueryData<Participant[]>(
        queryKeys.participants(variables.groupId),
        (existing) =>
          existing?.map((person) =>
            person.id === updatedParticipant.id ? updatedParticipant : person
          ),
      );
      if (deferRefresh) deferRefresh(variables.groupId);
      else invalidateParticipantAdjacents(queryClient, variables.groupId);
      onSuccess?.();
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: (mutation.error as Error | null) ?? null,
  };
}

export function useRemoveParticipant(onSuccess?: () => void) {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: async (variables: { groupId: string; participantId: string }) => {
      const response = await fetchWithAuth(`/participants/${variables.participantId}`, {
        method: "DELETE",
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to remove person");
      }

      return response.status === 204 ? null : response.json();
    },
    onSuccess: (_data, variables) => {
      invalidateParticipantAdjacents(queryClient, variables.groupId);
      queryClient.invalidateQueries({ queryKey: ["existing-people"] });
      onSuccess?.();
    },
  });

  return {
    mutate: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: (mutation.error as Error | null) ?? null,
  };
}
