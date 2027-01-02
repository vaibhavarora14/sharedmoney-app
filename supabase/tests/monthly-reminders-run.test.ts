/**
 * Runs the real handler with a fake database, Resend and PostHog, and checks
 * what each run reports for the "balance email failed" alerts (#847).
 * Run from supabase/functions so the handler uses the Edge import map.
 */
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { getPreviousMonthPeriodKey } from '../functions/_shared/monthly-reminders.ts';

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://db.invalid',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  REMINDER_CRON_SECRET: 'cron-secret',
  APP_URL: 'https://app.invalid',
  RESEND_API_KEY: 'resend-key',
  POSTHOG_PROJECT_TOKEN: 'posthog-token',
  POSTHOG_HOST: 'https://posthog.invalid',
};
const ROWS: Record<string, unknown[]> = {
  groups: [{ id: 'group-1', name: 'Private trip' }],
  participants: [
    { id: 'p-alice', group_id: 'group-1', user_id: ALICE, email: null, full_name: 'Alice', type: 'member' },
    { id: 'p-bob', group_id: 'group-1', user_id: BOB, email: null, full_name: 'Bob', type: 'member' },
  ],
  transactions: [{
    id: 't-1',
    group_id: 'group-1',
    amount: 100,
    currency: 'INR',
    paid_by_participant_id: 'p-alice',
    transaction_splits: [
      { participant_id: 'p-alice', amount: 50 },
      { participant_id: 'p-bob', amount: 50 },
    ],
    transaction_payers: [{ participant_id: 'p-alice', amount: 100 }],
  }],
  settlements: [],
  user_last_seen_apps: [],
  monthly_reminder_deliveries: [],
};

interface Scenario {
  query?: string;
  body?: string;
  secret?: string;
  env?: Record<string, string | undefined>;
  refuse?: (to: string) => boolean;
  brokenTable?: string;
  deliveries?: unknown[];
  posthog?: () => Promise<Response>;
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

async function run(scenario: Scenario = {}) {
  const env = { ...ENV, ...scenario.env };
  const original = {
    get: Deno.env.get,
    serve: Object.getOwnPropertyDescriptor(Deno, 'serve')!,
    fetch: globalThis.fetch,
    log: console.log,
    warn: console.warn,
    error: console.error,
  };
  // deno-lint-ignore no-explicit-any
  const events: any[] = [];
  const sentTo: string[] = [];
  let savedRun: Record<string, unknown> | undefined;
  try {
    Deno.env.get = (key) => env[key as keyof typeof env];
    console.log = console.warn = console.error = () => {};
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin === 'https://posthog.invalid') {
        events.push(await request.json());
        return await (scenario.posthog?.() ?? json({ status: 1 }));
      }
      if (url.origin === 'https://api.resend.com') {
        const to = (await request.json()).to[0];
        if (scenario.refuse?.(to)) return json({ message: `not allowed: ${to}` }, 403);
        sentTo.push(to);
        return json({ id: 'email-id' });
      }
      const table = url.pathname.split('/').pop()!;
      if (table === scenario.brokenTable) return json({ message: 'database down' }, 400);
      if (table === 'get_user_emails_by_ids') {
        return json([
          { id: ALICE, email: 'alice@example.invalid' },
          { id: BOB, email: 'bob@example.invalid' },
        ]);
      }
      if (request.method === 'GET') {
        const rows = table === 'monthly_reminder_deliveries' && scenario.deliveries;
        return json(rows || ROWS[table]);
      }
      if (table === 'monthly_reminder_runs' && request.method === 'PATCH') {
        savedRun = await request.json();
      }
      return json({ id: 'row-id' });
    };

    const handler = await loadHandler();
    const response = await handler(
      new Request(`https://fn.invalid/monthly-reminders${scenario.query ?? ''}`, {
        method: 'POST',
        headers: { 'x-reminder-cron-secret': scenario.secret ?? 'cron-secret' },
        body: scenario.body,
      }),
    );
    await response.text();
    // A failed query rejects at once; let its sibling queries finish on the fake.
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { status: response.status, events, sentTo, savedRun };
  } finally {
    Deno.env.get = original.get;
    Object.defineProperty(Deno, 'serve', original.serve);
    globalThis.fetch = original.fetch;
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
  }
}

