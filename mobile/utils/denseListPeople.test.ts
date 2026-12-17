import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  dedupeDenseStackPeople,
  densePeopleForExpense,
  densePeopleForHomeGroup,
  densePeopleForPayment,
  densePeopleForTransfer,
  densePeopleFromBalances,
  fallbackDensePerson,
  viewerAvatarCollides,
} from "./denseListPeople.ts";

Deno.test("balance people skip blanks and keep first avatar per person", () => {
  const people = densePeopleFromBalances([
    { user_id: "u-asha", full_name: "Asha Rao", avatar_url: "https://example.com/a.png" },
    { user_id: "u-asha", full_name: "Asha Rao", avatar_url: null },
    { user_id: "u-rohan", full_name: "Rohan Iyer", avatar_url: null },
    { user_id: "u-skip", full_name: null, email: null },
  ]);
  assertEquals(people.map((person) => person.name), ["Asha Rao", "Rohan Iyer"]);
  assertEquals(people[0].avatarUrl, "https://example.com/a.png");
});

Deno.test("avatar people prefer the email name over the You pronoun", () => {
  const people = densePeopleFromBalances([
    { user_id: "u-you", full_name: "You", email: "vaibhav@example.com" },
  ]);
  assertEquals(people[0].name, "vaibhav");
});

Deno.test("people without a display name never show a raw email", () => {
  const people = densePeopleFromBalances([
    { user_id: "u-test", full_name: null, email: "paisewisetest@gmail.com" },
  ]);
  assertEquals(people[0].name, "paisewisetest");
});

Deno.test("a nameless extra payer does not borrow the first payer's name", () => {
  const people = densePeopleForExpense({
    payerName: "Asha Rao",
    paidByParticipantId: "p-asha",
    payers: [
      { participant_id: "p-asha", user_id: "u-asha", full_name: "Asha Rao" },
      { participant_id: "p-unknown" },
    ],
  });
  assertEquals(people.map((person) => person.name), ["Asha Rao", "Someone"]);
});

Deno.test("home stacks skip the viewer so titles show other people", () => {
  const people = densePeopleFromBalances([
    { user_id: "u-you", full_name: "You" },
    { user_id: "u-asha", full_name: "Asha Rao" },
    { user_id: "u-rohan", full_name: "Rohan Iyer" },
  ], { excludeUserId: "u-you" });
  assertEquals(people.map((person) => person.name), ["Asha Rao", "Rohan Iyer"]);
});

Deno.test("expense rows show the payer first, then remaining people", () => {
  const people = densePeopleForExpense({
    payerName: "Rohan",
    paidByParticipantId: "p-rohan",
    splits: [
      { participant_id: "p-me", user_id: "me", full_name: "You" },
      { participant_id: "p-rohan", user_id: "rohan", full_name: "Rohan Iyer" },
      { participant_id: "p-asha", user_id: "asha", full_name: "Asha Rao" },
    ],
  });
  assertEquals(people[0].name, "Rohan Iyer");
  assertEquals(people.map((person) => person.name).slice(1), ["You", "Asha Rao"]);
});

Deno.test("expense rows put the first payer first, then remaining payers", () => {
  const people = densePeopleForExpense({
    payerName: "Asha",
    paidByParticipantId: "p-asha",
    payers: [
      { participant_id: "p-asha", user_id: "u-asha", full_name: "Asha Rao" },
      { participant_id: "p-rohan", user_id: "u-rohan", full_name: "Rohan Iyer" },
    ],
    splits: [
      { participant_id: "p-me", user_id: "me", full_name: "You" },
      { participant_id: "p-asha", user_id: "u-asha", full_name: "Asha Rao" },
      { participant_id: "p-rohan", user_id: "u-rohan", full_name: "Rohan Iyer" },
      { participant_id: "p-meera", user_id: "u-meera", full_name: "Meera Shah" },
    ],
  });
  assertEquals(people[0].name, "Asha Rao");
  assertEquals(people.map((person) => person.name), ["Asha Rao", "Rohan Iyer"]);
});

Deno.test("multi-payer faces look up names when payer rows have none", () => {
  const people = densePeopleForExpense({
    payerName: "Asha",
    paidByParticipantId: "p-asha",
    payers: [
      { participant_id: "p-rohan", user_id: "u-rohan" },
      { participant_id: "p-asha", user_id: "u-asha" },
    ],
    participants: [
      { id: "p-asha", user_id: "u-asha", full_name: "Asha Rao" },
      { id: "p-rohan", user_id: "u-rohan", full_name: "Rohan Iyer" },
    ],
  });
  assertEquals(people[0].name, "Rohan Iyer");
  assertEquals(people.map((person) => person.name), ["Rohan Iyer", "Asha Rao"]);
});

Deno.test("expense row falls back to the payer when splits are missing", () => {
  const people = densePeopleForExpense({
    payerName: "Meera",
    paidByParticipantId: "p-meera",
    splits: null,
  });
  assertEquals(people, [fallbackDensePerson("p-meera", "Meera")]);
});

