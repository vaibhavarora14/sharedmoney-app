import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  createIdentity,
  decodeHintSecret,
  enqueueRevoke,
  parseIdentity,
  type PendingRevoke,
  revokeBackoffMs,
} from "./budgetAlertStore.ts";
import { SECRET_A, sequentialBytes, sequentialUuids } from "./budgetAlertFakes.test.ts";

const KEY = "A".repeat(43);

function revoke(id: number, seq: number, queuedAt: number, marker: string | null = "user-a"): PendingRevoke {
  return {
    installation_id: `00000000-0000-4000-8000-${id.toString(16).padStart(12, "0")}`,
    installation_key: KEY,
    seq,
    marker,
    attempts: 0,
    next_attempt_at: 0,
    queued_at: queuedAt,
  };
}

Deno.test("revoke queue collapses by installation keeping the highest seq", () => {
  const queue = enqueueRevoke([revoke(1, 4, 10), revoke(2, 2, 20)], revoke(1, 7, 30));
  assertEquals(queue.length, 2);
  assertEquals(queue.find((e) => e.installation_id.endsWith("1"))?.seq, 7);
  // A lower seq never replaces a higher one.
  const again = enqueueRevoke(queue, revoke(1, 3, 40));
  assertEquals(again.find((e) => e.installation_id.endsWith("1"))?.seq, 7);
});

Deno.test("revoke queue keeps at most five installations, dropping the oldest", () => {
  let queue: PendingRevoke[] = [];
  for (let i = 1; i <= 7; i++) queue = enqueueRevoke(queue, revoke(i, 1, i * 10));
  assertEquals(queue.length, 5);
  assertEquals(queue.map((e) => Number.parseInt(e.installation_id.slice(-12), 16)), [3, 4, 5, 6, 7]);
});

Deno.test("revoke backoff doubles from 30 seconds and caps at 6 hours", () => {
  assertEquals(revokeBackoffMs(1), 30_000);
  assertEquals(revokeBackoffMs(2), 60_000);
  assertEquals(revokeBackoffMs(5), 480_000);
  assertEquals(revokeBackoffMs(40), 6 * 60 * 60 * 1000);
});

Deno.test("hint secret decoding is strict standard base64 of 32 bytes", () => {
  const bytes = decodeHintSecret(SECRET_A);
  assert(bytes);
  assertEquals(Array.from(bytes), Array.from({ length: 32 }, (_, i) => i));
  assertEquals(decodeHintSecret(SECRET_A.slice(0, 43)), null); // no padding
  assertEquals(decodeHintSecret(SECRET_A.replace(/=$/, "A")), null);
  assertEquals(decodeHintSecret(`${SECRET_A.slice(0, 42)}B=`), null); // non-zero trailing bits
  assertEquals(decodeHintSecret(SECRET_A.replace("A", "-")), null); // url alphabet rejected
  assertEquals(decodeHintSecret(btoa("x".repeat(31))), null);
  assertEquals(decodeHintSecret(null), null);
  assertEquals(decodeHintSecret(42), null);
});

Deno.test("identity parsing: ok, missing, unreadable and epoch-only files", () => {
  const identity = createIdentity(
    { randomUUID: sequentialUuids(), randomBytes: sequentialBytes() },
    { bound_account_marker: null, local_session_epoch: 3, pending_revokes: [] },
  );
  assertEquals(identity.installation_key.length, 43);
  assertEquals(identity.next_seq, 1);
  const ok = parseIdentity({ status: "ok", json: JSON.stringify(identity) });
  assertEquals(ok.status, "ok");
  if (ok.status === "ok") assertEquals(ok.identity, identity);

  assertEquals(parseIdentity({ status: "missing", json: null }).status, "missing");
  assertEquals(parseIdentity({ status: "unreadable", json: null }).status, "unreadable");
  assertEquals(parseIdentity({ status: "ok", json: "{not json" }).status, "unreadable");
  assertEquals(parseIdentity({ status: "ok", json: "[]" }).status, "unreadable");

  // A wipe before any installation existed leaves only the epoch.
  const epochOnly = parseIdentity({ status: "ok", json: JSON.stringify({ local_session_epoch: 4 }) });
  assertEquals(epochOnly.status, "missing");
  if (epochOnly.status === "missing") assertEquals(epochOnly.carry.local_session_epoch, 4);
});

Deno.test("identity parsing drops malformed queued revokes", () => {
  const json = JSON.stringify({
    installation_id: "00000000-0000-4000-8000-000000000001",
    installation_key: KEY,
    next_seq: 2,
    pending_revokes: [revoke(2, 1, 1), { installation_id: "nope", installation_key: KEY, seq: 1 }, revoke(3, 0, 1)],
  });
  const read = parseIdentity({ status: "ok", json });
  assertEquals(read.status, "ok");
  if (read.status === "ok") assertEquals(read.identity.pending_revokes.length, 1);
});
