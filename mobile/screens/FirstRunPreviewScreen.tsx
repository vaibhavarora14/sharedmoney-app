import type { User } from "@supabase/supabase-js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { useState } from "react";
import { AuthContext, useAuth } from "../contexts/AuthContext";
import { queryKeys } from "../hooks/queryKeys";
import type { GroupWithMembers, Participant } from "../types";
import type { FirstRunStep } from "../utils/firstRunOnboarding";
import { CreateGroupScreen } from "./CreateGroupScreen";
import { TransactionFormScreen } from "./TransactionFormScreen";

const VIEWER_ID = "first-run-preview-viewer";
const GROUP_ID = "first-run-preview-group";
const CREATED_AT = "2026-01-01T00:00:00.000Z";

const DEFAULT_PREVIEW_GROUP_NAME = "Goa trip";

const GROUP: GroupWithMembers = {
  id: GROUP_ID,
  name: DEFAULT_PREVIEW_GROUP_NAME,
  created_by: VIEWER_ID,
  created_at: CREATED_AT,
  updated_at: CREATED_AT,
  user_status: "active",
  kind: "standard",
  default_split_mode: "equal",
};

const PEOPLE: Participant[] = [
  { id: "first-run-preview-you", group_id: GROUP_ID, user_id: VIEWER_ID, type: "member", full_name: "You" },
];

/** Serves the seeded rows only. Queries never fetch and mutations never send. */
function createOfflineQueryClient(): QueryClient {
  // The seeds have no observer while step 1 is open, so they must not expire.
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  client.setQueryData(queryKeys.groups, [GROUP]);
  client.setQueryData(queryKeys.group(GROUP_ID), GROUP);
  client.setQueryData(queryKeys.participants(GROUP_ID), PEOPLE);
  client.setQueryData(queryKeys.lastGroupExpenseSplitAmong(GROUP_ID), null);

  const queryDefaults = client.defaultQueryOptions.bind(client) as (options: object) => object;
  const mutationDefaults = client.defaultMutationOptions.bind(client) as (options: object) => object;
  Object.assign(client, {
    defaultQueryOptions: (options: object) => ({ ...queryDefaults(options), enabled: false }),
    defaultMutationOptions: (options: object) => ({
      ...mutationDefaults(options),
      mutationFn: async () => null,
    }),
  });
  return client;
}

/**
 * __DEV__ QA preview of first-run onboarding (SP-22). Renders the real screens
 * with no session and no network, in front of the auth gate.
 */
export function FirstRunPreviewScreen({ step: initialStep }: { step: FirstRunStep }) {
  const [step, setStep] = useState(initialStep);
  const [groupName, setGroupName] = useState(DEFAULT_PREVIEW_GROUP_NAME);
  const [client] = useState(createOfflineQueryClient);
  const auth = useAuth();

  if (step === "group") {
    return (
      <CreateGroupScreen
        visible
        firstRun
        onCreateGroup={async ({ name }) => {
          const nextName = name.trim() || DEFAULT_PREVIEW_GROUP_NAME;
          const nextGroup: GroupWithMembers = { ...GROUP, name: nextName };
          client.setQueryData(queryKeys.groups, [nextGroup]);
          client.setQueryData(queryKeys.group(GROUP_ID), nextGroup);
          setGroupName(nextName);
          setStep("expense");
        }}
        onDismiss={() => {}}
      />
    );
  }

  return (
    <AuthContext.Provider
      value={{ ...auth, session: null, user: { id: VIEWER_ID } as User, signOut: () => {} }}
    >
      <QueryClientProvider client={client}>
        <TransactionFormScreen
          groupId={GROUP_ID}
          groupName={groupName}
          onSave={async () => null}
          onDismiss={() => {}}
          onSkipFirstRun={() => setStep("group")}
        />
      </QueryClientProvider>
    </AuthContext.Provider>
  );
}
