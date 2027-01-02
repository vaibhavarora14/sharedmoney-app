import { scheduleBackgroundWork } from './background.ts';
import { VERSION_CONFIG } from './version-config.ts';

const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';
const CAPTURE_TIMEOUT_MS = 2_000;
const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SQLSTATE_CODE = /^(?=.*\d)[0-9A-Z]{5}$/;
const SAFE_APP_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export type PostHogErrorFunction = 'transactions' | 'settlements';
export type PostHogErrorOperation =
  | 'create'
  | 'edit'
  | 'delete'
  | 'settle_create'
  | 'settle_edit'
  | 'settle_delete';

export interface PostHogServerErrorInput {
  function: PostHogErrorFunction;
  operation: PostHogErrorOperation;
  userId?: string | null;
  errorCode?: unknown;
  httpStatus?: unknown;
  /** Injection points keep the helper testable without network access. */
  projectToken?: string;
  host?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface PostHogErrorCapturePayload {
  api_key: string;
  distinct_id: string;
  event: 'expense_server_error';
  properties: {
    function: PostHogErrorFunction;
    operation: PostHogErrorOperation;
    error_code?: string;
    http_status?: number;
    app_version?: string;
    $lib: 'sharedmoney-edge';
  };
}

/**
 * Build the strict server error event allow-list. Arbitrary input keys are
 * ignored so request data, database details, and error text can never become
 * PostHog properties.
 */
export function buildPostHogErrorCapturePayload(
  input: PostHogServerErrorInput,
  projectToken: string,
  appVersion?: string,
): PostHogErrorCapturePayload | null {
  if (!input.userId || !projectToken) return null;
  if (!['transactions', 'settlements'].includes(input.function)) return null;
  if (![
    'create',
    'edit',
    'delete',
    'settle_create',
    'settle_edit',
    'settle_delete',
  ].includes(input.operation)) return null;

  const properties: PostHogErrorCapturePayload['properties'] = {
    function: input.function,
    operation: input.operation,
    $lib: 'sharedmoney-edge',
  };

  const code = sanitizePostHogErrorCode(input.errorCode);
  if (code) properties.error_code = code;

  const status = sanitizeHttpStatus(input.httpStatus);
  if (status !== undefined) properties.http_status = status;

  const safeAppVersion = appVersion?.trim();
  if (safeAppVersion && SAFE_APP_VERSION.test(safeAppVersion)) {
    properties.app_version = safeAppVersion;
  }

  return {
    api_key: projectToken,
    distinct_id: input.userId,
    event: 'expense_server_error',
    properties,
  };
}

/**
 * Send telemetry only for unfixable server failures: HTTP 5xx responses,
 * including database writes that the endpoint exposes as 5xx. Expected 4xx
 * validation, permission, and not-found responses are excluded. The request
 * is backgrounded and bounded to two seconds; errors are swallowed so this
 * never changes or delays an API response. When POSTHOG_PROJECT_TOKEN is
 * unset or empty, this returns before scheduling work or calling fetch.
 */
export function reportPostHogServerError(input: PostHogServerErrorInput): void {
  try {
    const projectToken = (input.projectToken !== undefined
      ? input.projectToken
      : Deno.env.get('POSTHOG_PROJECT_TOKEN') ?? '').trim();
    const status = sanitizeHttpStatus(input.httpStatus);
    if (!projectToken || !input.userId || status === undefined || status < 500) {
      return;
    }

    const payload = buildPostHogErrorCapturePayload(
      input,
      projectToken,
      VERSION_CONFIG.LATEST_VERSION,
    );
    if (!payload) return;

    schedulePostHogCapture(payload, 'posthog-server-error', input);
  } catch {
    // Telemetry setup, fetch, and background scheduling must never affect the API.
  }
}

/**
 * Post one capture payload in the background, bounded to two seconds.
 * Delivery errors are swallowed.
 */
export function schedulePostHogCapture(
  payload: unknown,
  context: string,
  options: { host?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): void {
  const host = (options.host !== undefined
    ? options.host
    : Deno.env.get('POSTHOG_HOST')?.trim() || DEFAULT_POSTHOG_HOST).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = validTimeout(options.timeoutMs) ?? CAPTURE_TIMEOUT_MS;

  const work = fetchImpl(`${host}/capture/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  }).then(() => undefined).catch(() => undefined);

  scheduleBackgroundWork(work, context);
}

function sanitizePostHogErrorCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return SAFE_ERROR_CODE.test(trimmed) || SQLSTATE_CODE.test(trimmed)
    ? trimmed
    : undefined;
}

function sanitizeHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined;
}

function validTimeout(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(value, CAPTURE_TIMEOUT_MS)
    : undefined;
}
