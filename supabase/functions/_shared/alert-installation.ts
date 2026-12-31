/**
 * Budget alert installation binding (#828): request validation for the
 * `alert_installation` action on /notifications, outcome mapping, and the
 * budget-only step that push registration runs for older app versions.
 */
import { isValidExpoPushToken } from './notification-contract.ts';
import { parseAppVersion } from './last-seen-app.ts';
import { hintSecretToBase64, parseHintSecretBytea } from './budget-alert-delivery.ts';
import { isValidUUID } from './validation.ts';

/**
 * Lowest app version that ships budget alert contract 1. Push registration
 * from anything below it, or without a parseable version, ends the live
 * binding on that address. Kept above every released version until the
 * first binding client ships, so the step stays fail closed.
 */
export const BUDGET_ALERT_MIN_APP_VERSION = '999.0.0';

export const ALERT_CONTRACT_MIN = 1;
export const ALERT_CONTRACT_MAX = 2;

/** 32 random bytes as unpadded base64url. */
const INSTALLATION_KEY = /^[A-Za-z0-9_-]{43}$/;

export interface AlertInstallationRequest {
  installationId: string;
  installationKey: string;
  seq: number;
  pushToken: string;
  platform: 'ios' | 'android';
  alertContract: number;
}

export function parseAlertInstallationRequest(payload: Record<string, unknown>): AlertInstallationRequest | null {
  const installationId = payload.installation_id;
  const installationKey = payload.installation_key;
  const seq = payload.seq;
  const pushToken = typeof payload.push_token === 'string' ? payload.push_token.trim() : '';
  const platform = payload.platform;
  const alertContract = payload.alert_contract;
  if (typeof installationId !== 'string' || !isValidUUID(installationId)) return null;
  if (typeof installationKey !== 'string' || !INSTALLATION_KEY.test(installationKey)) return null;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) return null;
  if (!isValidExpoPushToken(pushToken)) return null;
  if (platform !== 'ios' && platform !== 'android') return null;
  if (
    typeof alertContract !== 'number' || !Number.isInteger(alertContract) ||
    alertContract < ALERT_CONTRACT_MIN || alertContract > ALERT_CONTRACT_MAX
  ) {
    return null;
  }
  return { installationId, installationKey, seq, pushToken, platform, alertContract };
}

export type AlertInstallationResult =
  | { status: 200; body: { status: 'bound' | 'confirmed'; hint_secret: string } }
  | { status: 400 | 403 | 409; message: string; code: string };

/** Maps one `bind_alert_installation` result row to the HTTP answer. */
export function mapBindOutcome(row: unknown): AlertInstallationResult {
  const outcome = row && typeof row === 'object' ? (row as Record<string, unknown>).outcome : null;
  if (outcome === 'bound' || outcome === 'confirmed') {
    const secret = parseHintSecretBytea((row as Record<string, unknown>).hint_secret);
    if (!secret) throw new Error('bind returned no secret');
    return { status: 200, body: { status: outcome, hint_secret: hintSecretToBase64(secret) } };
  }
  switch (outcome) {
    case 'key_mismatch':
      return { status: 409, message: 'Installation key does not match', code: 'ALERT_INSTALLATION_KEY_MISMATCH' };
    case 'stale_seq':
      return { status: 409, message: 'Installation request is out of date', code: 'ALERT_INSTALLATION_STALE' };
    case 'refused':
    case 'conflict':
      return { status: 403, message: 'Installation cannot be bound', code: 'ALERT_INSTALLATION_REFUSED' };
    case 'invalid':
      return { status: 400, message: 'Invalid installation request', code: 'VALIDATION_ERROR' };
    default:
      throw new Error('unexpected bind outcome');
  }
}

function versionParts(version: string): [number, number, number] {
  const [major, minor, patch] = version.split('.').map((part) => Number.parseInt(part, 10));
  return [major, minor, patch];
}

/** True when the registering build cannot hold a budget alert binding. */
export function isBelowBudgetAlertMinVersion(
  rawVersion: string | null | undefined,
  minVersion: string = BUDGET_ALERT_MIN_APP_VERSION,
): boolean {
  const version = parseAppVersion(rawVersion);
  if (!version) return true;
  const a = versionParts(version);
  const b = versionParts(minVersion);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

interface RevokeRpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ error: unknown }>;
}

/**
 * Budget-only step after a successful push registration. Never throws and
 * never touches the registration or its response.
 */
export async function revokeBindingForOldAppVersion(
  admin: RevokeRpcClient,
  pushToken: string,
  rawVersion: string | null | undefined,
  minVersion: string = BUDGET_ALERT_MIN_APP_VERSION,
): Promise<boolean> {
  try {
    if (!isBelowBudgetAlertMinVersion(rawVersion, minVersion)) return false;
    const { error } = await admin.rpc('revoke_alert_installations_for_push_token', {
      p_push_token: pushToken,
      p_reason: 'old_app_version',
    });
    return !error;
  } catch {
    return false;
  }
}
