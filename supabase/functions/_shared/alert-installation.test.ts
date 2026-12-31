import { assert, assertEquals } from 'jsr:@std/assert@1';
import {
  BUDGET_ALERT_MIN_APP_VERSION,
  isBelowBudgetAlertMinVersion,
  revokeBindingForOldAppVersion,
} from './alert-installation.ts';
import { VERSION_CONFIG } from './version-config.ts';

Deno.test('minimum version stays above every released build until a binding client ships', () => {
  assert(isBelowBudgetAlertMinVersion(VERSION_CONFIG.LATEST_VERSION));
  assert(!isBelowBudgetAlertMinVersion(BUDGET_ALERT_MIN_APP_VERSION));
});

Deno.test('S25: version comparison is numeric per part; unparseable is below', () => {
  const min = '2.97.0';
  assert(isBelowBudgetAlertMinVersion('2.96.3', min));
  assert(isBelowBudgetAlertMinVersion('2.9.99', min));
  assert(isBelowBudgetAlertMinVersion('1.100.0', min));
  assert(!isBelowBudgetAlertMinVersion('2.97.0', min));
  assert(!isBelowBudgetAlertMinVersion('2.100.0', min));
  assert(!isBelowBudgetAlertMinVersion('3.0.0', min));
  for (const bad of [null, undefined, '', '2.97', 'v2.97.0', '2.97.0-beta', 'x'.repeat(40)]) {
    assert(isBelowBudgetAlertMinVersion(bad, min), String(bad));
  }
});

Deno.test('S25: revoke step calls the RPC only for old builds and never throws', async () => {
  const calls: unknown[] = [];
  const ok = { rpc: (fn: string, args: unknown) => (calls.push([fn, args]), Promise.resolve({ error: null })) };
  assertEquals(await revokeBindingForOldAppVersion(ok, 'ExponentPushToken[a]', '3.0.0', '2.97.0'), false);
  assertEquals(calls, []);
  assertEquals(await revokeBindingForOldAppVersion(ok, 'ExponentPushToken[a]', '2.96.3', '2.97.0'), true);
  assertEquals(calls, [['revoke_alert_installations_for_push_token', {
    p_push_token: 'ExponentPushToken[a]',
    p_reason: 'old_app_version',
  }]]);
  const failing = { rpc: () => Promise.reject(new Error('down')) };
  assertEquals(await revokeBindingForOldAppVersion(failing, 'ExponentPushToken[a]', null), false);
  const throwing = {
    rpc: () => {
      throw new Error('sync');
    },
  };
  assertEquals(await revokeBindingForOldAppVersion(throwing, 'ExponentPushToken[a]', null), false);
});
