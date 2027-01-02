/**
 * One push to the creator of a group that is still empty a day later (#657).
 * The caller is the `empty_group_nudges` job in monthly-reminders.
 */
import {
  type EmptyGroupNudgeGroup,
  isEmptyGroupNudgeEligible,
  isEmptyGroupPushHour,
  isEmptyGroupPushWindow,
} from '../../../shared/emptyGroupNudge.ts';
import { selectActivePushTokens } from './balance-nudges.ts';
import { log } from './logger.ts';
import { LocalFlagProvider, PostHogFlagProvider } from './posthog-feature-flags.ts';

export const EMPTY_GROUP_NUDGE_FLAG_KEY = 'empty_group_nudge';

const CONTEXT = 'empty-group-nudges';
const HOUR_MS = 60 * 60 * 1000;
const PAGE_SIZE = 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const CAPTURE_TIMEOUT_MS = 2_000;

export interface EmptyGroupPush {
  title: string;
  body: string;
  data: { schema_version: 1; route: 'empty_group_nudge'; group_id: string };
}

/**
 * `rejected`: the push service refused the push for every device, so nothing
 * was delivered. `unknown`: it may have gone out (timeout, server error).
 */
export type PushOutcome = 'sent' | 'rejected' | 'unknown';

export interface EmptyGroupNudgeDeps {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  isEnabled(userId: string): Promise<boolean>;
  sendPush(tokens: string[], push: EmptyGroupPush): Promise<PushOutcome>;
  captureShown(userId: string, alone: boolean): Promise<void>;
}

export interface EmptyGroupNudgeResult {
  job: 'empty_group_nudges';
  dry_run: boolean;
  eligible: number;
  sent: number;
  skipped: number;
  failed: number;
}

export function composeEmptyGroupPush(groupId: string, groupName: string | null): EmptyGroupPush {
  return {
    title: groupName?.trim() || 'SharedMoney',
    body: 'Add the first expense. It takes a minute.',
    data: { schema_version: 1, route: 'empty_group_nudge', group_id: groupId },
  };
}

/** Fails closed: without PostHog the push is off unless flags are set to local. */
export function emptyGroupNudgeEnabled(userId: string): Promise<boolean> {
  const local = Deno.env.get('FEATURE_FLAGS_PROVIDER')?.toLowerCase() === 'local';
  const provider = local ? new LocalFlagProvider() : new PostHogFlagProvider();
  return provider.isEnabled(EMPTY_GROUP_NUDGE_FLAG_KEY, userId);
}

export async function sendEmptyGroupPush(
  tokens: string[],
  push: EmptyGroupPush,
  fetchImpl: typeof fetch = fetch,
): Promise<PushOutcome> {
  const provider = Deno.env.get('PUSH_PROVIDER')?.toLowerCase();
  if (provider === 'console' || provider === 'local') {
    log.info('local_empty_group_nudge_simulated', CONTEXT);
    return 'sent';
  }

  const headers: Record<string, string> = {
    'Accept': 'application/json',
    'Content-Type': 'application/json',
  };
  const accessToken = Deno.env.get('EXPO_ACCESS_TOKEN');
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  try {
    const response = await fetchImpl('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers,
      body: JSON.stringify(tokens.map((to) => ({ to, sound: 'default', ...push }))),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      log.error('Expo refused an empty group push', CONTEXT, { status: response.status });
      return response.status < 500 ? 'rejected' : 'unknown';
    }
    const payload = await response.json() as { data?: Array<{ status?: string }> };
    const tickets = Array.isArray(payload.data) ? payload.data : [];
    if (tickets.some((ticket) => ticket.status === 'ok')) return 'sent';
    return tickets.length === tokens.length && tickets.every((ticket) => ticket.status === 'error')
      ? 'rejected'
      : 'unknown';
  } catch (error) {
    log.error('Empty group push request failed', CONTEXT, {
      error: error instanceof Error ? error.name : 'unknown',
    });
    return 'unknown';
  }
}

