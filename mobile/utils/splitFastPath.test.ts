import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  billSaveState,
  buildFastPathExpense,
  directGroupInput,
  duplicatePersonError,
  equalSharePreview,
  equalShareRows,
  fastPathFailureKind,
  fastPathPeopleLabel,
  fastPathSavedMessage,
  type FastPathPerson,
  localDateString,
  matchOneoffParticipants,
  newClientRequestId,
  normalizePersonName,
  oneoffAutoName,
  oneoffPeoplePayload,
  routeByHeadcount,
  typedPersonBlock,
  validateTypedPerson,
  VIEWER_KEY,
} from "./splitFastPath.ts";

const typed = (key: string, name: string, extra: Partial<FastPathPerson> = {}): FastPathPerson => ({
  key,
  name,
  source: "typed",
  ...extra,
});

Deno.test("headcount routes: nobody else is solo, one is direct, two or more is one-off", () => {
  assertEquals(routeByHeadcount([]), "solo");
  assertEquals(routeByHeadcount([typed("t:1", "Asha")]), "direct");
  assertEquals(routeByHeadcount([typed("t:1", "Asha"), typed("t:2", "Dev")]), "oneoff");
  assertEquals(routeByHeadcount(Array.from({ length: 20 }, (_, i) => typed(`t:${i}`, `P${i}`))), "oneoff");
});

Deno.test("same-name block: two typed people with the same name and no contact are blocked", () => {
  const people = [typed("t:1", "Asha")];
  assertEquals(normalizePersonName("  ASHA   k. "), "asha k.");
  const error = duplicatePersonError(people, { name: " asha " });
  assertEquals(
    error,
    "You already have someone called Asha with no email or phone. Add a last initial, like Asha K., or add their email or phone.",
  );
  // A last initial, an email or a phone tells them apart.
  assertEquals(duplicatePersonError(people, { name: "Asha K." }), null);
  assertEquals(duplicatePersonError(people, { name: "Asha", email: "asha@example.com" }), null);
  assertEquals(duplicatePersonError(people, { name: "Asha", phone: "+919800000001" }), null);
  // The same name and the same contact is the same person.
  const withEmail = [typed("t:1", "Asha", { email: "asha@example.com" })];
  assertEquals(duplicatePersonError(withEmail, { name: "asha", email: "ASHA@example.com" }), "Asha is already in this bill.");
  // Accounts are told apart by their account, never blocked by name.
  assertEquals(duplicatePersonError(people, { name: "Asha", userId: "u-asha" }), null);
  assertEquals(duplicatePersonError([typed("u:1", "Asha", { userId: "u-1", source: "known" })], { name: "Asha" }), null);
});

Deno.test("same-name block: someone picked from people you know is already in this bill", () => {
  const meera = typed("p:1", "Meera", { source: "known" });
  assertEquals(duplicatePersonError([meera], { name: "meera" }), "Meera is already in this bill.");
  assertEquals(duplicatePersonError([typed("t:1", "Meera")], { name: "Meera", source: "known" }), "Meera is already in this bill.");
});

Deno.test("live same-name block while typing uses the validated input", () => {
  const people = [typed("t:1", "Asha")];
  assertEquals(
    typedPersonBlock(people, { name: "  asha " }),
    "You already have someone called Asha with no email or phone. Add a last initial, like Asha K., or add their email or phone.",
  );
  assertEquals(typedPersonBlock(people, { name: "Asha", email: "asha@example.com" }), null);
  assertEquals(typedPersonBlock(people, { name: "Asha", email: "nope" }), null, "invalid input is not blocked live");
  assertEquals(typedPersonBlock(people, { name: "" }), null);
  const withEmail = [typed("t:1", "Asha", { email: "asha@example.com" })];
  assertEquals(typedPersonBlock(withEmail, { name: "Asha", email: " ASHA@example.com " }), "Asha is already in this bill.");
});

Deno.test("kept bill people label: with Asha, with Asha and Dev, with Asha, Dev and 2 more", () => {
  const people = (...names: string[]) => names.map((name) => ({ name }));
  assertEquals(fastPathPeopleLabel(people("Asha")), "with Asha");
  assertEquals(fastPathPeopleLabel(people("Asha", "Dev")), "with Asha and Dev");
  assertEquals(fastPathPeopleLabel(people("Asha", "Dev", "Kabir")), "with Asha, Dev and Kabir");
  assertEquals(fastPathPeopleLabel(people("Asha", " Dev  Kumar ", "Kabir", "Bob")), "with Asha, Dev Kumar and 2 more");
  assertEquals(fastPathPeopleLabel([]), "");
});

Deno.test("typed people use the app's email and phone checks", () => {
  assertEquals(validateTypedPerson({ name: "  " }), { ok: false, field: "name", error: "Enter a name" });
  assertEquals(validateTypedPerson({ name: "x".repeat(81) }).ok, false);
  assertEquals(validateTypedPerson({ name: "Ro", email: "nope" }).ok, false);
  assertEquals(validateTypedPerson({ name: "Ro", phone: "12" }).ok, false);
  assertEquals(validateTypedPerson({ name: "  Ro   K ", email: " Ro@Example.com ", phone: "98000 00001" }), {
    ok: true,
    person: { name: "Ro K", email: "ro@example.com", phone: "+919800000001" },
  });
  assertEquals(validateTypedPerson({ name: "Ro" }), { ok: true, person: { name: "Ro", email: null, phone: null } });
});

