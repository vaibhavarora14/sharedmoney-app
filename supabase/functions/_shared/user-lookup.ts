import { createClient } from 'jsr:@supabase/supabase-js@2';
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from './env.ts';
import { log } from './logger.ts';
import { lookupUserIdByConfirmedPhone } from './confirmed-phone-lookup.ts';

/**
 * Looks up an existing auth user's id by email (exact, case-insensitive match).
 *
 * Uses the `get_user_id_by_email` SECURITY DEFINER Postgres function via the
 * service-role client. This replaces the previous (broken) approach of calling
 * `GET /auth/v1/admin/users?email=...` — GoTrue's admin list endpoint has no
 * `email` parameter, so it returned only the newest page of users and missed
 * older accounts, causing existing users to be "invited" instead of added.
 *
 * @returns the user id if a user with this email exists, otherwise null.
 * @throws if the service role key is missing or the lookup query fails.
 */
export async function findUserIdByEmail(email: string): Promise<string | null> {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  }

  const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data, error } = await adminClient.rpc('get_user_id_by_email', {
    p_email: email.toLowerCase().trim(),
  });

  if (error) {
    log.error('Failed to look up user by email', 'user-lookup', {
      error: error.message,
    });
    throw new Error(`Failed to look up user by email: ${error.message}`);
  }

  return (data as string | null) ?? null;
}

/**
 * Looks up an existing account by phone number, matching only its confirmed
 * sign-in number (auth.users.phone with phone_confirmed_at set). A number
 * saved only on the profile does not find the account. See
 * confirmed-phone-lookup.ts.
 *
 * @returns the user id if an account has this confirmed number, otherwise null.
 * @throws if the service role key is missing or the lookup fails.
 */
export async function findUserIdByPhone(phone: string): Promise<string | null> {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  }

  const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  try {
    return await lookupUserIdByConfirmedPhone({
      rpc: (fn, args) => adminClient.rpc(fn, args),
      profileIdsByPhone: async (value, limit) => {
        const { data, error } = await adminClient
          .from('profiles')
          .select('id')
          .eq('phone', value)
          .limit(limit);
        if (error) {
          throw new Error(`Failed to look up user by phone: ${error.message}`);
        }
        return ((data ?? []) as { id: string }[]).map((row) => row.id);
      },
      getSignInPhone: async (userId) => {
        const { data, error } = await adminClient.auth.admin.getUserById(userId);
        if (error) {
          throw new Error(`Failed to look up user by phone: ${error.message}`);
        }
        return data.user ?? null;
      },
      onCandidateError: (error) => {
        log.warn('Skipped a phone lookup candidate', 'user-lookup', {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    }, phone);
  } catch (error: unknown) {
    log.error('Failed to look up user by phone', 'user-lookup', {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Returns true if the account is a guest (auth.users.is_anonymous). Needs
 * service role to read another user's auth record.
 */
export async function isGuestAccount(userId: string): Promise<boolean> {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  }

  const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data, error } = await adminClient.auth.admin.getUserById(userId);
  if (error) {
    log.error('Failed to look up account', 'user-lookup', {
      error: error.message,
    });
    throw new Error(`Failed to look up account: ${error.message}`);
  }

  return data.user?.is_anonymous === true;
}

/**
 * Returns true if either user has blocked the other. Needs service role
 * because user_blocks RLS lets each side see only the rows they authored.
 */
export async function isMutuallyBlocked(
  viewerUserId: string,
  targetUserId: string,
): Promise<boolean> {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  }
  if (viewerUserId === targetUserId) return false;

  const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data, error } = await adminClient
    .from('user_blocks')
    .select('blocker_id')
    .or(
      `and(blocker_id.eq.${viewerUserId},blocked_user_id.eq.${targetUserId}),` +
        `and(blocker_id.eq.${targetUserId},blocked_user_id.eq.${viewerUserId})`,
    )
    .limit(1);

  if (error) {
    log.error('Failed to look up user_blocks', 'user-lookup', {
      error: error.message,
    });
    throw new Error(`Failed to look up user_blocks: ${error.message}`);
  }

  return (data?.length ?? 0) > 0;
}
