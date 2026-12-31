// In-memory stand-in for the BudgetAlertStore native module, following the
// same rules as the Kotlin and Swift file stores. Synthetic data only.
import type { BudgetAlertNative, NativeReadStatus, RecordNonceResult } from "./budgetAlertStore.ts";

export const SECRET_A = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i)));
export const SECRET_B = btoa(String.fromCharCode(...Array.from({ length: 32 }, () => 0x5a)));
export const SECRET_C = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 255 - i)));

export interface FakeNative extends BudgetAlertNative {
  calls: string[];
  identityJson: string | null;
  identityUnreadable: boolean;
  verificationUnreadable: boolean;
  epoch: number;
  hintSecret: string | null;
  seenNonces: Record<string, number>;
  cancelled: number;
}

export function createFakeNative(): FakeNative {
  const fake: FakeNative = {
    calls: [],
    identityJson: null,
    identityUnreadable: false,
    verificationUnreadable: false,
    epoch: 0,
    hintSecret: null,
    seenNonces: {},
    cancelled: 0,
    readIdentity() {
      fake.calls.push("readIdentity");
      if (fake.identityUnreadable) return { status: "unreadable" as NativeReadStatus, json: null };
      if (fake.identityJson === null) return { status: "missing" as NativeReadStatus, json: null };
      return { status: "ok" as NativeReadStatus, json: fake.identityJson };
    },
    writeIdentity(json) {
      fake.calls.push("writeIdentity");
      const parsed = JSON.parse(json);
      const incoming = Number.isSafeInteger(parsed.local_session_epoch) ? parsed.local_session_epoch : 0;
      fake.epoch = Math.max(fake.epoch, incoming);
      parsed.local_session_epoch = fake.epoch;
      fake.identityJson = JSON.stringify(parsed);
      fake.identityUnreadable = false;
      return true;
    },
    currentEpoch() {
      return fake.epoch;
    },
    wipe() {
      fake.calls.push("wipe");
      fake.epoch += 1;
      fake.hintSecret = null;
      fake.seenNonces = {};
      fake.verificationUnreadable = false;
      const identity = fake.identityJson && !fake.identityUnreadable ? JSON.parse(fake.identityJson) : {};
      identity.local_session_epoch = fake.epoch;
      fake.identityJson = JSON.stringify(identity);
      fake.identityUnreadable = false;
      fake.cancelled += 1;
      return fake.epoch;
    },
    writeHintSecret(secret, expectedEpoch) {
      fake.calls.push("writeHintSecret");
      if (fake.epoch !== expectedEpoch) return false;
      if (fake.hintSecret !== secret) fake.seenNonces = {};
      fake.hintSecret = secret;
      fake.verificationUnreadable = false;
      return true;
    },
    hasHintSecret() {
      return !fake.verificationUnreadable && fake.hintSecret !== null;
    },
    readVerification() {
      if (fake.verificationUnreadable) return { status: "unreadable" as NativeReadStatus, hintSecret: null, seenNonces: {} };
      return { status: "ok" as NativeReadStatus, hintSecret: fake.hintSecret, seenNonces: { ...fake.seenNonces } };
    },
    recordNonce(secret, nonce, exp, now): RecordNonceResult {
      fake.calls.push("recordNonce");
      if (fake.verificationUnreadable) return "error";
      if (fake.hintSecret === null || fake.hintSecret !== secret) return "changed";
      if (nonce in fake.seenNonces) return "replay";
      const seen: Record<string, number> = {};
      for (const [key, value] of Object.entries(fake.seenNonces)) if (value >= now) seen[key] = value;
      if (Object.keys(seen).length >= 512) return "full";
      seen[nonce] = exp;
      fake.seenNonces = seen;
      return "ok";
    },
    cancelBudgetNotifications() {
      fake.cancelled += 1;
    },
  };
  return fake;
}

export function identityOf(fake: FakeNative): Record<string, unknown> {
  return JSON.parse(fake.identityJson ?? "{}");
}

export function sequentialUuids(): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  };
}

export function sequentialBytes(): (count: number) => Uint8Array {
  let n = 0;
  return (count) => {
    n += 1;
    return new Uint8Array(count).fill(n);
  };
}

export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