/** Analytics never stop or repeat a push. Only an enum and a boolean are sent. */
export async function captureEmptyGroupPushShown(
  userId: string,
  alone: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const token = Deno.env.get('POSTHOG_PROJECT_TOKEN')?.trim();
  if (!token) return;
  const host = (Deno.env.get('POSTHOG_HOST')?.trim() || 'https://us.i.posthog.com').replace(/\/$/, '');
  try {
    const response = await fetchImpl(`${host}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: token,
        distinct_id: userId,
        event: 'empty_group_nudge_shown',
        properties: { channel: 'push', alone, $lib: 'sharedmoney-edge' },
      }),
      signal: AbortSignal.timeout(CAPTURE_TIMEOUT_MS),
    });
    await response.body?.cancel();
  } catch {
    // Best effort.
  }
}

async function fetchRows<T>(
  // deno-lint-ignore no-explicit-any
  buildQuery: () => any,
  orderBy: string,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0;; from += PAGE_SIZE) {
    const { data, error } = await buildQuery()
      .order(orderBy, { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

function countByGroup(rows: Array<{ group_id: string }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.group_id, (counts.get(row.group_id) ?? 0) + 1);
  return counts;
}

interface GroupRow {
  id: string;
  name: string | null;
  kind: string | null;
  created_by: string;
  created_at: string;
}

interface MembershipRow {
  group_id: string;
  user_id: string;
  status: string | null;
  archived_at: string | null;
  hidden_at: string | null;
}

export async function runEmptyGroupNudges(
  deps: EmptyGroupNudgeDeps,
  options: { dryRun: boolean; now: Date },
): Promise<EmptyGroupNudgeResult> {
  const { supabase } = deps;
  const { now, dryRun } = options;
  const result: EmptyGroupNudgeResult = {
    job: 'empty_group_nudges',
    dry_run: dryRun,
    eligible: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
  };
  if (!isEmptyGroupPushHour(now)) return result;

  const groups = await fetchRows<GroupRow>(() =>
    supabase
      .from('groups')
      .select('id, name, kind, created_by, created_at')
      .eq('kind', 'standard')
      .gt('created_at', new Date(now.getTime() - 48 * HOUR_MS).toISOString())
      .lte('created_at', new Date(now.getTime() - 24 * HOUR_MS).toISOString()), 'id');
  if (groups.length === 0) return result;

  const groupIds = groups.map((group) => group.id);
  const creatorIds = [...new Set(groups.map((group) => group.created_by))];
  const [deliveries, memberships, people, transactions, settlements, recentExpenses] = await Promise
    .all([
      fetchRows<{ group_id: string }>(() =>
        supabase.from('empty_group_nudge_deliveries').select('group_id').in('group_id', groupIds), 'group_id'),
      fetchRows<MembershipRow>(() =>
        supabase
          .from('group_members')
          .select('group_id, user_id, status, archived_at, hidden_at')
          .in('group_id', groupIds)
          .in('user_id', creatorIds), 'id'),
      fetchRows<{ group_id: string; user_id: string | null; type: string }>(() =>
        supabase.from('participants').select('group_id, user_id, type').in('group_id', groupIds), 'id'),
      fetchRows<{ group_id: string }>(() =>
        supabase.from('transactions').select('group_id').in('group_id', groupIds), 'id'),
      fetchRows<{ group_id: string }>(() =>
        supabase.from('settlements').select('group_id').in('group_id', groupIds), 'id'),
      fetchRows<{ user_id: string; created_at: string }>(() =>
        supabase
          .from('transactions')
          .select('user_id, created_at')
          .eq('type', 'expense')
          .not('group_id', 'is', null)
          .in('user_id', creatorIds)
          .gte('created_at', new Date(now.getTime() - 7 * 24 * HOUR_MS).toISOString()), 'id'),
    ]);

  const delivered = new Set(deliveries.map((row) => row.group_id));
  const membershipByKey = new Map(
    memberships.map((row) => [`${row.group_id}:${row.user_id}`, row]),
  );
  const expenseCounts = countByGroup(transactions);
  const paymentCounts = countByGroup(settlements);
  // Every row is inside the 7 days, so any one of them stops the reminder.
  const lastExpenseAt = new Map(recentExpenses.map((row) => [row.user_id, row.created_at]));

  const eligible = groups.filter((group) => {
    if (delivered.has(group.id) || !isEmptyGroupPushWindow(group.created_at, now)) return false;
    const membership = membershipByKey.get(`${group.id}:${group.created_by}`);
    const nudgeGroup: EmptyGroupNudgeGroup = {
      id: group.id,
      kind: group.kind,
      created_by: group.created_by,
      created_at: group.created_at,
      membership_status: membership?.status,
      archived_at: membership?.archived_at,
      hidden_at: membership?.hidden_at,
      expense_count: expenseCounts.get(group.id) ?? 0,
      payment_count: paymentCounts.get(group.id) ?? 0,
    };
    const person = {
      id: group.created_by,
      last_expense_at: lastExpenseAt.get(group.created_by) ?? null,
    };
    return isEmptyGroupNudgeEligible(nudgeGroup, person, now);
  });
  result.eligible = eligible.length;
  if (dryRun || eligible.length === 0) return result;

  const userIds = [...new Set(eligible.map((group) => group.created_by))];
  const [preferences, tokens] = await Promise.all([
    fetchRows<{ user_id: string }>(() =>
      supabase
        .from('notification_preferences')
        .select('user_id')
        .in('user_id', userIds)
        .eq('push_enabled', true)
        .eq('permission_status', 'granted'), 'user_id'),
    fetchRows<{ user_id: string; expo_push_token: string | null }>(
      () => selectActivePushTokens(supabase, userIds),
      'id',
    ),
  ]);
  const pushOn = new Set(preferences.map((row) => row.user_id));

  for (const group of eligible) {
    const userId = group.created_by;
    const userTokens = tokens.flatMap((row) =>
      row.user_id === userId && row.expo_push_token ? [row.expo_push_token] : []
    );
    if (!pushOn.has(userId) || userTokens.length === 0 || !await deps.isEnabled(userId)) {
      result.skipped += 1;
      continue;
    }

    // The row is written before the push, so a second run can never send again.
    const { error: reserveError } = await supabase
      .from('empty_group_nudge_deliveries')
      .insert({ group_id: group.id, user_id: userId });
    if (reserveError) {
      if (reserveError.code === '23505') {
        result.skipped += 1;
      } else {
        result.failed += 1;
        log.error('Empty group push could not be reserved', CONTEXT, { code: reserveError.code });
      }
      continue;
    }

    const outcome = await deps.sendPush(userTokens, composeEmptyGroupPush(group.id, group.name));
    if (outcome === 'sent') {
      result.sent += 1;
      const alone = !people.some((person) =>
        person.group_id === group.id && person.type !== 'former' && person.user_id !== userId
      );
      await deps.captureShown(userId, alone);
      continue;
    }

    result.failed += 1;
    if (outcome === 'rejected') {
      // Nothing was delivered, so a later run in the window may try again.
      const { error: releaseError } = await supabase
        .from('empty_group_nudge_deliveries')
        .delete()
        .eq('group_id', group.id);
      if (releaseError) {
        log.error('Empty group push could not be released', CONTEXT, { code: releaseError.code });
      }
    }
  }
  return result;
}
