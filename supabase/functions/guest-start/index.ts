/**
 * guest-start (#524): server-side anonymous guest session behind Turnstile.
 *
 * POST { "captchaToken": "<Cloudflare Turnstile token>" }
 * 200  { "session": { access_token, refresh_token, expires_in, expires_at, token_type } }
 *
 * Inert until public.guest_runtime_config.start_enabled is true (404 before
 * any verification). See docs/guest-start.md for hosted settings and secrets.
 *
 * Secrets (names only): TURNSTILE_SECRET_KEY, GUEST_START_IP_SALT,
 * plus the platform-provided SUPABASE_URL / SUPABASE_ANON_KEY /
 * SUPABASE_SERVICE_ROLE_KEY.
 *
 * Deploy with verify_jwt = false: callers have no session yet.
 */
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { createErrorResponse } from '../_shared/error-handler.ts';
import { SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from '../_shared/env.ts';
import {
  GUEST_START_TICKET_METADATA_KEY,
  handleGuestStart,
  parseGuestStartReserveResult,
  toGuestStartSession,
} from '../_shared/guest-start.ts';
import { log } from '../_shared/logger.ts';
import { createEmptyResponse, createSuccessResponse } from '../_shared/response.ts';

const NO_SESSION = {
  persistSession: false,
  autoRefreshToken: false,
  detectSessionInUrl: false,
} as const;

function serviceClient(): SupabaseClient {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  }
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: NO_SESSION });
}

/** Anon key on purpose: the sign-up call needs no elevated key. */
function publicAuthClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: NO_SESSION });
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return createEmptyResponse(200, req);

  try {
    const outcome = await handleGuestStart(req, {
      env: Deno.env,
      log,
      isStartEnabled: async () => {
        const { data, error } = await serviceClient().rpc('guest_start_enabled');
        if (error) throw new Error(error.message);
        return data === true;
      },
      reserveStart: async (input) => {
        const { data, error } = await serviceClient().rpc('reserve_guest_start', {
          p_ip_hash: input.ipHash,
          p_ticket_hash: input.ticketHash,
          p_max_per_ip: input.maxPerIp,
          p_max_global: input.maxGlobal,
          p_ticket_ttl_seconds: input.ticketTtlSeconds,
        });
        if (error) throw new Error(error.message);
        return parseGuestStartReserveResult(data);
      },
      createAnonymousSession: async (ticket) => {
        const { data, error } = await publicAuthClient().auth.signInAnonymously({
          options: { data: { [GUEST_START_TICKET_METADATA_KEY]: ticket } },
        });
        if (error) throw new Error(error.message);
        if (!data.session) throw new Error('Anonymous sign-up returned no session');
        return toGuestStartSession(data.session);
      },
    });

    if (outcome.ok) {
      return createSuccessResponse({ session: outcome.session }, 200, 0, req);
    }
    return createErrorResponse(outcome.status, outcome.message, outcome.code, undefined, req);
  } catch (error) {
    log.error('Unhandled guest start error', 'guest-start', {
      error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
    });
    return createErrorResponse(500, 'Internal server error', 'INTERNAL_ERROR', undefined, req);
  }
});
