import { assert, assertEquals, assertStrictEquals } from "jsr:@std/assert@1";
import {
  canSendClaimLink,
  canSendClaimLinkToParticipant,
  CLAIM_LINK_HISTORY_MS,
  CLAIM_LINK_REUSE_MS,
  claimedAsLine,
  claimedMemberRow,
  claimLinkHistoryRow,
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

Deno.test("entry point: hidden while the invite_claim server switch is off", () => {
  assertEquals(canSendClaimLink({ ...viewer, enabled: false, status: "name_only", hasAccount: false }), false);
  assertEquals(canSendClaimLink({ ...viewer, enabled: false, status: "invited", hasAccount: false }), false);
  assertEquals(canSendClaimLinkToParticipant({ user_id: null, email: null, type: "member" }, { ...viewer, enabled: false }), false);
  assertEquals(canSendClaimLinkToParticipant({ user_id: null, email: null, type: "member" }, viewer), true);
});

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

Deno.test("entry point: shown with the server switch on and no PostHog flag; hidden for guests, non-members, former people and hidden ledgers", () => {
  const base = { status: "name_only" as const, hasAccount: false };
  assertEquals(canSendClaimLink({ ...viewer, ...base }), true);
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
    {
      title: "Link for Ravi",
      subtitle: "Single use · expires 24 Dec",
      subtitleParts: ["Single use", "expires 24 Dec"],
      firstName: "Ravi",
    },
  );
  assertEquals(
    claimLinkInvitationRow({ target_participant_id: "p-ravi", expires_at: expires }, participants, now + 8 * 86_400_000)?.subtitleParts,
    ["Single use", "expired"],
  );
  assertEquals(
    claimLinkInvitationRow({ target_participant_id: "p-ravi", expires_at: "not a date" }, participants, now)?.subtitleParts,
    ["Single use"],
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

// --- Used links for one person (#737) --------------------------------------

const H_NOW = Date.parse("2026-12-18T12:00:00Z");
const H_DAY = 24 * 60 * 60 * 1000;
const hAgo = (days: number) => new Date(H_NOW - days * H_DAY).toISOString();
const H_PEOPLE = [
  { id: "p-ravi", user_id: "u-bob", full_name: "Bob Sharma", type: "member" },
  { id: "p-dev", user_id: null, full_name: "Dev Mehta", type: "member" },
  { id: "p-old", user_id: null, full_name: "Old Friend", type: "former" },
  { id: "p-mail", user_id: "u-x", full_name: "someone@example.test", type: "member" },
];
const claimedLink = {
  id: "inv-ravi",
  status: "accepted",
  expires_at: hAgo(-6),
  accepted_at: hAgo(1),
  max_uses: 1,
  uses_count: 1,
  target_participant_id: "p-ravi",
  claimed_person_name: "Ravi Kumar",
};
const notMeLink = { ...claimedLink, id: "inv-dev", target_participant_id: "p-dev", claimed_person_name: null };
const shortDate = (iso: string) => claimLinkShortDate(iso);

Deno.test("claimLinkHistoryRow: claimed link with a stored name", () => {
  const row = claimLinkHistoryRow(claimedLink, H_PEOPLE, H_NOW);
  assertEquals(row, {
    kind: "claimed",
    participantId: "p-ravi",
    title: "Bob joined as Ravi",
    subtitle: `${shortDate(claimedLink.accepted_at)}`,
    subtitleParts: [`${shortDate(claimedLink.accepted_at)}`],
    accessibilityLabel: `Bob joined as Ravi. ${shortDate(claimedLink.accepted_at)}`,
  });
});

Deno.test("claimLinkHistoryRow: claimed link without a stored name (null or missing)", () => {
  for (const link of [{ ...claimedLink, claimed_person_name: null }, (({ claimed_person_name: _, ...rest }) => rest)(claimedLink)]) {
    const row = claimLinkHistoryRow(link, H_PEOPLE, H_NOW);
    assertEquals(row?.kind, "claimed");
    assertEquals(row?.title, "Bob joined with a link for one person");
  }
  // After a claim the person row keeps the claimed name; the account name comes from accountNames.
  const merged = [{ ...H_PEOPLE[0], full_name: "Ravi Kumar" }];
  assertEquals(claimLinkHistoryRow(claimedLink, merged, H_NOW)?.title, "Someone joined as Ravi");
  assertEquals(
    claimLinkHistoryRow(claimedLink, merged, H_NOW, { accountNames: { "u-bob": "Bob Sharma" } })?.title,
    "Bob joined as Ravi",
  );
  // An account name that looks like an email is never shown.
  const masked = claimLinkHistoryRow({ ...claimedLink, target_participant_id: "p-mail" }, H_PEOPLE, H_NOW);
  assertEquals(masked?.title, "Someone joined as Ravi");
});

Deno.test("claimLinkHistoryRow: Not me with and without a newer pending link", () => {
  const row = claimLinkHistoryRow(notMeLink, H_PEOPLE, H_NOW, { invitations: [notMeLink] });
  assert(row && row.kind === "not_me");
  assertEquals(row.title, "Link for Dev was used");
  assertEquals(row.subtitle, "Someone joined as themselves · Dev hasn't joined yet");
  // #749: display-only pieces; the joined form is still the subtitle.
  assertEquals(row.subtitleParts, ["Someone joined as themselves", "Dev hasn't joined yet"]);
  assertEquals(row.subtitleParts.join(" · "), row.subtitle);
  assertEquals(row.accessibilityLabel, "Link for Dev was used. Someone joined as themselves. Dev hasn't joined yet");
  assertEquals(row.canOfferNewLink, true);
  assertEquals(row.newLinkLabel, "Send a new link");
  assertEquals(row.newLinkAccessibilityLabel, "Send Dev a new link");

  const pending = { id: "inv-dev-2", status: "pending", expires_at: hAgo(-6), max_uses: 1, uses_count: 0, target_participant_id: "p-dev" };
  const withPending = claimLinkHistoryRow(notMeLink, H_PEOPLE, H_NOW, { invitations: [notMeLink, pending] });
  assert(withPending && withPending.kind === "not_me");
  assertEquals(withPending.canOfferNewLink, false);
  // An expired pending link doesn't count.
  const stale = { ...pending, expires_at: hAgo(1) };
  const withStale = claimLinkHistoryRow(notMeLink, H_PEOPLE, H_NOW, { invitations: [notMeLink, stale] });
  assert(withStale && withStale.kind === "not_me");
  assertEquals(withStale.canOfferNewLink, true);
  // Only status "accepted" counts as used: a pending link stays a pending row, even with no uses left.
  assertStrictEquals(claimLinkHistoryRow({ ...notMeLink, status: "pending" }, H_PEOPLE, H_NOW), null);
});

Deno.test("claimLinkHistoryRow: Not me names who used the link from accepted_by", () => {
  const used = { ...notMeLink, accepted_by: "u-charlie" };
  const names = { "u-charlie": "Charlie Brown", "u-bob": "Bob Sharma" };
  const row = claimLinkHistoryRow(used, H_PEOPLE, H_NOW, { accountNames: names });
  assert(row && row.kind === "not_me");
  assertEquals(row.title, "Link for Dev was used");
  assertEquals(row.subtitle, "Charlie joined as themselves · Dev hasn't joined yet");
  assertEquals(row.subtitleParts, ["Charlie joined as themselves", "Dev hasn't joined yet"]);
  assertEquals(row.accessibilityLabel, "Link for Dev was used. Charlie joined as themselves. Dev hasn't joined yet");
  assertEquals(row.newLinkLabel, "Send a new link");

  // Fallback "Someone": accepted_by absent (older server), null, unknown, or no accountNames.
  const someone = "Someone joined as themselves · Dev hasn't joined yet";
  for (const [link, opts] of [
    [notMeLink, { accountNames: names }],
    [{ ...notMeLink, accepted_by: null }, { accountNames: names }],
    [{ ...notMeLink, accepted_by: "u-unknown" }, { accountNames: names }],
    [used, {}],
    [{ ...used, accepted_by: "" }, { accountNames: { "": "Charlie" } }],
  ] as const) {
    assertEquals(claimLinkHistoryRow(link, H_PEOPLE, H_NOW, opts)?.subtitle, someone);
  }

  // An email-like or phone-like account name is never shown as the joiner.
  for (const value of ["charlie@example.test", "+91 98765 43210", "9876543210", "   ", null]) {
    const masked = claimLinkHistoryRow(used, H_PEOPLE, H_NOW, { accountNames: { "u-charlie": value } });
    assert(masked && masked.kind === "not_me");
    assertEquals(masked.subtitle, someone, String(value));
    assertEquals(masked.subtitleParts, ["Someone joined as themselves", "Dev hasn't joined yet"], String(value));
    assertEquals(masked.accessibilityLabel, "Link for Dev was used. Someone joined as themselves. Dev hasn't joined yet");
    assert(!/@|\d{5,}/.test(`${masked.title} ${masked.subtitle} ${masked.accessibilityLabel}`));
  }
});

Deno.test("claimLinkHistoryRow: claimed subtitle is the date alone", () => {
  const row = claimLinkHistoryRow({ ...claimedLink, accepted_at: "2026-12-18T09:00:00Z" }, H_PEOPLE, Date.parse("2026-12-18T12:00:00Z"));
  assertEquals(row?.subtitle, "18 Dec");
  assertEquals(row?.subtitleParts, ["18 Dec"], "one piece, no separator");
  assertEquals(row?.accessibilityLabel, "Bob joined as Ravi. 18 Dec");
});

Deno.test("claimLinkHistoryRow: exact 7-day boundary", () => {
  const at = (ms: number) => ({ ...notMeLink, accepted_at: new Date(H_NOW - ms).toISOString() });
  assertEquals(CLAIM_LINK_HISTORY_MS, 7 * H_DAY);
  assertEquals(claimLinkHistoryRow(at(CLAIM_LINK_HISTORY_MS), H_PEOPLE, H_NOW)?.kind, "not_me");
  assertEquals(claimLinkHistoryRow(at(CLAIM_LINK_HISTORY_MS - 1), H_PEOPLE, H_NOW)?.kind, "not_me");
  assertStrictEquals(claimLinkHistoryRow(at(CLAIM_LINK_HISTORY_MS + 1), H_PEOPLE, H_NOW), null);
});

Deno.test("claimLinkHistoryRow: pending, cancelled, expired, old, untargeted and former are hidden; pending rows keep claimLinkInvitationRow", () => {
  const pending = { ...claimedLink, status: "pending", uses_count: 0, accepted_at: null };
  assertStrictEquals(claimLinkHistoryRow(pending, H_PEOPLE, H_NOW), null);
  assertEquals(claimLinkInvitationRow({ ...pending, expires_at: "2026-12-24T10:00:00Z" }, H_PEOPLE, H_NOW), {
    title: "Link for Bob",
    subtitle: "Single use · expires 24 Dec",
    subtitleParts: ["Single use", "expires 24 Dec"],
    firstName: "Bob",
  });
  for (const status of ["cancelled", "expired"]) {
    assertStrictEquals(claimLinkHistoryRow({ ...notMeLink, status }, H_PEOPLE, H_NOW), null, status);
  }
  assertStrictEquals(claimLinkHistoryRow({ ...notMeLink, accepted_at: hAgo(8) }, H_PEOPLE, H_NOW), null);
  assertStrictEquals(claimLinkHistoryRow({ ...notMeLink, accepted_at: new Date(H_NOW - CLAIM_LINK_HISTORY_MS - 1).toISOString() }, H_PEOPLE, H_NOW), null);
  assert(claimLinkHistoryRow({ ...notMeLink, accepted_at: new Date(H_NOW - CLAIM_LINK_HISTORY_MS).toISOString() }, H_PEOPLE, H_NOW));
  assertStrictEquals(claimLinkHistoryRow({ ...notMeLink, accepted_at: null }, H_PEOPLE, H_NOW), null);
  assertStrictEquals(claimLinkHistoryRow({ ...notMeLink, target_participant_id: null }, H_PEOPLE, H_NOW), null);
  assertStrictEquals(claimLinkHistoryRow({ ...notMeLink, target_participant_id: "p-old" }, H_PEOPLE, H_NOW), null);
  assertStrictEquals(claimLinkHistoryRow({ ...notMeLink, target_participant_id: "p-gone" }, H_PEOPLE, H_NOW), null);
  // Flag off: GroupDetailsScreen passes no participants, so nothing shows.
  assertStrictEquals(claimLinkHistoryRow(claimedLink, undefined, H_NOW), null);
});

Deno.test("claimLinkHistoryRow: only the latest used link for a person gets a row", () => {
  // After a claim, an older "Not me" link also points at the account; it must not read "Bob joined as ...".
  const older = { ...notMeLink, id: "inv-old", target_participant_id: "p-ravi", accepted_at: hAgo(3) };
  const all = [older, claimedLink];
  assertStrictEquals(claimLinkHistoryRow(older, H_PEOPLE, H_NOW, { invitations: all }), null);
  assertEquals(claimLinkHistoryRow(claimedLink, H_PEOPLE, H_NOW, { invitations: all })?.title, "Bob joined as Ravi");
});

Deno.test("claimLinkHistoryRow: a link used by someone else is not a claim when the person later has an account", () => {
  // Charlie joined as themselves; Ravi's row got Bob's account another way later.
  const usedByOther = { ...claimedLink, claimed_person_name: null, accepted_by: "u-charlie" };
  assertStrictEquals(claimLinkHistoryRow(usedByOther, H_PEOPLE, H_NOW), null);
  const names = { "u-bob": "Bob Sharma", "u-charlie": "Charlie Brown" };
  assertStrictEquals(claimLinkHistoryRow(usedByOther, H_PEOPLE, H_NOW, { accountNames: names }), null);
  // The account that used the link is the person's own: still a claim.
  const claimedByBob = { ...claimedLink, accepted_by: "u-bob" };
  assertEquals(claimLinkHistoryRow(claimedByBob, H_PEOPLE, H_NOW)?.title, "Bob joined as Ravi");
});

Deno.test("claimLinkHistoryRow: without accepted_by (older function) a person with an account reads as claimed", () => {
  for (const link of [claimedLink, { ...claimedLink, accepted_by: null }]) {
    const row = claimLinkHistoryRow(link, H_PEOPLE, H_NOW);
    assertEquals(row?.kind, "claimed");
    assertEquals(row?.title, "Bob joined as Ravi");
  }
});

Deno.test("claimedAsLine: newest claimed link with a name for this person", () => {
  assertEquals(claimedAsLine([claimedLink], "p-ravi"), `Joined as Ravi · ${shortDate(claimedLink.accepted_at)}`);
  const newer = { ...claimedLink, id: "n", accepted_at: hAgo(0.5), claimed_person_name: "Rav" };
  assertEquals(claimedAsLine([claimedLink, newer], "p-ravi"), `Joined as Rav · ${shortDate(newer.accepted_at)}`);
  assertStrictEquals(claimedAsLine([claimedLink], "p-dev"), null);
  assertStrictEquals(claimedAsLine([{ ...claimedLink, claimed_person_name: null }], "p-ravi"), null);
  assertStrictEquals(claimedAsLine([{ ...claimedLink, claimed_person_name: "ravi@example.test" }], "p-ravi"), null);
  assertStrictEquals(claimedAsLine([{ ...claimedLink, status: "cancelled" }], "p-ravi"), null);
  assertStrictEquals(claimedAsLine(undefined, "p-ravi"), null);
  assertStrictEquals(claimedAsLine([claimedLink], null), null);
});

Deno.test("claimedMemberRow (#742): account name title, one Joined as line, both names for screen readers", () => {
  const when = shortDate(claimedLink.accepted_at);
  const link = { ...claimedLink, claimed_person_name: "Ravi Kumar" };
  assertEquals(claimedMemberRow([link], { id: "p-ravi", user_id: "u-bob" }, "Bob Sharma"), {
    title: "Bob Sharma",
    detail: `Joined as Ravi · ${when}`,
    accessibilityLabel: `Bob Sharma, joined as Ravi Kumar on ${when}`,
  });
  // Unclaimed named person (no account), never a named person, or no account name: today's row.
  assertStrictEquals(claimedMemberRow([link], { id: "p-ravi", user_id: null }, "Bob Sharma"), null);
  assertStrictEquals(claimedMemberRow([link], { id: "p-asha", user_id: "u-asha" }, "Asha"), null);
  assertStrictEquals(claimedMemberRow([link], { id: "p-ravi", user_id: "u-bob" }, "  "), null);
  assertStrictEquals(claimedMemberRow(undefined, { id: "p-ravi", user_id: "u-bob" }, "Bob Sharma"), null);
  assertStrictEquals(claimedMemberRow([{ ...link, status: "pending" }], { id: "p-ravi", user_id: "u-bob" }, "Bob Sharma"), null);
});
