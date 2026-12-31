/**
 * Budget alert delivery primitive (#828). Not called by any function yet.
 *
 * For one recipient: check the budget alert flag, the delivery switch and the
 * expense notification gate; list qualifying installations; then for each
 * installation independently re-check those gates, reserve, run the final
 * per-installation check, sign a fresh hint and send one push. A failure on
 * one installation never affects another.
 *
 * Never uses the expense outbox or the expense formatter.
 */
import {
  BUDGET_ALERT_EVENT_TYPE,
  BUDGET_ALERT_HINT_SECRET_BYTES,
  BUDGET_ALERT_HINT_TTL_SECONDS,
  BUDGET_ALERT_TOKEN_BYTES,
  budgetAlertSigMessage,
  encodeBase64Url,
} from '../../../shared/budgetAlertHint.ts';

export type IosDeliveryMode = 'off' | 'silent' | 'nse_filtered';

export interface BudgetAlertRuntimeConfig {
  delivery_enabled: boolean;
  ios_delivery_mode: IosDeliveryMode;
}

export interface BudgetAlertDestination {
  binding_id: string;
  binding_ref: string;
  hint_secret: Uint8Array;
  push_token: string;
  platform: 'ios' | 'android';
  alert_contract: number;
}

/** The only fields a budget alert payload may carry. */
export interface BudgetAlertHintData {
  event_type: typeof BUDGET_ALERT_EVENT_TYPE;
  nonce: string;
  exp: string;
  sig: string;
}

export type BudgetAlertPushMessage =
  | { to: string; data: BudgetAlertHintData; priority: 'high'; ttl: number }
  | { to: string; data: BudgetAlertHintData; _contentAvailable: true; priority: 'normal'; ttl: number };

export type BudgetAlertSendResult =
  | { status: 'ok'; ticketId: string | null }
  | { status: 'device_not_registered' }
  | { status: 'error' };

export interface BudgetAlertDeliveryDeps {
  /** The budget alert feature flag for the recipient. Fail closed. */
  budgetAlertsEnabled(userId: string): Promise<boolean>;
  /** The existing expense notification gate for the recipient. Fail closed. */
  expenseNotificationsEnabled(userId: string): Promise<boolean>;
  /** Reads the delivery switch on every call; null or a throw means skip. */
  readRuntimeConfig(): Promise<BudgetAlertRuntimeConfig | null>;
  listDestinations(userId: string): Promise<BudgetAlertDestination[]>;
  currentDestination(bindingId: string, bindingRef: string): Promise<BudgetAlertDestination | null>;
  /** Reserves the one attempt for this installation; false means skip. */
  reserve(bindingId: string): Promise<boolean>;
  send(message: BudgetAlertPushMessage): Promise<BudgetAlertSendResult>;
  /** Ends the binding and deactivates the address after DeviceNotRegistered. */
  handleDeviceNotRegistered(pushToken: string): Promise<void>;
  nowSeconds(): number;
  randomBytes(length: number): Uint8Array;
}

export type BudgetAlertSkipReason =
  | 'flag_off'
  | 'delivery_off'
  | 'expense_gate_off'
  | 'config_unavailable'
  | 'lookup_failed';

export interface BudgetAlertDeliveryResult {
  sent: number;
  skipped: number;
  skipReason: BudgetAlertSkipReason | null;
}

const HEX_BYTEA = /^\\x[0-9a-fA-F]{64}$/;

/** Strict parse of a 32-byte `bytea` as returned by PostgREST (`\x` + hex). */
export function parseHintSecretBytea(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || !HEX_BYTEA.test(value)) return null;
  const out = new Uint8Array(BUDGET_ALERT_HINT_SECRET_BYTES);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(value.slice(2 + i * 2, 4 + i * 2), 16);
  }
  return out;
}

/** Standard base64 of a hint secret, as returned to the phone at bind. */
export function hintSecretToBase64(secret: Uint8Array): string {
  let binary = '';
  for (const byte of secret) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** First 16 bytes of HMAC-SHA256 over the hint message, unpadded base64url. */
export async function signBudgetAlertHint(
  hintSecret: Uint8Array,
  nonce: string,
  exp: number,
): Promise<string> {
  if (hintSecret.length !== BUDGET_ALERT_HINT_SECRET_BYTES) throw new Error('invalid hint secret');
  const key = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(hintSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new Uint8Array(budgetAlertSigMessage(nonce, exp))),
  );
  return encodeBase64Url(mac.subarray(0, 16));
}

