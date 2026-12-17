import { assert, assertEquals, assertStrictEquals } from "jsr:@std/assert@1";
import {
  canSendClaimLink,
  canSendClaimLinkToParticipant,
  CLAIM_LINK_REUSE_MS,
  claimLinkCopy,
  claimLinkInvitationRow,
  claimLinkPersonIsFormer,
  claimLinkShortDate,
  claimLinkRefusal,
  INVITE_LINK_UNUSABLE,
  inviteClaimedMessage,
  inviteClaimRefusal,
  inviteClaimViewModel,
  isInviteClaimScreenNotice,
  participantAccountStatus,
  reusableClaimLink,
} from "./inviteClaim.ts";
import { inviteClaimedQueryKeys, queryKeys } from "../hooks/queryKeys.ts";
import { inviteFailure } from "./inviteHandoff.ts";
import { createInviteClaimPrompt } from "./inviteClaimPrompt.ts";

const viewer = { enabled: true, viewerIsGuest: false, viewerIsActiveMember: true };

Deno.test("entry point: only Name only and Invited people without an account", () => {
  assertEquals(canSendClaimLink({ ...viewer, status: "name_only", hasAccount: false }), true);
  assertEquals(canSendClaimLink({ ...viewer, status: "invited", hasAccount: false }), true);
  assertEquals(canSendClaimLink({ ...viewer, status: "joined", hasAccount: true }), false);
  assertEquals(canSendClaimLink({ ...viewer, status: "joined", hasAccount: false }), false);
  assertEquals(canSendClaimLink({ ...viewer, status: null, hasAccount: false }), false);
  // An account always hides it, whatever the status says.
  assertEquals(canSendClaimLink({ ...viewer, status: "name_only", hasAccount: true }), false);
  assertEquals(canSendClaimLink({ ...viewer, status: "invited", hasAccount: true }), false);
});

Deno.test("entry point: hidden with the flag off, for guests, non-members, former people and hidden ledgers", () => {
  const base = { status: "name_only" as const, hasAccount: false };
  assertEquals(canSendClaimLink({ ...viewer, ...base, enabled: false }), false);
  assertEquals(canSendClaimLink({ ...viewer, ...base, viewerIsGuest: true }), false);
  assertEquals(canSendClaimLink({ ...viewer, ...base, viewerIsActiveMember: false }), false);
  assertEquals(canSendClaimLink({ ...viewer, ...base, isFormer: true }), false);
  assertEquals(canSendClaimLink({ ...viewer, ...base, groupKind: "direct" }), false);
  assertEquals(canSendClaimLink({ ...viewer, ...base, groupKind: "oneoff" }), false);
  assertEquals(canSendClaimLink({ ...viewer, ...base, groupKind: "standard" }), true);
  assertEquals(canSendClaimLink({ ...viewer, ...base, groupKind: null }), true);
  assertEquals(canSendClaimLink({ ...viewer, ...base }), true);
});

Deno.test("members list rows: hidden on 1:1 and one-off bill ledgers", () => {
  const row = { user_id: null, email: null, type: "member" };
  assertEquals(canSendClaimLinkToParticipant(row, { ...viewer, groupKind: "direct" }), false);
  assertEquals(canSendClaimLinkToParticipant(row, { ...viewer, groupKind: "oneoff" }), false);
  assertEquals(canSendClaimLinkToParticipant(row, { ...viewer, groupKind: "standard" }), true);
  assertEquals(canSendClaimLinkToParticipant(row, { ...viewer, groupKind: null }), true);
  assertEquals(canSendClaimLinkToParticipant(row, viewer), true);
});

