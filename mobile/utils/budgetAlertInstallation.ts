/**
 * Budget alert installation binding on the phone (#828).
 *
 * - Local wipes are synchronous and run before any await.
 * - Bind, confirm and revoke calls run one at a time.
 * - A bind response writes `hint_secret` only when the epoch, the request
 *   sequence and the active account still match what the request captured.
 * - Revokes persist in the identity file until the server confirms them.
 *
 * Platform pieces (native module, network, randomness, clock) are injected so
 * the rules are testable without a device.
 */

import {
  type BudgetAlertIdentity,
  type BudgetAlertNative,
  createIdentity,
  decodeHintSecret,
  enqueueRevoke,
  type IdentityCarry,
  type IdentityRead,
  parseIdentity,
  type PendingRevoke,
  revokeBackoffMs,
  serializeIdentity,
} from "./budgetAlertStore";

export const BUDGET_ALERT_CONFIRM_INTERVAL_MS = 12 * 60 * 60 * 1000;
export const BUDGET_ALERT_CONTRACT = 1;

export interface BindRequest {
  installation_id: string;
  installation_key: string;
  seq: number;
  push_token: string;
  platform: "ios" | "android";
  alert_contract: number;
}

export type BindResult =
  | { ok: true; hintSecret: unknown }
  /** `status` is null for a network failure. */
  | { ok: false; status: number | null; code: string | null };

export interface RevokeRequest {
  installation_id: string;
  installation_key: string;
  seq: number;
}

export interface BudgetAlertInstallationDeps {
  native: BudgetAlertNative | null;
  bind: (request: BindRequest) => Promise<BindResult>;
  /** Resolves to the HTTP status; rejects on a network failure. */
  revoke: (request: RevokeRequest) => Promise<number>;
  randomUUID: () => string;
  randomBytes: (count: number) => Uint8Array;
  /** Milliseconds since the epoch. */
  now: () => number;
  platform: "ios" | "android";
  alertContract?: number;
  /** Stage name only; never details. */
  onError?: (stage: string) => void;
}

export type PushRegistrationSource = "launch" | "rotation";

export interface BudgetAlertInstallationController {
  /** Call first in every auth state update, before anything else. */
  handleSessionChange(nextUserId: string | null, options?: { guest?: boolean }): void;
  /** Call at the start of every sign-out path, before any await. */
  wipeForSignOut(): void;
  /** Call after the existing push registration succeeds. */
  onPushRegistered(token: string, source: PushRegistrationSource): Promise<void>;
  /** Push turned off in the app, or OS permission denied at sync. */
  onPushDisabled(): void;
  /** App returned to the foreground. */
  onForeground(): Promise<void>;
  /** Resolves when queued calls have finished (tests). */
  whenIdle(): Promise<void>;
}

const KEY_MISMATCH = "ALERT_INSTALLATION_KEY_MISMATCH";
const STALE = "ALERT_INSTALLATION_STALE";

function isBackoffStatus(status: number | null): boolean {
  return status === null || status === 404 || status === 429 || status >= 500;
}

function carryOf(read: IdentityRead): IdentityCarry | null {
  if (read.status === "ok") {
    return {
      bound_account_marker: read.identity.bound_account_marker,
      local_session_epoch: read.identity.local_session_epoch,
      pending_revokes: read.identity.pending_revokes,
    };
  }
  if (read.status === "missing") return read.carry;
  return null;
}

