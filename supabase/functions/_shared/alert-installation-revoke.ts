/**
 * Sessionless budget alert installation revoke (#828).
 *
 * POST { installation_id, installation_key, seq } with no session. Unbinds
 * the whole installation when the key matches. Answers the same whether or
 * not the installation exists or the key matches. Rate limits: the salted
 * per-IP counter first, then a per-installation counter that only matching
 * keys use up. Available regardless of feature flags or the delivery switch.
 *
 * Pure module: no env reads at load and no Response objects. index.ts wires
 * env and the service client. Never log the installation ID, key or raw IP.
 */
import { extractClientIp, hashRequestIp } from './client-ip.ts';
import { isValidUUID, validateBodySize } from './validation.ts';

export const ALERT_REVOKE_IP_SALT_ENV = 'BUDGET_ALERT_REVOKE_IP_SALT';
export const ALERT_REVOKE_IP_SALT_MIN_LENGTH = 16;
export const ALERT_REVOKE_MAX_PER_IP = 30;
export const ALERT_REVOKE_MAX_PER_INSTALLATION = 10;
export const ALERT_REVOKE_WINDOW_SECONDS = 3600;
const ALERT_REVOKE_MAX_BODY_BYTES = 4 * 1024;
const INSTALLATION_KEY = /^[A-Za-z0-9_-]{43}$/;

export type AlertRevokeRpcResult = 'ok' | 'ip_limited' | 'installation_limited' | 'invalid';

export interface AlertRevokeRpcInput {
  installationId: string;
  installationKey: string;
  seq: number;
  ipHash: string;
  maxPerIp: number;
  maxPerInstallation: number;
  windowSeconds: number;
}

export interface AlertRevokeDeps {
  env: { get(name: string): string | undefined };
  revoke(input: AlertRevokeRpcInput): Promise<AlertRevokeRpcResult>;
}

export type AlertRevokeOutcome =
  | { ok: true; status: 200 }
  | { ok: false; status: 400 | 405 | 429 | 503; code: string; message: string };

export function parseAlertRevokeRpcResult(value: unknown): AlertRevokeRpcResult {
  if (value === 'ok' || value === 'ip_limited' || value === 'installation_limited' || value === 'invalid') {
    return value;
  }
  throw new Error('unexpected revoke result');
}

const INVALID: AlertRevokeOutcome = {
  ok: false,
  status: 400,
  code: 'VALIDATION_ERROR',
  message: 'Invalid revoke request',
};

export async function handleAlertInstallationRevoke(
  req: Request,
  deps: AlertRevokeDeps,
): Promise<AlertRevokeOutcome> {
  if (req.method !== 'POST') {
    return { ok: false, status: 405, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' };
  }

  const salt = deps.env.get(ALERT_REVOKE_IP_SALT_ENV)?.trim() ?? '';
  if (salt.length < ALERT_REVOKE_IP_SALT_MIN_LENGTH) {
    return { ok: false, status: 503, code: 'ALERT_REVOKE_UNAVAILABLE', message: 'Revoke is unavailable' };
  }

  const raw = await req.text().catch(() => null);
  if (raw === null || !validateBodySize(raw, ALERT_REVOKE_MAX_BODY_BYTES).valid) return INVALID;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return INVALID;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return INVALID;
  const { installation_id: installationId, installation_key: installationKey, seq } = body as Record<
    string,
    unknown
  >;
  if (
    typeof installationId !== 'string' || !isValidUUID(installationId) ||
    typeof installationKey !== 'string' || !INSTALLATION_KEY.test(installationKey) ||
    typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1
  ) {
    return INVALID;
  }

  const ipHash = await hashRequestIp(extractClientIp(req) ?? 'unknown', salt);
  const result = await deps.revoke({
    installationId,
    installationKey,
    seq,
    ipHash,
    maxPerIp: ALERT_REVOKE_MAX_PER_IP,
    maxPerInstallation: ALERT_REVOKE_MAX_PER_INSTALLATION,
    windowSeconds: ALERT_REVOKE_WINDOW_SECONDS,
  });

  switch (result) {
    case 'ok':
      return { ok: true, status: 200 };
    case 'ip_limited':
    case 'installation_limited':
      return { ok: false, status: 429, code: 'ALERT_REVOKE_RATE_LIMITED', message: 'Too many requests' };
    default:
      return INVALID;
  }
}