Deno.test("members list rows use the shared status helper", () => {
  assertEquals(participantAccountStatus({ user_id: null, email: null }), "name_only");
  assertEquals(participantAccountStatus({ user_id: null, email: "dev@example.test" }), "invited");
  assertEquals(participantAccountStatus({ user_id: "u-1", email: null }), "joined");
  assertEquals(canSendClaimLinkToParticipant({ user_id: null, email: null, type: "member" }, viewer), true);
  assertEquals(canSendClaimLinkToParticipant({ user_id: null, email: "d@example.test", type: "member" }, viewer), true);
  assertEquals(canSendClaimLinkToParticipant({ user_id: "u-1", email: null, type: "member" }, viewer), false);
  assertEquals(canSendClaimLinkToParticipant({ user_id: null, email: null, type: "former" }, viewer), false);
  assertEquals(canSendClaimLinkToParticipant({ user_id: null, email: null, type: "member" }, { ...viewer, enabled: false }), false);
  assertEquals(canSendClaimLinkToParticipant({ user_id: null, email: null, type: "member" }, { ...viewer, viewerIsGuest: true }), false);
});

Deno.test("send-link copy uses the first name and the group", () => {
  const copy = claimLinkCopy("Dev Mehta", "Goa trip");
  assertEquals(copy.entryLabel, "Send Dev a link");
  assertEquals(copy.entryAccessibilityLabel, "Send Dev a link to join Goa trip");
  assertEquals(copy.title, "Send Dev a link");
  assertEquals(copy.shareLabel, "Share link");
  assertEquals(copy.copyLabel, "Copy link");
  assertEquals(claimLinkCopy("", "").entryLabel, "Send them a link");
});

Deno.test("send-link refusals map to fixed copy, never the server message", () => {
  assertEquals(claimLinkRefusal(new Error("not_allowed")).reason, "not_allowed");
  assertEquals(claimLinkRefusal({ message: "not_authenticated" }).reason, "not_allowed");
  assertEquals(claimLinkRefusal(new Error("not_claimable")).reason, "not_claimable");
  assertEquals(claimLinkRefusal(new Error("invite_claim_disabled")).reason, "invite_claim_disabled");
  const other = claimLinkRefusal(new Error("some unexpected server detail"));
  assertEquals(other.reason, "unavailable");
  assert(!other.message.includes("server detail"));
  const messages = new Set(
    ["not_allowed", "not_claimable", "invite_claim_disabled", "x"].map((code) => claimLinkRefusal(code).message),
  );
  assertEquals(messages.size, 4, "each refusal has its own copy");
});

Deno.test("claim refusals: invalid, used, cancelled and expired are one identical screen", () => {
  const screens = ["invalid", "used", "cancelled", "expired"].map((code) => inviteClaimRefusal(new Error(code)));
  for (const screen of screens) assertStrictEquals(screen, INVITE_LINK_UNUSABLE);
  assertEquals(INVITE_LINK_UNUSABLE.title, "This link can't be used anymore");
  assertEquals(INVITE_LINK_UNUSABLE.message, "Ask for a new one.");
  // The handoff's failure reasons land on the same screen.
  for (const code of ["invalid", "used", "expired"]) {
    assertStrictEquals(inviteClaimRefusal(inviteFailure(code).reason), INVITE_LINK_UNUSABLE);
  }
});

Deno.test("claim refusals: the other codes have their own fixed copy", () => {
  assertEquals(inviteClaimRefusal("not_claimable").kind, "not_claimable");
  assertEquals(inviteClaimRefusal("already_member").kind, "already_in_group");
  assertEquals(inviteClaimRefusal("GUEST_SIGNIN_REQUIRED").kind, "sign_in");
  const retry = inviteClaimRefusal(new Error("connection reset by peer"));
  assertEquals(retry.kind, "retry");
  assert(!`${retry.title} ${retry.message}`.includes("peer"));
  assertEquals(isInviteClaimScreenNotice(INVITE_LINK_UNUSABLE), true);
  assertEquals(isInviteClaimScreenNotice(inviteClaimRefusal("not_claimable")), true);
  assertEquals(isInviteClaimScreenNotice(inviteClaimRefusal("already_member")), false);
  assertEquals(isInviteClaimScreenNotice(retry), false);
});