type Handler = (req: Request) => Promise<Response>;
let loaded: Handler | undefined;
async function loadHandler(): Promise<Handler> {
  if (!loaded) {
    // The module registers its handler at import time.
    Object.defineProperty(Deno, 'serve', {
      configurable: true,
      value: (handler: Handler) => {
        loaded = handler;
      },
    });
    await import('../functions/monthly-reminders/index.ts');
  }
  return loaded!;
}

function expectedEvent(status: string, recipients: number, sent: number, failed: number, skipped = 0) {
  return {
    api_key: 'posthog-token',
    distinct_id: 'monthly-reminders-job',
    event: 'monthly_reminder_run_finished',
    properties: {
      period_key: getPreviousMonthPeriodKey(),
      status,
      recipient_count: recipients,
      sent_count: sent,
      failed_count: failed,
      skipped_count: skipped,
      $process_person_profile: false,
      $lib: 'sharedmoney-edge',
    },
  };
}

Deno.test('all emails sent: reports the same counts as the saved run', async () => {
  const result = await run();
  assertEquals(result.status, 200);
  assertEquals(result.sentTo.length, 2);
  assertEquals(result.events, [expectedEvent('completed', 2, 2, 0)]);
  const stats = result.savedRun?.stats as Record<string, number>;
  assertEquals([stats.recipient_count, stats.sent_count, stats.failed_count], [2, 2, 0]);
});

Deno.test('some emails refused: reports the failed count', async () => {
  const result = await run({ refuse: (to) => to.startsWith('bob') });
  assertEquals(result.events, [expectedEvent('completed', 2, 1, 1)]);
});

Deno.test('every email refused, as on 1 January 2027: reports all as failed', async () => {
  const result = await run({ refuse: () => true });
  assertEquals(result.status, 200);
  assertEquals(result.events, [expectedEvent('completed', 2, 0, 2)]);
});

Deno.test('emails already sent for the month are reported as skipped', async () => {
  const result = await run({ deliveries: [{ id: 'd-1', user_id: ALICE, status: 'sent' }] });
  assertEquals(result.events, [expectedEvent('completed', 2, 1, 0, 1)]);
});

Deno.test('run stops before or after it is recorded: reports failed', async () => {
  const early = await run({ brokenTable: 'groups' });
  assert(early.status >= 400);
  assertEquals(early.events, [expectedEvent('failed', 0, 0, 0)]);

  const late = await run({ brokenTable: 'monthly_reminder_deliveries' });
  assert(late.status >= 400);
  assertEquals(late.savedRun?.status, 'failed');
  assertEquals(late.events, [expectedEvent('failed', 2, 0, 0)]);

  const noKey = await run({ env: { EMAIL_PROVIDER: 'resend', RESEND_API_KEY: undefined } });
  assertEquals(noKey.events, [expectedEvent('failed', 0, 0, 0)]);
});

Deno.test('dry runs, balance nudges and unauthorized calls report nothing', async () => {
  const dryRun = await run({ query: '?dry_run=true' });
  assertEquals(dryRun.status, 200);
  assertEquals(dryRun.events, []);
  assertEquals((await run({ query: '?dry_run=true', brokenTable: 'groups' })).events, []);

  const nudges = await run({ body: '{"job":"balance_nudges"}', brokenTable: 'groups' });
  assert(nudges.status >= 400);
  assertEquals(nudges.events, []);

  const unauthorized = await run({ secret: 'wrong' });
  assert(unauthorized.status >= 400);
  assertEquals(unauthorized.events, []);
});

Deno.test('PostHog down or not configured: the emails still go out', async () => {
  const down = await run({ posthog: () => Promise.reject(new Error('unreachable')) });
  assertEquals([down.status, down.sentTo.length], [200, 2]);

  const erroring = await run({ posthog: () => Promise.resolve(json({}, 500)) });
  assertEquals([erroring.status, erroring.sentTo.length], [200, 2]);

  const noToken = await run({ env: { POSTHOG_PROJECT_TOKEN: undefined } });
  assertEquals([noToken.status, noToken.sentTo.length, noToken.events.length], [200, 2, 0]);
});
