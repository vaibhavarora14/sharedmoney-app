/**
 * Network calls for budget alert installation binding (#828).
 *
 * - Bind and confirm use the signed-in `/notifications` endpoint with the
 *   `throw` unauthorized policy, so a background bind never signs anyone out.
 * - Revoke uses the sessionless endpoint and works after sign-out.
 */

import type { BindRequest, BindResult, RevokeRequest } from "./budgetAlertInstallation";

export const BUDGET_ALERT_REVOKE_TIMEOUT_MS = 15_000;

type AuthenticatedFetch = (
  endpoint: string,
  options: RequestInit,
  unauthorizedPolicy: "throw",
) => Promise<Response>;

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function createBindRequester(fetchAuthenticated: AuthenticatedFetch) {
  return async (request: BindRequest): Promise<BindResult> => {
    let response: Response;
    try {
      response = await fetchAuthenticated(
        "/notifications",
        { method: "PUT", body: JSON.stringify({ action: "alert_installation", ...request }) },
        "throw",
      );
    } catch (error) {
      const metadata = (error ?? {}) as { status?: unknown; code?: unknown };
      return { ok: false, status: numberOrNull(metadata.status), code: stringOrNull(metadata.code) };
    }
    if (!response.ok) return { ok: false, status: response.status, code: null };
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    const body = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
    if (body.status !== "bound" && body.status !== "confirmed") {
      return { ok: false, status: response.status, code: null };
    }
    // The controller validates the secret strictly before storing it.
    return { ok: true, hintSecret: body.hint_secret };
  };
}

export function createRevokeRequester(input: {
  apiUrl: string | undefined;
  appVersion?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}) {
  return async (request: RevokeRequest): Promise<number> => {
    // No configured server behaves like being offline: the entry stays queued.
    if (!input.apiUrl) throw new Error("unavailable");
    const fetchImpl = input.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? BUDGET_ALERT_REVOKE_TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${input.apiUrl}/alert-installation-revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(input.appVersion ? { "X-App-Version": input.appVersion } : {}),
        },
        body: JSON.stringify({
          installation_id: request.installation_id,
          installation_key: request.installation_key,
          seq: request.seq,
        }),
        signal: controller.signal,
      });
      return response.status;
    } finally {
      clearTimeout(timer);
    }
  };
}