/** A fresh hint: random nonce, exp = now + 3600, and its signature. */
export async function createBudgetAlertHint(
  hintSecret: Uint8Array,
  nowSeconds: number,
  randomBytes: (length: number) => Uint8Array,
): Promise<BudgetAlertHintData> {
  const nonceBytes = randomBytes(BUDGET_ALERT_TOKEN_BYTES);
  if (nonceBytes.length !== BUDGET_ALERT_TOKEN_BYTES) throw new Error('invalid nonce');
  const nonce = encodeBase64Url(nonceBytes);
  const exp = nowSeconds + BUDGET_ALERT_HINT_TTL_SECONDS;
  const sig = await signBudgetAlertHint(hintSecret, nonce, exp);
  return { event_type: BUDGET_ALERT_EVENT_TYPE, nonce, exp: String(exp), sig };
}

/**
 * Platform payload. Android: data-only, high priority. iOS: silent push only
 * (no title, body or sound). Returns null when this installation must be
 * skipped: iOS mode off, or the extension-filtered path, which needs a
 * contract-2 build and is not part of this release.
 */
export function buildBudgetAlertPushMessage(
  destination: Pick<BudgetAlertDestination, 'push_token' | 'platform' | 'alert_contract'>,
  data: BudgetAlertHintData,
  iosMode: IosDeliveryMode,
): BudgetAlertPushMessage | null {
  const hint: BudgetAlertHintData = {
    event_type: data.event_type,
    nonce: data.nonce,
    exp: data.exp,
    sig: data.sig,
  };
  if (destination.platform === 'android') {
    return { to: destination.push_token, data: hint, priority: 'high', ttl: BUDGET_ALERT_HINT_TTL_SECONDS };
  }
  if (destination.platform !== 'ios') return null;
  if (iosMode === 'silent' || (iosMode === 'nse_filtered' && destination.alert_contract < 2)) {
    return {
      to: destination.push_token,
      data: hint,
      _contentAvailable: true,
      priority: 'normal',
      ttl: BUDGET_ALERT_HINT_TTL_SECONDS,
    };
  }
  return null;
}

const IOS_MODES: readonly string[] = ['off', 'silent', 'nse_filtered'];

async function safeBool(check: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await check()) === true;
  } catch {
    return false;
  }
}

type GateResult = { ok: true; config: BudgetAlertRuntimeConfig } | { ok: false; reason: BudgetAlertSkipReason };

async function checkGates(userId: string, deps: BudgetAlertDeliveryDeps): Promise<GateResult> {
  if (!await safeBool(() => deps.budgetAlertsEnabled(userId))) return { ok: false, reason: 'flag_off' };
  let config: BudgetAlertRuntimeConfig | null;
  try {
    config = await deps.readRuntimeConfig();
  } catch {
    return { ok: false, reason: 'config_unavailable' };
  }
  if (!config || !IOS_MODES.includes(config.ios_delivery_mode)) {
    return { ok: false, reason: 'config_unavailable' };
  }
  if (config.delivery_enabled !== true) return { ok: false, reason: 'delivery_off' };
  if (!await safeBool(() => deps.expenseNotificationsEnabled(userId))) {
    return { ok: false, reason: 'expense_gate_off' };
  }
  return { ok: true, config };
}