Deno.test("stack people keep the viewer once and flag colliding initials", () => {
  const people = densePeopleForExpense({
    payerName: "You",
    paidByUserId: "me",
    splits: [
      { participant_id: "p-me", user_id: "me", full_name: "You" },
      { participant_id: "p-me-dup", user_id: "me", full_name: "You" },
      { participant_id: "p-rohan", user_id: "rohan", full_name: "Rohan Iyer" },
    ],
  });
  const unique = dedupeDenseStackPeople(people, "me");
  assertEquals(unique.filter((person) => person.userId === "me").length, 1);
  assertEquals(viewerAvatarCollides([
    { key: "me", name: "Vaibhav Arora", avatarUrl: null, userId: "me" },
    { key: "other", name: "Vikram Ahuja", avatarUrl: null, userId: "other" },
  ], "me"), true);
  assertEquals(viewerAvatarCollides([
    { key: "me", name: "You", avatarUrl: null, userId: "me" },
    { key: "other", name: "Rohan Iyer", avatarUrl: null, userId: "other" },
  ], "me"), false);
});

Deno.test("payment rows show the other person, not the viewer", () => {
  const people = densePeopleForPayment({
    fromName: "Rohan Iyer",
    toName: "You",
    fromParticipantId: "p-rohan",
    fromUserId: "rohan",
    toParticipantId: "p-you",
    toUserId: "u-you",
    viewerUserId: "u-you",
    participants: [
      { id: "p-rohan", user_id: "rohan", full_name: "Rohan Iyer", avatar_url: null },
      { id: "p-you", user_id: "u-you", full_name: "You", avatar_url: null },
    ],
  });
  assertEquals(people.map((person) => person.name), ["Rohan Iyer"]);
});

Deno.test("home rows put the most recent other member first", () => {
  const people = densePeopleForHomeGroup([
    { user_id: "u-you", full_name: "You" },
    { user_id: "u-asha", full_name: "Asha Rao" },
    { user_id: "u-rohan", full_name: "Rohan Iyer" },
    { user_id: "u-meera", full_name: "Meera Shah" },
  ], { excludeUserId: "u-you", recentName: "Rohan" });
  assertEquals(people[0].name, "Rohan Iyer");
  assertEquals(people.length, 3);
});

Deno.test("settle transfer shows the other person, or from plus remaining", () => {
  const asha = { key: "p-asha", name: "Asha Rao", avatarUrl: null, userId: "u-asha" };
  const rohan = { key: "p-rohan", name: "Rohan Iyer", avatarUrl: null, userId: "u-rohan" };
  const you = { key: "p-you", name: "Vaibhav Arora", avatarUrl: null, userId: "u-you" };
  assertEquals(
    densePeopleForTransfer(you, asha, "u-you").map((person) => person.name),
    ["Asha Rao"],
  );
  assertEquals(
    densePeopleForTransfer(asha, rohan, "u-you").map((person) => person.name),
    ["Asha Rao", "Rohan Iyer"],
  );
});

Deno.test("after claiming a name, the viewer's own face replaces the placeholder name", () => {
  // Bob claimed "Ravi": the participant row keeps the name but now points to Bob.
  const participants = [
    { id: "p-ravi", user_id: "u-bob", full_name: "Ravi" },
    { id: "p-alice", user_id: "u-alice", full_name: "Alice" },
  ];
  const members = [
    { user_id: "u-bob", full_name: "Bob Shah", avatar_url: "https://example.com/bob.png" },
    { user_id: "u-alice", full_name: "Alice" },
  ];
  const asBob = densePeopleForExpense({
    payerName: "You",
    paidByParticipantId: "p-ravi",
    splits: [{ participant_id: "p-ravi", full_name: "Ravi" }],
    participants,
    members,
    ownFaceUserId: "u-bob",
  });
  assertEquals(asBob.map((person) => person.name), ["Bob Shah"]);
  assertEquals(asBob[0].avatarUrl, "https://example.com/bob.png");
  assertEquals(asBob[0].key, "p-ravi", "same person key, only the face changes");

  // Everyone else keeps seeing the row's own name.
  const asAlice = densePeopleForExpense({
    payerName: "Ravi",
    paidByParticipantId: "p-ravi",
    splits: [{ participant_id: "p-ravi", full_name: "Ravi" }],
    participants,
    members,
    ownFaceUserId: "u-alice",
  });
  assertEquals(asAlice.map((person) => person.name), ["Ravi"]);

  // Without the opt-in (flag off), Bob still sees the row's own name.
  const asBobFlagOff = densePeopleForExpense({
    payerName: "You",
    paidByParticipantId: "p-ravi",
    splits: [{ participant_id: "p-ravi", full_name: "Ravi" }],
    participants,
    members,
  });
  assertEquals(asBobFlagOff.map((person) => person.name), ["Ravi"], "own face is opt-in");

  const payment = densePeopleForPayment({
    fromName: "You",
    toName: "Alice",
    fromParticipantId: "p-ravi",
    toParticipantId: "p-alice",
    viewerUserId: "u-bob",
    participants,
    members,
  });
  assertEquals(payment.map((person) => person.name), ["Alice"], "the viewer stays out of a payment pair");
});
