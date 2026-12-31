import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  classifyBudgetPayload,
  decideBudgetPresentation,
  handleSilentBudgetPush,
  type LocalBudgetNotification,
  verifyAndRecordRemote,
} from "./budgetAlertDisplay.ts";
import { computeBudgetAlertSig, encodeBase64Url } from "./budgetAlertHint.ts";
import { decodeHintSecret } from "./budgetAlertStore.ts";
import { createFakeNative, SECRET_A, SECRET_B, sequentialUuids } from "./budgetAlertFakes.test.ts";

// Shared vector 1 (same as the server and native tests).
const NONCE = "oKGio6SlpqeoqaqrrK2urw";
const EXP = 1798700000;
const SIG = "QpTKgcX7O6Zqt2TKZIRgrQ";
const NOW_S = EXP - 3600;
const VALID = { event_type: "budget_update", nonce: NONCE, exp: String(EXP), sig: SIG };
const EXPENSE_DATA = {
  schema_version: 1,
  route: "notification-detail",
  notification_id: "n-1",
  group_id: "g-1",
  transaction_id: "t-1",
};

function boundNative(secret = SECRET_A) {
  const native = createFakeNative();
  native.hintSecret = secret;
  return native;
}

function iosTaskPayload(fields: Record<string, unknown>) {
  // Shape produced by expo-notifications' iOS background transformer.
  return {
    data: { body: fields, dataString: JSON.stringify(fields), scopeKey: "synthetic" },
    notification: null,
    aps: { "content-available": 1 },
  };
}

function signed(nonceBytes: number, exp: number, secret = SECRET_A) {
  const nonce = encodeBase64Url(new Uint8Array(16).fill(nonceBytes));
  const sig = computeBudgetAlertSig(decodeHintSecret(secret)!, nonce, exp);
  return { event_type: "budget_update", nonce, exp: String(exp), sig };
}

Deno.test("classify: expense data passes through; budget fields anywhere are budget", () => {
  assertEquals(classifyBudgetPayload(EXPENSE_DATA).kind, "not_budget");
  assertEquals(classifyBudgetPayload({ body: JSON.stringify(EXPENSE_DATA), title: "x" }).kind, "not_budget");
  assertEquals(classifyBudgetPayload(null).kind, "not_budget");
  assertEquals(classifyBudgetPayload(VALID).kind, "budget");
  assertEquals(classifyBudgetPayload({ body: JSON.stringify(VALID) }).kind, "budget");
  assertEquals(classifyBudgetPayload({ dataString: JSON.stringify(VALID) }).kind, "budget");
  // Partly budget-shaped payloads are treated as budget alerts.
  assertEquals(classifyBudgetPayload({ nonce: NONCE }).kind, "budget");
  assertEquals(classifyBudgetPayload({ body: JSON.stringify({ exp: "1" }) }).kind, "budget");
  assertEquals(classifyBudgetPayload({ body: "{broken" }).kind, "unparseable");
  assertEquals(classifyBudgetPayload({ body: "[1,2]" }).kind, "unparseable");
});

Deno.test("verify: accepts the shared vector once and records the nonce", () => {
  const native = boundNative();
  assertEquals(verifyAndRecordRemote(VALID, native, NOW_S), { nonce: NONCE, exp: EXP });
  assertEquals(native.seenNonces[NONCE], EXP);
  // S22 replay, including a clock moved backwards.
  assertEquals(verifyAndRecordRemote(VALID, native, NOW_S), null);
  assertEquals(verifyAndRecordRemote(VALID, native, NOW_S - 100), null);
});

Deno.test("verify: S3 no secret after a wipe, wrong secret and unreadable file all drop", () => {
  const wiped = boundNative();
  wiped.wipe();
  assertEquals(verifyAndRecordRemote(VALID, wiped, NOW_S), null);
  assertEquals(verifyAndRecordRemote(VALID, boundNative(SECRET_B), NOW_S), null);
  const unreadable = boundNative();
  unreadable.verificationUnreadable = true;
  assertEquals(verifyAndRecordRemote(VALID, unreadable, NOW_S), null);
  assertEquals(verifyAndRecordRemote(VALID, null, NOW_S), null);
});

