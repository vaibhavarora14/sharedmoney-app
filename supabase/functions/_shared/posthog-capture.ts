/**
 * Minimal server-side PostHog capture for product events.
 *
 * Fail-silent by design: no token, a slow network or a bad response is
 * swallowed, and the request is bounded by a short timeout. Callers should
 * run it off the request path (scheduleBackgroundWork) and never await it on
 * a user-facing response.
 *
 * Properties must never carry amounts, names or free text.
 */

const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';
const CAPTURE_TIMEOUT_MS = 2_000;

export type PostHogPropertyValue = string | number | boolean;

export interface CapturePostHogEventInput {
  event: string;
  distinctId: string;
  properties?: Record<string, PostHogPropertyValue>;
  /** Injection points keep the helper testable without network access. */
  projectToken?: string;
  host?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export type CapturePostHogEvent = (input: CapturePostHogEventInput) => Promise<void>;

export async function capturePostHogEvent({
  event,
  distinctId,
  properties = {},
  projectToken = Deno.env.get('POSTHOG_PROJECT_TOKEN')?.trim() ?? '',
  host = Deno.env.get('POSTHOG_HOST')?.trim() || DEFAULT_POSTHOG_HOST,
  fetchImpl = fetch,
  timeoutMs = CAPTURE_TIMEOUT_MS,
}: CapturePostHogEventInput): Promise<void> {
  if (!event || !distinctId || !projectToken) return;
  try {
    await fetchImpl(`${host.replace(/\/$/, '')}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: projectToken,
        distinct_id: distinctId,
        event,
        properties: { ...properties, $lib: 'sharedmoney-edge' },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // Analytics must never affect the request.
  }
}
