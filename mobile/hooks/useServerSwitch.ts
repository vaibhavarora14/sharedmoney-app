import { useQuery } from "@tanstack/react-query";
import { supabase } from "../supabase";
import {
  readServerSwitch,
  serverSwitchOn,
  serverSwitchQueryKey,
  type ServerSwitchKey,
  type ServerSwitchRpc,
} from "../utils/serverSwitch";

/**
 * Whether a server switch (`app_feature_flags`) is on. Read once per session
 * and cached by React Query; off while loading or after an error.
 */
export function useServerSwitch(key: ServerSwitchKey): boolean {
  const query = useQuery({
    queryKey: serverSwitchQueryKey(key),
    queryFn: () => readServerSwitch(supabase.rpc.bind(supabase) as unknown as ServerSwitchRpc, key),
    staleTime: Infinity,
    gcTime: Infinity,
  });
  return serverSwitchOn(query);
}