Deno.test("join step view model reads only the four allowed fields", () => {
  const preview = {
    group_name: "Goa trip",
    inviter_first_name: "Mira",
    person_name: "Dev",
    member_count: 3,
    claimable: true,
    // Never shown, even if a future response carried them.
    amount: 1234.5,
    email: "dev@example.test",
    phone: "+919999999999",
    inviter_email: "mira@example.test",
    group_id: "g-1",
  };
  const model = inviteClaimViewModel(preview);
  assertEquals(model.title, "Mira invited you to Goa trip");
  assertEquals(model.subtitle, "3 people so far.");
  assertEquals(model.question, "Mira added someone called Dev. Is that you?");
  assertEquals(model.placeholder, "D?");
  assertEquals(model.yesLabel, "Yes, that's me");
  assertEquals(model.notMeLabel, "I'm not Dev");
  assertEquals(model.notMeNote, "Not Dev? You'll join as yourself, with no bills.");
  assertEquals(model.laterLabel, "Later");
  const all = JSON.stringify(model);
  for (const extra of ["1234", "1,234", "example.test", "+91", "g-1"]) {
    assert(!all.includes(extra), `view model must not contain ${extra}`);
  }
  // Same output with only the allowed fields.
  assertEquals(
    inviteClaimViewModel({ group_name: "Goa trip", inviter_first_name: "Mira", person_name: "Dev", member_count: 3 }),
    model,
  );
});

Deno.test("join step view model: first names only and safe fallbacks", () => {
  const model = inviteClaimViewModel({ group_name: "Flat", inviter_first_name: "Mira Shah", person_name: null, member_count: 1 });
  assertEquals(model.title, "Mira invited you to Flat");
  assertEquals(model.subtitle, "1 person so far.");
  assertEquals(model.question, "Mira added someone to Flat. Is that you?");
  assertEquals(model.placeholder, "?");
  assertEquals(model.notMeLabel, "Not me");
  assertEquals(model.notMeNote, "Not them? You'll join as yourself, with no bills.");
  const empty = inviteClaimViewModel({ group_name: "", inviter_first_name: null, person_name: "  ", member_count: Number.NaN });
  assertEquals(empty.title, "Someone invited you to a group");
  assertEquals(empty.subtitle, "No one has joined yet.");
  for (const label of [model.yesAccessibilityLabel, model.notMeAccessibilityLabel, model.laterAccessibilityLabel]) {
    assert(label.length > 0);
  }
});

Deno.test("claimed confirmation names the group and person only", () => {
  assertEquals(inviteClaimedMessage("Dev", "Goa trip"), "You're in Goa trip. Dev's bills are now yours.");
  assertEquals(inviteClaimedMessage(null, "Goa trip"), "You're in Goa trip.");
  assertEquals(inviteClaimedMessage(null, null), "You're in the group.");
});

Deno.test("prompt bridge: answers resolve once; yes stays busy until settled", async () => {
  const prompt = createInviteClaimPrompt();
  const seen: unknown[] = [];
  const stop = prompt.subscribe((state) => seen.push(state?.kind ?? null));
  const model = inviteClaimViewModel({ group_name: "Goa trip", inviter_first_name: "Mira", person_name: "Dev", member_count: 3 });

  const first = prompt.ask(model);
  assertEquals(prompt.get()?.kind, "ask");
  assertEquals(prompt.answer("yes"), true);
  assertEquals(prompt.answer("not_me"), false, "a second tap does nothing");
  assertEquals(await first, "yes");
  const state = prompt.get();
  assert(state?.kind === "ask" && state.busy);
  prompt.settle();
  assertEquals(prompt.get(), null);

  const second = prompt.ask(model);
  prompt.settle();
  assertEquals(prompt.get()?.kind, "ask", "an unanswered step is never closed by settle");
  prompt.close();
  assertEquals(await second, "later", "closing counts as Later and keeps the invite");

  const third = prompt.ask(model);
  prompt.notice(INVITE_LINK_UNUSABLE);
  assertEquals(await third, "later");
  assertEquals(prompt.get()?.kind, "notice");
  prompt.close();
  assertEquals(prompt.get(), null);
  stop();
  assertEquals(seen, ["ask", "ask", null, "ask", null, "ask", "notice", null]);
});

