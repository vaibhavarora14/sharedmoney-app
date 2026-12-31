import { createErrorResponse, handleError } from '../_shared/error-handler.ts';
import { log } from '../_shared/logger.ts';
import { createEmptyResponse, createSuccessResponse } from '../_shared/response.ts';

const DELETED_ACCOUNT_LABEL = 'Deleted account';

interface RevokeRpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ error: unknown }>;
}

/**
 * Ends every live budget alert binding of an account that is being deleted
 * (#828). Never throws: deletion goes ahead when this fails, and delivery
 * already skips deleted accounts at send time.
 */
export async function revokeAlertInstallationsForDeletedAccount(
  admin: RevokeRpcClient,
  userId: string,
): Promise<boolean> {
  try {
    const { error } = await admin.rpc('revoke_alert_installations_for_user', {
      p_user_id: userId,
      p_reason: 'account_deleted',
    });
    if (error) {
      log.warn('Budget alert installations were not revoked before account deletion', 'delete-account');
      return false;
    }
    return true;
  } catch {
    log.warn('Budget alert installations were not revoked before account deletion', 'delete-account');
    return false;
  }
}

type DbResult = PromiseLike<{ error: unknown }>;

/**
 * Minimal service client surface so Deno tests at the repo root do not need
 * supabase-js (see _shared/user-profiles.ts). The service-role
 * SupabaseClient built in index.ts satisfies it.
 */
export interface DeleteAccountServiceClient extends RevokeRpcClient {
  from(table: string): {
    update(values: Record<string, unknown>): {
      eq(column: string, value: string): DbResult;
    };
  };
  auth: {
    admin: {
      deleteUser(id: string, shouldSoftDelete?: boolean): DbResult;
    };
  };
}

export interface DeleteAccountDeps {
  serviceRoleConfigured: () => boolean;
  verifyAuth: (req: Request) => Promise<{ user: { id: string } }>;
  createServiceClient: () => DeleteAccountServiceClient;
}

export function createDeleteAccountHandler(
  deps: DeleteAccountDeps,
): (req: Request) => Promise<Response> {
  return (req: Request) => handleDeleteAccount(req, deps);
}

async function handleDeleteAccount(req: Request, deps: DeleteAccountDeps): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return createEmptyResponse(200, req);
  }

  if (req.method !== 'DELETE' && req.method !== 'POST') {
    return createErrorResponse(405, 'Method not allowed', 'METHOD_NOT_ALLOWED', undefined, req);
  }

  try {
    if (!deps.serviceRoleConfigured()) {
      return createErrorResponse(
        500,
        'Server configuration error',
        'CONFIGURATION_ERROR',
        'Service role key is required to delete accounts',
        req,
      );
    }

    const { user } = await deps.verifyAuth(req);
    const serviceClient = deps.createServiceClient();
    const now = new Date().toISOString();

    const { error: participantsError } = await serviceClient
      .from('participants')
      .update({
        type: 'former',
        user_id: null,
        email: null,
        full_name: DELETED_ACCOUNT_LABEL,
        avatar_url: null,
        left_at: now,
        updated_at: now,
      })
      .eq('user_id', user.id);

    if (participantsError) {
      return handleError(participantsError, 'anonymizing participants', req);
    }

    const { error: groupMembersError } = await serviceClient
      .from('group_members')
      .update({
        status: 'left',
        left_at: now,
      })
      .eq('user_id', user.id);

    if (groupMembersError) {
      return handleError(groupMembersError, 'marking group memberships left', req);
    }

    const { error: profileError } = await serviceClient
      .from('profiles')
      .update({
        full_name: DELETED_ACCOUNT_LABEL,
        avatar_url: null,
        phone: null,
        country_code: null,
        profile_completed: false,
        updated_at: now,
      })
      .eq('id', user.id);

    if (profileError) {
      return handleError(profileError, 'anonymizing profile', req);
    }

    // Budget alert bindings end before the soft delete; a failure here never
    // blocks deletion.
    await revokeAlertInstallationsForDeletedAccount(serviceClient, user.id);

    const { error: deleteError } = await serviceClient.auth.admin.deleteUser(user.id, true);

    if (deleteError) {
      return handleError(deleteError, 'soft deleting auth user', req);
    }

    return createSuccessResponse({ deleted: true }, 200, 0, req);
  } catch (error) {
    return handleError(error, 'delete account', req);
  }
}
