/**
 * alert-installation-revoke (#828): sessionless revoke of a budget alert
 * installation, proved by the installation key.
 *
 * POST { "installation_id": "<uuid>", "installation_key": "<43 chars>", "seq": <int> }
 * 200  { "ok": true }   (also for unknown installations and wrong keys)
 * 429  rate limited     (salted per-IP first, then per installation)
 *
 * Secrets (names only): BUDGET_ALERT_REVOKE_IP_SALT, plus the
 * platform-provided SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.
 *
 * Deploy with verify_jwt = false: callers may already be signed out.
 */
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { handleAlertInstallationRevoke, parseAlertRevokeRpcResult } from '../_shared/alert-installation-revoke.ts';
import { createErrorResponse } from '../_shared/error-handler.ts';
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from '../_shared/env.ts';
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

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return createEmptyResponse(200, req);

  try {
    const outcome = await handleAlertInstallationRevoke(req, {
      env: Deno.env,
      revoke: async (input) => {
        const { data, error } = await serviceClient().rpc('revoke_alert_installation', {
          p_installation_id: input.installationId,
          p_installation_key: input.installationKey,
          p_seq: input.seq,
          p_ip_hash: input.ipHash,
          p_max_per_ip: input.maxPerIp,
          p_max_per_installation: input.maxPerInstallation,
          p_window_seconds: input.windowSeconds,
        });
        if (error) throw new Error('revoke failed');
        return parseAlertRevokeRpcResult(data);
      },
    });

    if (outcome.ok) return createSuccessResponse({ ok: true }, 200, 0, req);
    return createErrorResponse(outcome.status, outcome.message, outcome.code, undefined, req);
  } catch {
    log.error('Unhandled alert installation revoke error', 'alert-installation-revoke');
    return createErrorResponse(500, 'Internal server error', 'INTERNAL_ERROR', undefined, req);
  }
});
