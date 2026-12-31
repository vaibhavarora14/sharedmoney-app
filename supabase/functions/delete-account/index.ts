import { createClient } from 'jsr:@supabase/supabase-js@2';
import { verifyAuth } from '../_shared/auth.ts';
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from '../_shared/env.ts';
import { createDeleteAccountHandler, type DeleteAccountServiceClient } from './handler.ts';

function createServiceClient(): DeleteAccountServiceClient {
  const client = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY!, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  // Explicit adapter: comparing the generic client type against the narrow
  // interface directly makes the type checker recurse too deeply.
  return {
    from: (table) => ({
      update: (values) => ({
        eq: (column, value) => client.from(table).update(values).eq(column, value),
      }),
    }),
    rpc: (fn, args) => client.rpc(fn, args),
    auth: {
      admin: {
        deleteUser: (id, shouldSoftDelete) => client.auth.admin.deleteUser(id, shouldSoftDelete),
      },
    },
  };
}

Deno.serve(createDeleteAccountHandler({
  serviceRoleConfigured: () => Boolean(SUPABASE_SERVICE_ROLE_KEY),
  verifyAuth,
  createServiceClient,
}));
