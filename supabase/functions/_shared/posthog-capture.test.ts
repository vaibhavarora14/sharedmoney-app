import { assertEquals } from 'jsr:@std/assert@1';
import { capturePostHogEvent } from './posthog-capture.ts';

Deno.test('capture posts the event with only the given properties', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return Promise.resolve(new Response('{}'));
  }) as unknown as typeof fetch;
  await capturePostHogEvent({
    event: 'group_budget_alert_sent',
    distinctId: 'user-1',
    properties: { threshold: 80 },
    projectToken: 'phc_test',
    host: 'https://posthog.test/',
    fetchImpl,
  });
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url, 'https://posthog.test/capture/');
  assertEquals(calls[0].body, {
    api_key: 'phc_test',
    distinct_id: 'user-1',
    event: 'group_budget_alert_sent',
    properties: { threshold: 80, $lib: 'sharedmoney-edge' },
  });
});

Deno.test('capture is skipped without a token and never throws', async () => {
  let calls = 0;
  const failing = (() => {
    calls += 1;
    return Promise.reject(new Error('offline'));
  }) as unknown as typeof fetch;
  await capturePostHogEvent({ event: 'e', distinctId: 'u', projectToken: '', fetchImpl: failing });
  assertEquals(calls, 0);
  await capturePostHogEvent({ event: 'e', distinctId: 'u', projectToken: 'phc_test', fetchImpl: failing });
  assertEquals(calls, 1);
});
