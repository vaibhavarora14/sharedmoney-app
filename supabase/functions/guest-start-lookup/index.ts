/**
 * guest-start-lookup (#817): claim, lookup and ack for guest start recovery.
 * Contract and check order: ../_shared/guest-start-lookup.ts.
 *
 * Inert until public.guest_runtime_config.recovery_enabled is true.
 * See docs/guest-start.md "Recovery".
 *
 * Secrets (names only): GUEST_START_RECOVERY_CLAIM_KEY, GUEST_START_IP_SALT,
 * plus the platform-provided SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.
 *
 * Deploy with verify_jwt = false: callers have no session yet.
 */
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { createErrorResponse } from '../_shared/error-handler.ts';
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from '../_shared/env.ts';
import {
  handleGuestStartLookup,
  parseAckResult,
  parseLookupLimitResult,
  parseRecoveryFlags,
  parseResolveResult,
} from '../_shared/guest-start-lookup.ts';
import { log } from '../_shared/logger.ts';
import { createEmptyResponse, createSuccessResponse } from '../_shared/response.ts';

function serviceClient(): SupabaseClient {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  }
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function rpc(name: string, args?: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await serviceClient().rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return createEmptyResponse(200, req);

  try {
    const outcome = await handleGuestStartLookup(req, {
      env: Deno.env,
      log,
      readFlags: async () => parseRecoveryFlags(await rpc('guest_start_recovery_flags')),
      checkLimit: async (input) =>
        parseLookupLimitResult(
          await rpc('check_guest_start_lookup_limit', {
            p_kind: input.kind,
            p_ip_hash: input.ipHash,
            p_max_per_ip: input.maxPerIp,
            p_max_global: input.maxGlobal,
          }),
        ),
      prune: async () => {
        await rpc('prune_guest_start_recoveries');
      },
      nowMs: async () => {
        const value = Number(await rpc('guest_start_recovery_now_ms'));
        if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Invalid server time');
        return value;
      },
      getMeta: async (installationHash, attemptId) => {
        const value = await rpc('get_guest_start_recovery_meta', {
          p_installation_hash: installationHash,
          p_attempt_id: attemptId,
        });
        if (value === null || value === undefined) return null;
        if (typeof value !== 'string') throw new Error('Unexpected recovery meta');
        return value;
      },
      resolve: async (input) =>
        parseResolveResult(
          await rpc('resolve_guest_start_recovery', {
            p_installation_hash: input.installationHash,
            p_attempt_id: input.attemptId,
            p_claim_issued_at_ms: input.claimIssuedAtMs,
            p_expected_proof_hash: input.attemptProofHash,
          }),
        ),
      ack: async (input) =>
        parseAckResult(
          await rpc('ack_guest_start_attempt', {
            p_installation_hash: input.installationHash,
            p_attempt_id: input.attemptId,
            p_expected_proof_hash: input.attemptProofHash,
          }),
        ),
    });

    if (outcome.ok) return createSuccessResponse(outcome.body, 200, 0, req);
    return createErrorResponse(outcome.status, outcome.message, outcome.code, undefined, req);
  } catch (error) {
    log.error('Unhandled guest start lookup error', 'guest-start-lookup', {
      error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
    });
    return createErrorResponse(500, 'Internal server error', 'INTERNAL_ERROR', undefined, req);
  }
});
