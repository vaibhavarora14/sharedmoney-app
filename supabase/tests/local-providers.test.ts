// Run from supabase/functions so both workers use the Edge import map.
// No environment, network or server permissions are needed.
import { deepStrictEqual as assertEquals, match as assertMatch } from 'node:assert/strict';

async function checkLocalProvider(
  context: string,
  message: string,
  send: () => Promise<void>,
  expectedRequests: string[],
) {
  const env = new Map([
    ['SUPABASE_URL', 'https://fixture.invalid'],
    ['SUPABASE_ANON_KEY', 'fixture'],
    ['EMAIL_PROVIDER', 'local'],
    ['PUSH_PROVIDER', 'console'],
  ]);
  const get = Deno.env.get;
  const serve = Object.getOwnPropertyDescriptor(Deno, 'serve')!;
  const fetch = globalThis.fetch;
  const log = console.log;
  const requests: string[] = [];
  const lines: unknown[][] = [];
  try {
    Deno.env.get = (key) => env.get(key);
    // Both workers register an HTTP handler at import time.
    Object.defineProperty(Deno, 'serve', { value: () => {} });
    globalThis.fetch = (url) => {
      requests.push(String(url));
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    console.log = (...args) => lines.push(args);
    await send();
  } finally {
    console.log = log;
    globalThis.fetch = fetch;
    Object.defineProperty(Deno, 'serve', serve);
    Deno.env.get = get;
  }
  assertEquals(requests, expectedRequests);
  assertEquals(lines.length, 1);
  assertEquals(lines[0].length, 1);
  const entry = JSON.parse(String(lines[0][0]));
  assertMatch(entry.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assertEquals(entry, { level: 'info', message, context, timestamp: entry.timestamp });
}

Deno.test('local reminders log only a static event and still try the local inbox', () =>
  checkLocalProvider('monthly-reminders', 'local_reminder_attempt', async () => {
    const { getEmailProvider } = await import('../functions/monthly-reminders/index.ts');
    const id = await getEmailProvider().send({
      user_id: 'recipient',
      to: 'recipient@example.invalid',
      subject: 'Private subject',
      text: 'Private text',
      html: '<p>Private HTML</p>',
      actions: [],
    }, 'sender@example.invalid');
    assertMatch(id ?? '', /^local-msg-/);
  }, ['http://127.0.0.1:54324/api/v1/message']));

Deno.test('console push logs only a static event and returns a simulated ticket', () =>
  checkLocalProvider('notification-worker', 'local_push_simulated', async () => {
    const { getPushProvider } = await import('../functions/notification-worker/index.ts');
    const result = await getPushProvider().send(
      {
        id: 'notice',
        recipient_user_id: 'recipient',
        snapshot: { group: { name: 'Private group' } },
        title: 'Private title',
        body: 'Private body',
        group_id: null,
        transaction_id: null,
      },
      { id: 'device', expo_push_token: 'private-fixture-token', platform: 'ios' },
      1,
    );
    assertEquals(result.status, 'ok');
    assertMatch(result.id ?? '', /^local-ticket-/);
  }, []));

Deno.test('console balance nudges omit the group, amount and token', () =>
  checkLocalProvider('monthly-reminders', 'local_balance_nudge_simulated', async () => {
    const { sendBalanceNudgePush } = await import('../functions/monthly-reminders/index.ts');
    const sent = await sendBalanceNudgePush(['fixture-token'], {
      title: 'Private group',
      body: 'You owe 12 in Private group',
      data: { group_id: 'fixture' },
    });
    assertEquals(sent, true);
  }, []));