Deno.test("ledger payloads: direct input for one, other people only for one-off", () => {
  const asha = { key: "u:a", name: "Asha Rao", userId: "u-a", email: "asha@example.com", source: "known" as const };
  const ro = typed("t:1", " Ro ");
  assertEquals(directGroupInput(asha), {
    counterpartyUserId: "u-a",
    name: "Asha Rao",
    email: "asha@example.com",
    phone: null,
  });
  assertEquals(oneoffPeoplePayload([asha, ro]), [
    { user_id: "u-a", name: "Asha Rao", email: "asha@example.com" },
    { name: "Ro" },
  ]);
  assertEquals(oneoffAutoName([asha, ro]), "Asha, Ro");
  assertEquals(oneoffAutoName([asha, ro, typed("t:2", "Dev"), typed("t:3", "Mia")]), "Asha, Ro +2");
});

Deno.test("one-off participants are matched by account, then by name and contact", () => {
  const others = [
    { key: "u:a", name: "Asha", userId: "u-a", source: "known" as const },
    typed("t:1", "Ro"),
    typed("t:2", "Ro K", { phone: "+919800000001" }),
  ];
  const participants = [
    { id: "p-old", user_id: null, full_name: "Ro", type: "former" },
    { id: "p-me", user_id: "me" },
    { id: "p-a", user_id: "u-a", full_name: "Asha" },
    { id: "p-rok", user_id: null, full_name: "ro  k", phone: "+919800000001", type: "member" },
    { id: "p-ro", user_id: null, full_name: "RO", type: "member" },
  ];
  assertEquals(matchOneoffParticipants(participants, "me", others), {
    viewerParticipantId: "p-me",
    byKey: { "u:a": "p-a", "t:1": "p-ro", "t:2": "p-rok" },
  });
  // Someone missing never saves a bill without them.
  assertThrows(() => matchOneoffParticipants(participants.slice(0, 3), "me", others));
});

Deno.test("equal split preview: Indian grouping, no .00 on whole rupees", () => {
  assertEquals(equalSharePreview(900, 3, "INR"), "₹300 each");
  assertEquals(equalSharePreview(300000, 2, "INR"), "₹1,50,000 each");
  assertEquals(equalSharePreview(100, 3, "INR"), "₹33.34 or ₹33.33 each");
  assertEquals(equalSharePreview(0, 3, "INR"), null);
  assertEquals(equalSharePreview(0.01, 3, "INR"), null);
  assertEquals(
    equalShareRows(900, [{ key: "me", name: "You" }, { key: "a", name: "Asha" }, { key: "d", name: "Dev" }], "INR")
      .map((row) => `${row.name} ${row.amount}`),
    ["You ₹300", "Asha ₹300", "Dev ₹300"],
  );
});

Deno.test("Save needs someone else, an amount and what it was for", () => {
  assertEquals(billSaveState({ amount: "900", description: "Dinner", headcount: 1, currency: "INR" }).label, "Add who shared it");
  assertEquals(billSaveState({ amount: "", description: "Dinner", headcount: 3, currency: "INR" }).label, "Type an amount to save");
  assertEquals(billSaveState({ amount: "900", description: " ", headcount: 3, currency: "INR" }).label, "Add what it was for");
  assertEquals(billSaveState({ amount: "900", description: "Dinner", headcount: 3, currency: "INR" }), {
    ready: true,
    label: "Save · ₹300 each",
    amount: 900,
  });
});

Deno.test("saved message says who owes whom", () => {
  const others = [{ key: "a", name: "Asha" }, { key: "d", name: "Dev" }];
  assertEquals(fastPathSavedMessage({ amount: 900, currency: "INR", others, payerKey: VIEWER_KEY }), "Saved · Asha and Dev owe you ₹300 each");
  assertEquals(fastPathSavedMessage({ amount: 600, currency: "INR", others: others.slice(0, 1), payerKey: VIEWER_KEY }), "Saved · Asha owes you ₹300");
  assertEquals(fastPathSavedMessage({ amount: 900, currency: "INR", others, payerKey: "d" }), "Saved · You owe Dev ₹300");
});

Deno.test("the expense uses the existing create payload with a client_request_id and safe analytics", () => {
  const payload = buildFastPathExpense({
    groupId: "g1",
    ledger: "oneoff",
    amount: 900,
    description: " Dinner ",
    currency: "INR",
    date: "2026-12-18",
    payerParticipantId: "p-me",
    participantIds: ["p-me", "p-a", "p-d", "p-a"],
    clientRequestId: "11111111-1111-4111-8111-111111111111",
  });
  assertEquals(payload, {
    group_id: "g1",
    description: "Dinner",
    amount: 900,
    date: "2026-12-18",
    type: "expense",
    currency: "INR",
    paid_by_participant_id: "p-me",
    payers: [{ participant_id: "p-me", amount: 900 }],
    split_among_participant_ids: ["p-me", "p-a", "p-d"],
    splits: undefined,
    client_request_id: "11111111-1111-4111-8111-111111111111",
    analytics: { split_type: "equal", fast_path: true, ledger: "oneoff" },
  });
  // No amounts, names or contacts in analytics.
  assertEquals(Object.keys(payload.analytics).sort(), ["fast_path", "ledger", "split_type"]);
});

Deno.test("failures: offline vs save failed; ids and dates", () => {
  assertEquals(fastPathFailureKind(new TypeError("Failed to fetch")), "offline");
  assertEquals(fastPathFailureKind(new Error("One-off bills are not available yet")), "failed");
  assertEquals(fastPathFailureKind(new Error("anything"), false), "offline");
  assertEquals(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(newClientRequestId()), true);
  assertEquals(localDateString(new Date(2026, 0, 5, 23, 30)), "2026-01-05");
});
