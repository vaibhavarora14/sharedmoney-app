import { assert, assertEquals } from 'jsr:@std/assert@1';
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';

// env.ts reads these at import time.
Deno.env.set('SUPABASE_URL', Deno.env.get('SUPABASE_URL') || 'http://127.0.0.1:54321');
Deno.env.set('SUPABASE_ANON_KEY', Deno.env.get('SUPABASE_ANON_KEY') || 'test-anon-key');

const { createDeleteAccountHandler, revokeAlertInstallationsForDeletedAccount } = await import('./handler.ts');

const USER = { id: 'd8280000-0000-4000-8000-000000000001' };

type Call = [string, ...unknown[]];

interface Options {
  serviceRoleConfigured?: boolean;
  authThrows?: boolean;
  revokeError?: unknown;
  revokeThrows?: boolean;
  profileError?: unknown;
  deleteError?: unknown;
}

function setup(options: Options = {}) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      return {
        update(values: unknown) {
          return {
            eq(column: string, value: unknown) {
              calls.push(['update', table, column, value, values]);
              const error = table === 'profiles' ? options.profileError ?? null : null;
              return Promise.resolve({ error });
            },
          };
        },
      };
    },
    rpc(fn: string, args: unknown) {
      calls.push(['rpc', fn, args]);
      if (options.revokeThrows) return Promise.reject(new Error('rpc unavailable'));
      return Promise.resolve({ data: options.revokeError ? null : 2, error: options.revokeError ?? null });
    },
    auth: {
      admin: {
        deleteUser(id: string, soft: boolean) {
          calls.push(['deleteUser', id, soft]);
          return Promise.resolve({ data: null, error: options.deleteError ?? null });
        },
      },
    },
  };

  const handler = createDeleteAccountHandler({
    serviceRoleConfigured: () => options.serviceRoleConfigured ?? true,
    verifyAuth: () => {
      if (options.authThrows) return Promise.reject(new Error('Unauthorized'));
      return Promise.resolve({ user: USER });
    },
    createServiceClient: () => client as unknown as SupabaseClient,
  });

  return { handler, calls };
}

function request(method = 'DELETE'): Request {
  return new Request('http://localhost/delete-account', {
    method,
    headers: { Authorization: 'Bearer synthetic' },
  });
}

function names(calls: Call[]): string[] {
  return calls.map((call) => (call[0] === 'update' ? `update:${call[1]}` : call[0] === 'rpc' ? `rpc:${call[1]}` : call[0]));
}

Deno.test('delete-account revokes budget alert bindings before the soft delete', async () => {
  const { handler, calls } = setup();
  const response = await handler(request());

  assertEquals(response.status, 200);
  assertEquals(names(calls), [
    'update:participants',
    'update:group_members',
    'update:profiles',
    'rpc:revoke_alert_installations_for_user',
    'deleteUser',
  ]);
  assertEquals(calls[3][2], { p_user_id: USER.id, p_reason: 'account_deleted' });
  assertEquals(calls[4], ['deleteUser', USER.id, true]);
  const body = await response.json();
  assertEquals(body.data?.deleted ?? body.deleted, true);
});

Deno.test('delete-account still deletes when the revoke returns an error', async () => {
  const { handler, calls } = setup({ revokeError: { message: 'synthetic failure' } });
  const response = await handler(request());

  assertEquals(response.status, 200);
  assert(names(calls).includes('deleteUser'));
});

Deno.test('delete-account still deletes when the revoke throws', async () => {
  const { handler, calls } = setup({ revokeThrows: true });
  const response = await handler(request('POST'));

  assertEquals(response.status, 200);
  assertEquals(names(calls).slice(-2), ['rpc:revoke_alert_installations_for_user', 'deleteUser']);
});

Deno.test('delete-account does not revoke when an earlier step fails', async () => {
  const { handler, calls } = setup({ profileError: { message: 'synthetic failure', code: 'XX000' } });
  const response = await handler(request());

  assert(response.status >= 400);
  assertEquals(names(calls).includes('rpc:revoke_alert_installations_for_user'), false);
  assertEquals(names(calls).includes('deleteUser'), false);
});

Deno.test('delete-account reports a soft delete failure after revoking', async () => {
  const { handler, calls } = setup({ deleteError: { message: 'synthetic failure', status: 500 } });
  const response = await handler(request());

  assert(response.status >= 400);
  assertEquals(names(calls).slice(-2), ['rpc:revoke_alert_installations_for_user', 'deleteUser']);
});

Deno.test('delete-account keeps its method, configuration and auth checks', async () => {
  const options = await setup().handler(request('OPTIONS'));
  assertEquals(options.status, 200);

  const wrongMethod = setup();
  const getResponse = await wrongMethod.handler(request('GET'));
  assertEquals(getResponse.status, 405);
  assertEquals(wrongMethod.calls.length, 0);

  const unconfigured = setup({ serviceRoleConfigured: false });
  const unconfiguredResponse = await unconfigured.handler(request());
  assertEquals(unconfiguredResponse.status, 500);
  assertEquals(unconfigured.calls.length, 0);

  const unauthorized = setup({ authThrows: true });
  const unauthorizedResponse = await unauthorized.handler(request());
  assert(unauthorizedResponse.status >= 400);
  assertEquals(unauthorized.calls.length, 0);
});

Deno.test('revokeAlertInstallationsForDeletedAccount reports success and never throws', async () => {
  const ok = await revokeAlertInstallationsForDeletedAccount(
    { rpc: () => Promise.resolve({ error: null }) },
    USER.id,
  );
  assertEquals(ok, true);

  const failed = await revokeAlertInstallationsForDeletedAccount(
    { rpc: () => Promise.resolve({ error: { message: 'x' } }) },
    USER.id,
  );
  assertEquals(failed, false);

  const thrown = await revokeAlertInstallationsForDeletedAccount(
    { rpc: () => Promise.reject(new Error('x')) },
    USER.id,
  );
  assertEquals(thrown, false);
});