Deno.test("verify: expiry and the 120-second skew ceiling", () => {
  assert(verifyAndRecordRemote(VALID, boundNative(), EXP) !== null); // now == exp
  assertEquals(verifyAndRecordRemote(VALID, boundNative(), EXP + 1), null);
  assert(verifyAndRecordRemote(VALID, boundNative(), EXP - 3720) !== null);
  assertEquals(verifyAndRecordRemote(VALID, boundNative(), EXP - 3721), null);
});

Deno.test("verify: strict base64url, strict exp and exact event type", () => {
  const cases: Record<string, unknown>[] = [
    { ...VALID, sig: `${SIG.slice(0, 21)}h` }, // non-zero trailing bits
    { ...VALID, sig: `${SIG}=` },
    { ...VALID, nonce: NONCE.replace("-", "+").replace("o", "+") },
    { ...VALID, nonce: NONCE.slice(0, 21) },
    { ...VALID, exp: `0${EXP}` },
    { ...VALID, exp: ` ${EXP}` },
    { ...VALID, exp: EXP },
    { ...VALID, event_type: "budget_updates" },
    { ...VALID, sig: computeBudgetAlertSig(decodeHintSecret(SECRET_A)!, NONCE, EXP + 1) },
  ];
  for (const fields of cases) {
    assertEquals(verifyAndRecordRemote(fields, boundNative(), NOW_S), null, JSON.stringify(fields));
  }
});

Deno.test("verify: S35 prunes expired nonces first, then fails closed at 512 unexpired", () => {
  const native = boundNative();
  for (let i = 0; i < 512; i++) native.seenNonces[`expired-${i}`] = NOW_S - 1;
  assert(verifyAndRecordRemote(VALID, native, NOW_S) !== null);
  assertEquals(Object.keys(native.seenNonces).length, 1);

  const full = boundNative();
  for (let i = 0; i < 512; i++) full.seenNonces[`live-${i}`] = NOW_S + 10;
  assertEquals(verifyAndRecordRemote(VALID, full, NOW_S), null);
  assertEquals(Object.keys(full.seenNonces).length, 512);
  assertEquals(full.seenNonces[NONCE], undefined);
});

Deno.test("iOS task: verifies, records, then posts the generic local notification", async () => {
  const native = boundNative();
  const posted: LocalBudgetNotification[] = [];
  const outcome = await handleSilentBudgetPush(iosTaskPayload(VALID), {
    native,
    now: () => NOW_S * 1000,
    randomUUID: sequentialUuids(),
    post: async (notification) => {
      assertEquals(native.seenNonces[NONCE], EXP, "nonce recorded before posting");
      posted.push(notification);
    },
  });
  assertEquals(outcome, "posted");
  assertEquals(posted.length, 1);
  assertEquals(posted[0].title, "Budget update");
  assertEquals(posted[0].body, "Open the app to check the latest status.");
  assertEquals(posted[0].data, { event_type: "budget_update", nonce: NONCE, exp: String(EXP) });
  assert(posted[0].identifier.startsWith("budget_update:"));
});

Deno.test("iOS task: drop paths never post", async () => {
  const run = async (payload: unknown, native = boundNative(), nowS = NOW_S) => {
    let posts = 0;
    const outcome = await handleSilentBudgetPush(payload, {
      native,
      now: () => nowS * 1000,
      randomUUID: sequentialUuids(),
      post: async () => {
        posts += 1;
      },
    });
    assertEquals(posts, 0);
    return outcome;
  };
  const wiped = boundNative();
  wiped.wipe();
  assertEquals(await run(iosTaskPayload(VALID), wiped), "dropped");
  assertEquals(await run(iosTaskPayload(VALID), boundNative(SECRET_B)), "dropped");
  assertEquals(await run(iosTaskPayload(VALID), boundNative(), EXP + 1), "dropped");
  assertEquals(await run(iosTaskPayload({ ...VALID, sig: "A".repeat(22) })), "dropped");
  assertEquals(await run({ data: { body: "{broken", dataString: "{broken" } }), "dropped");
  const replayed = boundNative();
  replayed.seenNonces[NONCE] = EXP;
  assertEquals(await run(iosTaskPayload(VALID), replayed), "dropped");
  // Not ours: expense data and notification responses are ignored.
  assertEquals(await run(iosTaskPayload(EXPENSE_DATA)), "ignored");
  assertEquals(await run({ actionIdentifier: "default", notification: {} }), "ignored");
  assertEquals(await run(null), "ignored");
});

