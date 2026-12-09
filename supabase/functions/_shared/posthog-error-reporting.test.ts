import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import {
  buildPostHogErrorCapturePayload,
  reportPostHogServerError,
} from './posthog-error-reporting.ts';

Deno.test('PostHog server error reporter is a no-op without a project token', () => {
  let fetchCalls = 0;
  reportPostHogServerError({
    function: 'transactions',
    operation: 'create',
    userId: 'authenticated-user-id',
    httpStatus: 500,
    projectToken: '  ',
    fetchImpl: () => {
      fetchCalls += 1;
      return Promise.resolve(new Response('{}'));
    },
  });
  assertEquals(fetchCalls, 0);
});

Deno.test('PostHog capture payload contains only allow-listed non-PII fields', () => {
  const payload = buildPostHogErrorCapturePayload({
    function: 'settlements',
    operation: 'settle_edit',
    userId: 'authenticated-user-id',
    errorCode: '23503',
    httpStatus: 500,
    // Runtime extras are ignored even if a caller circumvents the TS type.
    email: 'person@example.com',
    name: 'Person Name',
    amount: 123.45,
    group_id: 'private-group',
    transaction_id: 'private-transaction',
    error: 'notes contain private text',
    appVersion: 'person@example.com',
  } as never, 'project-token', '2.78.1');

  assertEquals(payload, {
    api_key: 'project-token',
    distinct_id: 'authenticated-user-id',
    event: 'expense_server_error',
    properties: {
      function: 'settlements',
      operation: 'settle_edit',
      error_code: '23503',
      http_status: 500,
      app_version: '2.78.1',
      $lib: 'sharedmoney-edge',
    },
  });
  assertEquals(Object.keys(payload!.properties).sort(), [
    '$lib',
    'app_version',
    'error_code',
    'function',
    'http_status',
    'operation',
  ]);
  assertEquals(payload!.distinct_id, 'authenticated-user-id');
});

Deno.test('error code sanitizer permits uppercase identifiers and SQLSTATE only', () => {
  const safe = buildPostHogErrorCapturePayload({
    function: 'transactions',
    operation: 'delete',
    userId: 'authenticated-user-id',
    errorCode: 'INTERNAL_ERROR',
    httpStatus: 500,
  }, 'project-token');
  assertEquals(safe?.properties.error_code, 'INTERNAL_ERROR');

  const sqlState = buildPostHogErrorCapturePayload({
    function: 'transactions',
    operation: 'delete',
    userId: 'authenticated-user-id',
    errorCode: '23505',
    httpStatus: 500,
  }, 'project-token');
  assertEquals(sqlState?.properties.error_code, '23505');

  const unsafe = buildPostHogErrorCapturePayload({
    function: 'transactions',
    operation: 'delete',
    userId: 'authenticated-user-id',
    errorCode: 'person@example.com notes=private',
    httpStatus: 500,
  }, 'project-token');
  assertEquals(unsafe?.properties.error_code, undefined);
});

Deno.test('reporter sends only the authenticated user as distinct_id', async () => {
  let captured: Record<string, unknown> | undefined;
  let complete!: () => void;
  const sent = new Promise<void>((resolve) => {
    complete = resolve;
  });

  reportPostHogServerError({
    function: 'transactions',
    operation: 'delete',
    userId: 'auth-user-only',
    httpStatus: 500,
    projectToken: 'project-token',
    host: 'https://posthog.example/',
    fetchImpl: (url, init) => {
      assertEquals(url, 'https://posthog.example/capture/');
      captured = JSON.parse(String(init?.body));
      complete();
      return Promise.resolve(new Response('{}'));
    },
  });

  await sent;
  assertEquals(captured?.distinct_id, 'auth-user-only');
  assertEquals(Object.keys(captured ?? {}).sort(), [
    'api_key',
    'distinct_id',
    'event',
    'properties',
  ]);
});

Deno.test('reporter skips expected validation, permission, and not-found 4xx responses', () => {
  let fetchCalls = 0;
  for (const httpStatus of [400, 403, 404]) {
    reportPostHogServerError({
      function: 'settlements',
      operation: 'settle_delete',
      userId: 'auth-user',
      httpStatus,
      projectToken: 'project-token',
      fetchImpl: () => {
        fetchCalls += 1;
        return Promise.resolve(new Response('{}'));
      },
    });
  }
  assertEquals(fetchCalls, 0);
});

Deno.test('reporter swallows fetch failures', async () => {
  let complete!: () => void;
  const settled = new Promise<void>((resolve) => {
    complete = resolve;
  });
  reportPostHogServerError({
    function: 'settlements',
    operation: 'settle_delete',
    userId: 'auth-user',
    httpStatus: 500,
    projectToken: 'project-token',
    fetchImpl: () => {
      complete();
      return Promise.reject(new Error('private fetch details'));
    },
  });
  await settled;
});

Deno.test('reporter bounds the request with an abort timeout and swallows it', async () => {
  let timeoutObserved!: () => void;
  const timedOut = new Promise<void>((resolve) => {
    timeoutObserved = resolve;
  });

  reportPostHogServerError({
    function: 'transactions',
    operation: 'edit',
    userId: 'auth-user',
    httpStatus: 500,
    projectToken: 'project-token',
    timeoutMs: 5,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      assert(signal instanceof AbortSignal);
      signal.addEventListener('abort', () => {
        timeoutObserved();
        reject(new Error('request timed out'));
      }, { once: true });
    }),
  });

  await timedOut;
});