Deno.test("Person screen: a former member (or one not in the group list) never gets the entry point", () => {
  const participants = [
    { id: "p-dev", type: "member" },
    { id: "p-ira", type: "invited" },
    { id: "p-old", type: "former" },
  ];
  assertEquals(claimLinkPersonIsFormer(participants, "p-dev"), false);
  assertEquals(claimLinkPersonIsFormer(participants, "p-ira"), false);
  assertEquals(claimLinkPersonIsFormer(participants, "p-old"), true);
  assertEquals(claimLinkPersonIsFormer(participants, "p-missing"), true);
  assertEquals(claimLinkPersonIsFormer([], "p-dev"), true, "not loaded yet: hidden");
  assertEquals(claimLinkPersonIsFormer(null, "p-dev"), true);
  assertEquals(canSendClaimLink({
    ...viewer, status: "name_only", hasAccount: false, isFormer: claimLinkPersonIsFormer(participants, "p-old"),
  }), false);
});

Deno.test("send-link sheet: a link is reused for the same person while it is still valid", () => {
  const made = { participantId: "p-dev", url: "https://example.test/join/x", createdAt: 1_000 };
  assertStrictEquals(reusableClaimLink(made, "p-dev", 1_000), made);
  assertStrictEquals(reusableClaimLink(made, "p-dev", 1_000 + CLAIM_LINK_REUSE_MS - 1), made);
  assertEquals(reusableClaimLink(made, "p-dev", 1_000 + CLAIM_LINK_REUSE_MS), null, "too old: make a new one");
  assertEquals(reusableClaimLink(made, "p-ira", 1_000), null, "another person");
  assertEquals(reusableClaimLink(null, "p-dev", 1_000), null);
  assertEquals(reusableClaimLink(made, "p-dev", 999), null, "clock went back");
  assert(CLAIM_LINK_REUSE_MS < 7 * 24 * 60 * 60 * 1000, "inside the 7-day life of a link");
  const copy = claimLinkCopy("Dev Mehta", "Goa trip");
  assertEquals(copy.newLinkLabel, "Make a new link (the old one stops working)");
  assert(copy.newLinkAccessibilityLabel.includes("Dev"));
  assertEquals(copy.privacyNote, "Dev sees Goa trip only after confirming it's them.");
});

Deno.test("pending invitations: a link for one person is named, with a short expiry", () => {
  const participants = [{ id: "p-ravi", full_name: "Ravi Kumar" }, { id: "p-ira", full_name: "Ira" }];
  const expires = new Date(2026, 11, 24, 18, 0).toISOString();
  const now = new Date(2026, 11, 17, 18, 0).getTime();
  assertEquals(claimLinkShortDate(expires), "24 Dec");
  assertEquals(claimLinkShortDate("not a date"), null);
  assertEquals(
    claimLinkInvitationRow({ target_participant_id: "p-ravi", expires_at: expires }, participants, now),
    { title: "Link for Ravi", subtitle: "Single use · expires 24 Dec", firstName: "Ravi" },
  );
  assertEquals(
    claimLinkInvitationRow({ target_participant_id: "p-ravi", expires_at: expires }, participants, now + 8 * 86_400_000)?.subtitle,
    "Single use · expired",
  );
  // Email, phone and open group links keep today's row; so does an unknown person.
  assertEquals(claimLinkInvitationRow({ target_participant_id: null, expires_at: expires }, participants, now), null);
  assertEquals(claimLinkInvitationRow({ expires_at: expires }, participants, now), null);
  assertEquals(claimLinkInvitationRow({ target_participant_id: "p-gone", expires_at: expires }, participants, now), null);
  assertEquals(claimLinkInvitationRow({ target_participant_id: "p-ravi", expires_at: expires }, undefined, now), null);
});

Deno.test("after a claim only that group's lists, members, balances and People home refresh", () => {
  assertEquals(inviteClaimedQueryKeys("goa").map((key) => JSON.stringify(key)), [
    queryKeys.groups,
    queryKeys.group("goa"),
    queryKeys.participants("goa"),
    queryKeys.balances("goa"),
    queryKeys.groupStats("goa"),
    ["balances", "all"],
  ].map((key) => JSON.stringify(key)));
});