export function createBudgetAlertInstallationController(
  deps: BudgetAlertInstallationDeps,
): BudgetAlertInstallationController {
  const alertContract = deps.alertContract ?? BUDGET_ALERT_CONTRACT;
  let activeUserId: string | null = null;
  let activeIsGuest = false;
  let pushToken: string | null = null;
  let restoreChecked = false;
  let flushedThisProcess = false;
  let latestBind: { epoch: number; seq: number } | null = null;
  let chain: Promise<void> = Promise.resolve();

  const report = (stage: string) => {
    try {
      deps.onError?.(stage);
    } catch {
      // Reporting never changes the outcome.
    }
  };

  function enqueue(stage: string, task: () => Promise<void>): Promise<void> {
    const run = chain.then(task).catch(() => report(stage));
    chain = run;
    return run;
  }

  function safeWipe(native: BudgetAlertNative): void {
    try {
      native.wipe();
    } catch {
      report("wipe");
    }
  }

  function writeIdentity(native: BudgetAlertNative, identity: BudgetAlertIdentity): void {
    if (!native.writeIdentity(serializeIdentity(identity))) throw new Error("identity write failed");
  }

  function writeCarry(native: BudgetAlertNative, carry: IdentityCarry): void {
    if (!native.writeIdentity(JSON.stringify(carry))) throw new Error("identity write failed");
  }

  /** Reads the identity, creating one when missing. Unreadable means wipe and start over. */
  function readOrCreateIdentity(native: BudgetAlertNative): BudgetAlertIdentity {
    const read = parseIdentity(native.readIdentity());
    if (read.status === "ok") return read.identity;
    let carry: IdentityCarry;
    if (read.status === "unreadable") {
      safeWipe(native);
      carry = { bound_account_marker: null, local_session_epoch: native.currentEpoch(), pending_revokes: [] };
    } else {
      carry = read.carry;
    }
    const identity = createIdentity(deps, carry);
    writeIdentity(native, identity);
    return identity;
  }

  /** Reserves the next sequence number and queues a revoke for the whole installation. */
  function withQueuedRevoke(identity: BudgetAlertIdentity): BudgetAlertIdentity {
    const seq = identity.next_seq;
    const entry: PendingRevoke = {
      installation_id: identity.installation_id,
      installation_key: identity.installation_key,
      seq,
      marker: identity.bound_account_marker,
      attempts: 0,
      next_attempt_at: 0,
      queued_at: deps.now(),
    };
    return { ...identity, next_seq: seq + 1, pending_revokes: enqueueRevoke(identity.pending_revokes, entry) };
  }

  /** Wipes and, when an account is bound, queues a revoke. Synchronous. */
  function wipeAndQueueRevoke(native: BudgetAlertNative): void {
    safeWipe(native);
    try {
      const read = parseIdentity(native.readIdentity());
      if (read.status === "ok" && read.identity.bound_account_marker !== null) {
        writeIdentity(native, withQueuedRevoke(read.identity));
      }
    } catch {
      report("queue-revoke");
    }
  }

  function kickFlush(): void {
    const ignoreBackoff = !flushedThisProcess;
    void enqueue("flush", () => flushRevokes(ignoreBackoff));
  }

  function applyRevokeOutcome(native: BudgetAlertNative, entry: PendingRevoke, status: number | null): void {
    const read = parseIdentity(native.readIdentity());
    const carry = carryOf(read);
    if (!carry) return;
    const pending = carry.pending_revokes;
    const index = pending.findIndex((item) => item.installation_id === entry.installation_id);
    // A newer revoke for the same installation queued meanwhile stays queued.
    const sameOrOlder = index >= 0 && pending[index].seq <= entry.seq;
    let nextPending = pending;
    let marker = carry.bound_account_marker;

    if (status !== null && status >= 200 && status < 300) {
      if (sameOrOlder) nextPending = pending.filter((_, i) => i !== index);
      // Only a revoke queued for the same account clears the marker.
      if (marker !== null && marker === entry.marker) marker = null;
      // The server no longer holds this installation's binding, so its secret is stale.
      if (read.status === "ok" && read.identity.installation_id === entry.installation_id && native.hasHintSecret()) {
        safeWipe(native);
      }
    } else if (isBackoffStatus(status)) {
      if (index >= 0) {
        const attempts = pending[index].attempts + 1;
        nextPending = pending.map((item, i) =>
          i === index ? { ...item, attempts, next_attempt_at: deps.now() + revokeBackoffMs(attempts) } : item
        );
      }
    } else if (sameOrOlder) {
      nextPending = pending.filter((_, i) => i !== index);
    }

    if (read.status === "ok") {
      writeIdentity(native, { ...read.identity, bound_account_marker: marker, pending_revokes: nextPending });
    } else {
      writeCarry(native, { ...carry, bound_account_marker: marker, pending_revokes: nextPending });
    }
  }

  async function flushRevokes(ignoreBackoff: boolean): Promise<void> {
    const native = deps.native;
    if (!native) return;
    flushedThisProcess = true;
    const carry = carryOf(parseIdentity(native.readIdentity()));
    if (!carry) return;
    const now = deps.now();
    for (const entry of carry.pending_revokes) {
      if (!ignoreBackoff && entry.next_attempt_at > now) continue;
      let status: number | null;
      try {
        status = await deps.revoke({
          installation_id: entry.installation_id,
          installation_key: entry.installation_key,
          seq: entry.seq,
        });
      } catch {
        status = null;
      }
      try {
        applyRevokeOutcome(native, entry, status);
      } catch {
        report("revoke-outcome");
      }
    }
  }

  function restoreCheck(native: BudgetAlertNative, token: string): void {
    const read = parseIdentity(native.readIdentity());
    if (read.status !== "ok" || read.identity.push_token === null || read.identity.push_token === token) return;
    // The stored address is not this install's address: treat the identity as copied.
    safeWipe(native);
    const afterWipe = parseIdentity(native.readIdentity());
    const current = afterWipe.status === "ok" ? afterWipe.identity : read.identity;
    const queued = withQueuedRevoke(current);
    writeIdentity(
      native,
      createIdentity(deps, {
        bound_account_marker: queued.bound_account_marker,
        local_session_epoch: queued.local_session_epoch,
        pending_revokes: queued.pending_revokes,
      }),
    );
  }

  function handleBindFailure(native: BudgetAlertNative, installationId: string, code: string | null): void {
    safeWipe(native);
    const read = parseIdentity(native.readIdentity());
    if (read.status !== "ok" || read.identity.installation_id !== installationId) return;
    let identity = withQueuedRevoke(read.identity);
    if (code === KEY_MISMATCH || code === STALE) {
      identity = createIdentity(deps, {
        bound_account_marker: identity.bound_account_marker,
        local_session_epoch: identity.local_session_epoch,
        pending_revokes: identity.pending_revokes,
      });
    }
    writeIdentity(native, identity);
  }

  async function bind(): Promise<void> {
    const native = deps.native;
    const userId = activeUserId;
    const token = pushToken;
    if (!native || !userId || activeIsGuest || !token) return;

    const identity = readOrCreateIdentity(native);
    const capturedEpoch = native.currentEpoch();
    const seq = identity.next_seq;
    // Marker and sequence are saved before the request leaves the phone.
    writeIdentity(native, { ...identity, next_seq: seq + 1, bound_account_marker: userId, push_token: token });
    latestBind = { epoch: capturedEpoch, seq };

    let result: BindResult;
    try {
      result = await deps.bind({
        installation_id: identity.installation_id,
        installation_key: identity.installation_key,
        seq,
        push_token: token,
        platform: deps.platform,
        alert_contract: alertContract,
      });
    } catch {
      result = { ok: false, status: null, code: null };
    }

    if (result.ok && decodeHintSecret(result.hintSecret) !== null) {
      const current = parseIdentity(native.readIdentity());
      const stillCurrent =
        native.currentEpoch() === capturedEpoch &&
        latestBind !== null && latestBind.epoch === capturedEpoch && latestBind.seq === seq &&
        activeUserId === userId &&
        current.status === "ok" &&
        current.identity.installation_id === identity.installation_id &&
        current.identity.bound_account_marker === userId;
      if (stillCurrent && native.writeHintSecret(result.hintSecret as string, capturedEpoch)) {
        writeIdentity(native, { ...current.identity, last_confirmed_at: deps.now() });
      }
      // A stale response is discarded without touching local state.
      return;
    }

    handleBindFailure(native, identity.installation_id, result.ok ? null : result.code);
  }

  function confirmDue(native: BudgetAlertNative): boolean {
    if (!native.hasHintSecret()) return true;
    const read = parseIdentity(native.readIdentity());
    if (read.status !== "ok" || read.identity.last_confirmed_at === null) return true;
    return deps.now() - read.identity.last_confirmed_at >= BUDGET_ALERT_CONFIRM_INTERVAL_MS;
  }

  return {
    handleSessionChange(nextUserId, options) {
      const changed = nextUserId !== activeUserId;
      activeUserId = nextUserId;
      activeIsGuest = options?.guest === true;
      if (changed) {
        pushToken = null;
        latestBind = null;
      }
      const native = deps.native;
      if (!native) return;
      let touched = false;
      try {
        const read = parseIdentity(native.readIdentity());
        const marker = read.status === "ok"
          ? read.identity.bound_account_marker
          : read.status === "missing"
          ? read.carry.bound_account_marker
          : null;
        if (nextUserId === null || read.status === "unreadable" || (marker !== null && marker !== nextUserId)) {
          safeWipe(native);
          touched = true;
          if (read.status === "ok" && marker !== null) {
            const afterWipe = parseIdentity(native.readIdentity());
            writeIdentity(native, withQueuedRevoke(afterWipe.status === "ok" ? afterWipe.identity : read.identity));
          }
        }
      } catch {
        safeWipe(native);
        touched = true;
      }
      // Queued revokes run first on launch, signed in or not.
      if (touched || !flushedThisProcess) kickFlush();
    },

    wipeForSignOut() {
      activeUserId = null;
      activeIsGuest = false;
      pushToken = null;
      latestBind = null;
      const native = deps.native;
      if (!native) return;
      wipeAndQueueRevoke(native);
      kickFlush();
    },

    onPushRegistered(token, source) {
      const userAtCall = activeUserId;
      return enqueue("bind", async () => {
        const native = deps.native;
        if (!native || !userAtCall || activeUserId !== userAtCall) return;
        if (source === "launch" && !restoreChecked) {
          restoreChecked = true;
          restoreCheck(native, token);
        }
        pushToken = token;
        // Queued revokes always run before a bind, one attempt each.
        await flushRevokes(true);
        await bind();
      });
    },

    onPushDisabled() {
      pushToken = null;
      latestBind = null;
      const native = deps.native;
      if (!native) return;
      wipeAndQueueRevoke(native);
      kickFlush();
    },

    onForeground() {
      return enqueue("foreground", async () => {
        const native = deps.native;
        if (!native) return;
        const canBind = activeUserId !== null && !activeIsGuest && pushToken !== null;
        if (canBind && confirmDue(native)) {
          await flushRevokes(true);
          await bind();
        } else {
          await flushRevokes(false);
        }
      });
    },

    whenIdle() {
      return chain;
    },
  };
}
