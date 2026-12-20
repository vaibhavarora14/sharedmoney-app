/**
 * Sends the 80% / 100% group budget push alerts after an expense is saved.
 * Kept apart from groupBudget.ts because it needs the service role key.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from './env.ts';
import { sendExpoPush } from './expo-push.ts';
import {
  type AnyClient,
  composeBudgetAlertPush,
  GROUP_BUDGET_COLUMNS,
  type GroupBudgetAlertThreshold,
  loadGroupBudgetStatus,
  reachedBudgetThresholds,
  readGroupBudget,
} from './groupBudget.ts';
import { isHiddenLedger } from './groupKind.ts';
import { log } from './logger.ts';

function createAdminClient(): AnyClient | null {
  if (!SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/**
 * After an expense is saved: if spending has reached 80% or 100% of the
 * group's budget for the first time this period, push the other active
 * members once. The alert row is claimed before sending, so concurrent
 * saves send at most one alert per threshold and period.
 */
export async function checkGroupBudgetAlerts(input: {
  groupId: string;
  actorUserId: string;
  now?: Date;
}): Promise<{ sent: GroupBudgetAlertThreshold | null }> {
  const admin = createAdminClient();
  if (!admin) return { sent: null };
  const now = input.now ?? new Date();

  const { data: group, error: groupError } = await admin
    .from('groups')
    .select(`id, name, kind, ${GROUP_BUDGET_COLUMNS}`)
    .eq('id', input.groupId)
    .maybeSingle();
  if (groupError) throw new Error(`Unable to load group budget: ${groupError.message}`);
  if (!group || isHiddenLedger(group.kind)) return { sent: null };
  const budget = readGroupBudget(group);
  if (!budget) return { sent: null };

  const status = await loadGroupBudgetStatus(admin, input.groupId, budget, now);
  const reached = reachedBudgetThresholds(status.ratio);
  if (reached.length === 0) return { sent: null };

  const { data: claimed, error: claimError } = await admin
    .from('group_budget_alerts')
    .upsert(
      reached.map((threshold) => ({ group_id: input.groupId, period_key: status.period_key, threshold })),
      { onConflict: 'group_id,period_key,threshold', ignoreDuplicates: true },
    )
    .select('threshold');
  if (claimError) throw new Error(`Unable to record budget alert: ${claimError.message}`);
  const newlyReached = ((claimed ?? []) as Array<{ threshold: number }>)
    .map((row) => row.threshold as GroupBudgetAlertThreshold);
  if (newlyReached.length === 0) return { sent: null };
  // Crossing 80% and 100% in one expense sends only the 100% alert.
  const threshold = Math.max(...newlyReached) as GroupBudgetAlertThreshold;

  const { data: members, error: membersError } = await admin
    .from('group_members')
    .select('user_id')
    .eq('group_id', input.groupId)
    .eq('status', 'active');
  if (membersError) throw new Error(`Unable to load budget alert recipients: ${membersError.message}`);
  // The person who saved the expense sees the budget bar change already.
  const recipientIds = [...new Set(((members ?? []) as Array<{ user_id: string | null }>)
    .map((row) => row.user_id)
    .filter((userId): userId is string => !!userId && userId !== input.actorUserId))];
  if (recipientIds.length === 0) return { sent: threshold };

  const [prefs, tokens] = await Promise.all([
    admin
      .from('notification_preferences')
      .select('user_id, push_enabled, permission_status')
      .in('user_id', recipientIds),
    admin
      .from('push_tokens')
      .select('user_id, expo_push_token')
      .in('user_id', recipientIds)
      .eq('active', true),
  ]);
  if (prefs.error) throw new Error(`Unable to load push preferences: ${prefs.error.message}`);
  if (tokens.error) throw new Error(`Unable to load push tokens: ${tokens.error.message}`);

  const pushAllowed = new Set(
    ((prefs.data ?? []) as Array<{ user_id: string; push_enabled: boolean; permission_status: string }>)
      .filter((row) => row.push_enabled === true && row.permission_status === 'granted')
      .map((row) => row.user_id),
  );
  const deliverTo = ((tokens.data ?? []) as Array<{ user_id: string; expo_push_token: string | null }>)
    .filter((row) => pushAllowed.has(row.user_id) && !!row.expo_push_token)
    .map((row) => row.expo_push_token as string);

  const push = composeBudgetAlertPush({ groupId: input.groupId, groupName: group.name, threshold, status });
  const ok = await sendExpoPush(deliverTo, push, 'group-budget');
  log.info('Group budget alert', 'group-budget', {
    groupId: input.groupId,
    threshold,
    periodKey: status.period_key,
    devices: deliverTo.length,
    ok,
  });
  return { sent: threshold };
}

/** Never throws: a failed alert must not fail the expense save. */
export async function safelyCheckGroupBudgetAlerts(input: {
  groupId: string;
  actorUserId: string;
}): Promise<void> {
  try {
    await checkGroupBudgetAlerts(input);
  } catch (error) {
    log.error('Group budget alert check failed', 'group-budget', {
      groupId: input.groupId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