/** Sends one budget alert to every qualifying installation of one account. */
export async function deliverBudgetAlert(
  userId: string,
  deps: BudgetAlertDeliveryDeps,
): Promise<BudgetAlertDeliveryResult> {
  const first = await checkGates(userId, deps);
  if (!first.ok) return { sent: 0, skipped: 0, skipReason: first.reason };

  let destinations: BudgetAlertDestination[];
  try {
    destinations = (await deps.listDestinations(userId)).slice(0, 20);
  } catch {
    return { sent: 0, skipped: 0, skipReason: 'lookup_failed' };
  }

  let sent = 0;
  let skipped = 0;
  for (const destination of destinations) {
    try {
      const gates = await checkGates(userId, deps);
      if (!gates.ok) {
        skipped += 1;
        continue;
      }
      if (!await deps.reserve(destination.binding_id)) {
        skipped += 1;
        continue;
      }
      // Final check: nothing but signing runs between this and the handoff.
      const current = await deps.currentDestination(destination.binding_id, destination.binding_ref);
      if (!current || current.binding_id !== destination.binding_id) {
        skipped += 1;
        continue;
      }
      const hint = await createBudgetAlertHint(current.hint_secret, deps.nowSeconds(), deps.randomBytes);
      const message = buildBudgetAlertPushMessage(current, hint, gates.config.ios_delivery_mode);
      if (!message) {
        skipped += 1;
        continue;
      }
      const result = await deps.send(message);
      if (result.status === 'ok') {
        sent += 1;
        continue;
      }
      skipped += 1;
      if (result.status === 'device_not_registered') {
        try {
          await deps.handleDeviceNotRegistered(current.push_token);
        } catch {
          // The binding still ends by the address check or the confirmation window.
        }
      }
    } catch {
      skipped += 1;
    }
  }
  return { sent, skipped, skipReason: null };
}

// ---------------------------------------------------------------------------
// Database adapters (service role)
// ---------------------------------------------------------------------------

interface RpcResult {
  data: unknown;
  error: unknown;
}

/** The subset of a service-role Supabase client these adapters use. */
export interface BudgetAlertAdminClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: unknown): { maybeSingle(): PromiseLike<RpcResult> };
    };
    update(values: Record<string, unknown>): {
      eq(column: string, value: unknown): PromiseLike<{ error: unknown }>;
    };
  };
}

function toDestination(row: unknown): BudgetAlertDestination | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  const secret = parseHintSecretBytea(r.hint_secret);
  if (
    !secret ||
    typeof r.binding_id !== 'string' ||
    typeof r.binding_ref !== 'string' ||
    typeof r.push_token !== 'string' ||
    (r.platform !== 'ios' && r.platform !== 'android') ||
    typeof r.alert_contract !== 'number'
  ) {
    return null;
  }
  return {
    binding_id: r.binding_id,
    binding_ref: r.binding_ref,
    hint_secret: secret,
    push_token: r.push_token,
    platform: r.platform,
    alert_contract: r.alert_contract,
  };
}

export function createBudgetAlertStore(admin: BudgetAlertAdminClient): Pick<
  BudgetAlertDeliveryDeps,
  'readRuntimeConfig' | 'listDestinations' | 'currentDestination' | 'handleDeviceNotRegistered'
> {
  return {
    async readRuntimeConfig() {
      const { data, error } = await admin
        .from('budget_alert_runtime_config')
        .select('delivery_enabled, ios_delivery_mode')
        .eq('singleton', true)
        .maybeSingle();
      if (error || !data || typeof data !== 'object') return null;
      const row = data as Record<string, unknown>;
      if (typeof row.delivery_enabled !== 'boolean') return null;
      if (row.ios_delivery_mode !== 'off' && row.ios_delivery_mode !== 'silent' && row.ios_delivery_mode !== 'nse_filtered') {
        return null;
      }
      return { delivery_enabled: row.delivery_enabled, ios_delivery_mode: row.ios_delivery_mode };
    },
    async listDestinations(userId) {
      const { data, error } = await admin.rpc('budget_alert_destinations', { p_user_id: userId });
      if (error) throw new Error('destination lookup failed');
      if (!Array.isArray(data)) return [];
      return data.map(toDestination).filter((d): d is BudgetAlertDestination => d !== null);
    },
    async currentDestination(bindingId, bindingRef) {
      const { data, error } = await admin.rpc('budget_alert_destination_current', {
        p_binding_id: bindingId,
        p_binding_ref: bindingRef,
      });
      if (error || !Array.isArray(data) || data.length !== 1) return null;
      return toDestination(data[0]);
    },
    async handleDeviceNotRegistered(pushToken) {
      // Revoke first so the binding records the precise reason; the
      // deactivation below would otherwise record address_changed.
      await admin.rpc('revoke_alert_installations_for_push_token', {
        p_push_token: pushToken,
        p_reason: 'device_not_registered',
      });
      await admin
        .from('push_tokens')
        .update({ active: false, last_error: 'DeviceNotRegistered' })
        .eq('expo_push_token', pushToken);
    },
  };
}
