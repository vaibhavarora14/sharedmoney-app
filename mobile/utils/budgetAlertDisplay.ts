/**
 * Budget alert display rules on the phone (#828).
 *
 * - `classifyBudgetPayload`: anything carrying a budget field (or an
 *   unparseable body) is treated as a budget alert; everything else passes
 *   through untouched.
 * - `verifyAndRecordRemote`: the remote verification rule against the native
 *   verification file, recording the nonce before anything is shown.
 * - `handleSilentBudgetPush`: iOS silent push task, verify then post a local
 *   notification.
 * - `decideBudgetPresentation`: foreground rule. Remote budget payloads are
 *   fully verified; locally posted budget notifications only re-check that a
 *   hint secret is still present.
 *
 * Every failure drops the alert silently.
 */

import { BUDGET_ALERT_EVENT_TYPE, verifyBudgetAlertHint } from "./budgetAlertHint";
import {
  BUDGET_ALERT_NOTIFICATION_PREFIX,
  BUDGET_ALERT_TEXT,
  BUDGET_ALERT_TITLE,
  type BudgetAlertNative,
  decodeHintSecret,
} from "./budgetAlertStore";

export type BudgetPayloadClass =
  | { kind: "not_budget" }
  | { kind: "unparseable" }
  | { kind: "budget"; fields: Record<string, unknown> };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hasBudgetField(value: Record<string, unknown>): boolean {
  return value.event_type === BUDGET_ALERT_EVENT_TYPE || "nonce" in value || "sig" in value || "exp" in value;
}

type Candidate = { kind: "object"; value: Record<string, unknown> } | { kind: "unparseable" } | null;

function parseJsonCandidate(value: unknown): Candidate {
  if (isObject(value)) return { kind: "object", value };
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const parsed = JSON.parse(value);
    return isObject(parsed) ? { kind: "object", value: parsed } : { kind: "unparseable" };
  } catch {
    return { kind: "unparseable" };
  }
}

/**
 * Finds budget fields in a push data object. Expo nests the sender's data in
 * `body` (Android data map, iOS userInfo) and the iOS task adds the same as
 * the `dataString` JSON string; the top-level map is checked last.
 */
export function classifyBudgetPayload(data: unknown): BudgetPayloadClass {
  if (!isObject(data)) return { kind: "not_budget" };
  for (const raw of [data.dataString, data.body]) {
    const candidate = parseJsonCandidate(raw);
    if (candidate === null) continue;
    // Same as the Android service: a body that is not a JSON object is never passed through.
    if (candidate.kind === "unparseable") return { kind: "unparseable" };
    if (hasBudgetField(candidate.value)) return { kind: "budget", fields: candidate.value };
  }
  if (hasBudgetField(data)) return { kind: "budget", fields: data };
  return { kind: "not_budget" };
}

/**
 * Runs the remote verification rule and records the nonce under the native
 * lock. Returns the accepted nonce and exp, or null to drop silently.
 */
export function verifyAndRecordRemote(
  fields: Record<string, unknown>,
  native: BudgetAlertNative | null,
  nowSeconds: number,
): { nonce: string; exp: number } | null {
  try {
    if (!native) return null;
    const state = native.readVerification();
    if (state.status !== "ok" || typeof state.hintSecret !== "string") return null;
    const secret = decodeHintSecret(state.hintSecret);
    if (!secret) return null;
    const result = verifyBudgetAlertHint(fields, { hintSecret: secret, seenNonces: state.seenNonces ?? {} }, nowSeconds);
    if (!result.accept) return null;
    // Rechecks the secret, replay and the 512 cap inside the native lock.
    if (native.recordNonce(state.hintSecret, result.nonce, result.exp, nowSeconds) !== "ok") return null;
    return { nonce: result.nonce, exp: result.exp };
  } catch {
    return null;
  }
}

export interface LocalBudgetNotification {
  identifier: string;
  title: string;
  body: string;
  data: { event_type: string; nonce: string; exp: string };
}

export interface SilentPushDeps {
  native: BudgetAlertNative | null;
  /** Milliseconds since the epoch. */
  now: () => number;
  randomUUID: () => string;
  post: (notification: LocalBudgetNotification) => Promise<void>;
}

export type SilentPushOutcome = "posted" | "ignored" | "dropped";

/** iOS silent push task: verify, record, re-check the secret, then post. */
export async function handleSilentBudgetPush(taskData: unknown, deps: SilentPushDeps): Promise<SilentPushOutcome> {
  if (!isObject(taskData) || "actionIdentifier" in taskData) return "ignored";
  const payload = classifyBudgetPayload(taskData.data);
  if (payload.kind === "not_budget") return "ignored";
  if (payload.kind === "unparseable") return "dropped";
  try {
    const accepted = verifyAndRecordRemote(payload.fields, deps.native, Math.floor(deps.now() / 1000));
    if (!accepted) return "dropped";
    // A sign-out between the check and the post suppresses the banner.
    if (deps.native?.hasHintSecret() !== true) return "dropped";
    await deps.post({
      identifier: `${BUDGET_ALERT_NOTIFICATION_PREFIX}${deps.randomUUID()}`,
      title: BUDGET_ALERT_TITLE,
      body: BUDGET_ALERT_TEXT,
      data: { event_type: BUDGET_ALERT_EVENT_TYPE, nonce: accepted.nonce, exp: String(accepted.exp) },
    });
    return "posted";
  } catch {
    return "dropped";
  }
}

export interface PresentableNotification {
  request?: {
    identifier?: unknown;
    content?: { data?: unknown } | null;
    trigger?: unknown;
  } | null;
}

function isRemoteTrigger(trigger: unknown): boolean {
  return isObject(trigger) && trigger.type === "push";
}

/**
 * Foreground presentation for budget notifications. Returns null for
 * anything that is not a budget notification (existing behavior applies),
 * otherwise whether to present it.
 */
export function decideBudgetPresentation(
  notification: PresentableNotification | null | undefined,
  deps: { native: BudgetAlertNative | null; now: () => number },
): boolean | null {
  const request = notification?.request;
  if (!request) return null;
  const data = request.content?.data;
  if (isRemoteTrigger(request.trigger)) {
    const payload = classifyBudgetPayload(data);
    if (payload.kind === "not_budget") return null;
    if (payload.kind === "unparseable") return false;
    return verifyAndRecordRemote(payload.fields, deps.native, Math.floor(deps.now() / 1000)) !== null;
  }
  const identifier = typeof request.identifier === "string" ? request.identifier : "";
  const isLocalBudget = identifier.startsWith(BUDGET_ALERT_NOTIFICATION_PREFIX) ||
    (isObject(data) && data.event_type === BUDGET_ALERT_EVENT_TYPE);
  if (!isLocalBudget) return null;
  // Already verified when posted: skip the nonce check, only confirm no sign-out since.
  try {
    return deps.native?.hasHintSecret() === true;
  } catch {
    return false;
  }
}