Deno.test("iOS task: a sign-out between check and post suppresses the banner (R-b)", async () => {
  const native = boundNative();
  const realRecord = native.recordNonce.bind(native);
  native.recordNonce = (...args) => {
    const result = realRecord(...args);
    native.wipe(); // concurrent sign-out right after the nonce was recorded
    return result;
  };
  let posts = 0;
  const outcome = await handleSilentBudgetPush(iosTaskPayload(VALID), {
    native,
    now: () => NOW_S * 1000,
    randomUUID: sequentialUuids(),
    post: async () => {
      posts += 1;
    },
  });
  assertEquals(outcome, "dropped");
  assertEquals(posts, 0);
});

Deno.test("iOS task: a failed post is reported as dropped, not thrown", async () => {
  const outcome = await handleSilentBudgetPush(iosTaskPayload(signed(7, NOW_S + 3600)), {
    native: boundNative(),
    now: () => NOW_S * 1000,
    randomUUID: sequentialUuids(),
    post: () => Promise.reject(new Error("denied")),
  });
  assertEquals(outcome, "dropped");
});

Deno.test("S34 foreground: a local budget notification is presented without a second nonce check", async () => {
  const native = boundNative();
  let posted: LocalBudgetNotification | null = null;
  await handleSilentBudgetPush(iosTaskPayload(VALID), {
    native,
    now: () => NOW_S * 1000,
    randomUUID: sequentialUuids(),
    post: async (notification) => {
      posted = notification;
    },
  });
  assert(posted);
  const local = posted as LocalBudgetNotification;
  const notification = {
    request: { identifier: local.identifier, content: { data: local.data }, trigger: null },
  };
  const recordsBefore = native.calls.filter((c) => c === "recordNonce").length;
  assertEquals(decideBudgetPresentation(notification, { native, now: () => NOW_S * 1000 }), true);
  assertEquals(native.calls.filter((c) => c === "recordNonce").length, recordsBefore);

  // Android natively posted notification (channel trigger) behaves the same.
  const android = {
    request: { identifier: "budget_update:x", content: { data: local.data }, trigger: { type: "channel" } },
  };
  assertEquals(decideBudgetPresentation(android, { native, now: () => NOW_S * 1000 }), true);

  // A concurrent sign-out suppresses it.
  native.wipe();
  assertEquals(decideBudgetPresentation(notification, { native, now: () => NOW_S * 1000 }), false);
});

Deno.test("foreground: remote budget pushes are fully verified once", () => {
  const native = boundNative();
  const remote = { request: { identifier: "r-1", content: { data: VALID }, trigger: { type: "push" } } };
  assertEquals(decideBudgetPresentation(remote, { native, now: () => NOW_S * 1000 }), true);
  assertEquals(decideBudgetPresentation(remote, { native, now: () => NOW_S * 1000 }), false); // replay
  const tampered = { request: { identifier: "r-2", content: { data: { ...VALID, nonce: "A".repeat(22) } }, trigger: { type: "push" } } };
  assertEquals(decideBudgetPresentation(tampered, { native, now: () => NOW_S * 1000 }), false);
});

Deno.test("foreground: expense notifications are unchanged (not budget)", () => {
  const native = boundNative();
  native.wipe(); // even signed out, expense presentation is untouched
  const remote = { request: { identifier: "e-1", content: { data: EXPENSE_DATA }, trigger: { type: "push" } } };
  const local = { request: { identifier: "e-2", content: { data: EXPENSE_DATA }, trigger: null } };
  assertEquals(decideBudgetPresentation(remote, { native, now: () => 0 }), null);
  assertEquals(decideBudgetPresentation(local, { native, now: () => 0 }), null);
  assertEquals(decideBudgetPresentation(null, { native, now: () => 0 }), null);
});
