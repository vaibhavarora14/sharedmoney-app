import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { verifyAuth } from '../_shared/auth.ts';
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from '../_shared/env.ts';
import { transactionNotificationsEnabled } from '../_shared/posthog-feature-flags.ts';
import { createNotificationsHandler } from './handler.ts';

function createAdmin(): SupabaseClient {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY');
  }
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

Deno.serve(createNotificationsHandler({
  verifyAuth,
  featureEnabled: transactionNotificationsEnabled,
  createAdmin,
}));
