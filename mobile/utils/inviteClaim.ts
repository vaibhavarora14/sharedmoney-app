/**
 * "Invite claims a name" (redesign slice 9, #701 / #647), client side.
 *
 * Pure logic only (no React Native imports) so it runs under Deno tests:
 * - who gets the "Send <name> a link" entry point;
 * - the "Is that you?" join step's view model (allowed fields only);
 * - fixed copy for every server refusal. Server messages never reach the UI.
 *
 * Everything here is used only while the `invite_claim` flag is on.
 */
import { isHiddenLedger } from "../../shared/groupKind";
import type { InviteClaimPreview } from "./inviteHandoff";
import { personAccountStatus, type PersonAccountStatus } from "./personStatus";

// ---------------------------------------------------------------------------
// Entry point: "Send <name> a link"
// ---------------------------------------------------------------------------

/** Statuses that can get a link: people without an account yet. */
export const CLAIM_LINK_STATUSES: readonly PersonAccountStatus[] = ["name_only", "invited"];

export type ClaimLinkVisibilityInput = {
  /** The `invite_claim` client flag. */
  enabled: boolean;
  /** The signed-in viewer is a guest (guests never see it). */
  viewerIsGuest: boolean;
  /** The viewer is an active member of the person's group. */
  viewerIsActiveMember: boolean;
  /** From the shared person-status helper. */
  status: PersonAccountStatus | null;
  /** The person already has an account (never offered, whatever the status says). */
  hasAccount: boolean;
  /** Former people keep today's paths. */
  isFormer?: boolean;
  /** Hidden ledgers (1:1s and one-off bills) keep today's paths. */
  groupKind?: string | null;
};

/** Whether to show "Send <name> a link" for this person. */
export function canSendClaimLink(input: ClaimLinkVisibilityInput): boolean {
  if (input.enabled !== true) return false;
  if (input.viewerIsGuest || !input.viewerIsActiveMember) return false;
  if (input.hasAccount || input.isFormer) return false;
  if (isHiddenLedger(input.groupKind)) return false;
  return input.status !== null && CLAIM_LINK_STATUSES.includes(input.status);
}

/**
 * Status of a group participant row (members list), through the same helper
 * the People rows and Person screen use: an account means "joined", an
 * email means "invited", otherwise "name_only".
 */
export function participantAccountStatus(participant: {
  user_id?: string | null;
  email?: string | null;
}): PersonAccountStatus {
  return personAccountStatus({
    userId: participant.user_id ?? null,
    email: participant.email ?? null,
    groups: [],
  });
}

/** Visibility for a members-list row. */
export function canSendClaimLinkToParticipant(
  participant: { user_id?: string | null; email?: string | null; type: string },
  viewer: { enabled: boolean; viewerIsGuest: boolean; viewerIsActiveMember: boolean; groupKind?: string | null },
): boolean {
  return canSendClaimLink({
    ...viewer,
    status: participantAccountStatus(participant),
    hasAccount: Boolean(participant.user_id && participant.user_id.trim()),
    isFormer: participant.type === "former",
  });
}

/**
 * Person screen: whether the person is a former member of the group (or not
 * in its loaded participant list yet). Either way, no "Send <name> a link".
 */
export function claimLinkPersonIsFormer(
  participants: ReadonlyArray<{ id: string; type: string }> | null | undefined,
  participantId: string,
): boolean {
  const participant = (participants ?? []).find((entry) => entry.id === participantId);
  return !participant || participant.type === "former";
}

function firstName(name: string | null | undefined): string | null {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return null;
  return trimmed.split(/\s+/)[0] || trimmed;
}

/** Copy for the entry point and its sheet (matches 11-send-link where it applies). */
export function claimLinkCopy(personName: string | null | undefined, groupName: string | null | undefined) {
  const first = firstName(personName) ?? "them";
  const group = (groupName ?? "").trim() || "the group";
  return {
    entryLabel: `Send ${first} a link`,
    entryAccessibilityLabel: `Send ${first} a link to join ${group}`,
    entryHint: `${first} can join ${group} and see their own bills.`,
    title: `Send ${first} a link`,
    body: `${first} isn't on SharedMoney yet. With this link, ${first} signs in and joins ${group} as ${first}, with the bills already added for them.`,
    privacyNote: `${first} sees ${group} only after confirming it's them.`,
    validity: "The link works once and lasts 7 days. A new link replaces the old one.",
    shareLabel: "Share link",
    newLinkLabel: "Make a new link (the old one stops working)",
    newLinkAccessibilityLabel: `Make a new link for ${first}. The old link stops working.`,
    shareAccessibilityLabel: `Share a link with ${first}`,
    copyLabel: "Copy link",
    copyAccessibilityLabel: `Copy the link for ${first}`,
    copiedLabel: "Link copied",
    closeLabel: "Done",
    closeAccessibilityLabel: "Close",
  };
}

/** A named link lasts 7 days; the sheet stops reusing one a little before that. */
export const CLAIM_LINK_REUSE_MS = 7 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000;

export type CreatedClaimLink = { participantId: string; url: string; createdAt: number };

/**
 * The link the send-a-link sheet already made for this person, if it can
 * still be shared again. Reopening the sheet reuses it; only "Share a new
 * link" makes another one (which replaces it).
 */
export function reusableClaimLink(
  link: CreatedClaimLink | null | undefined,
  participantId: string,
  now: number,
): CreatedClaimLink | null {
  if (!link || link.participantId !== participantId) return null;
  const age = now - link.createdAt;
  return age >= 0 && age < CLAIM_LINK_REUSE_MS ? link : null;
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "24 Dec" (the app's day-month style), in the device's time zone. */
export function claimLinkShortDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`;
}

/**
 * Pending-invitations row for a link made for one named person: "Link for
 * Ravi" / "Single use · expires 24 Dec". Null for every other invitation
 * (email, phone, open group links) and when the person isn't in the list.
 */
export function claimLinkInvitationRow(
  invitation: { target_participant_id?: string | null; expires_at: string },
  participants: ReadonlyArray<{ id: string; full_name?: string | null }> | null | undefined,
  now: number,
): { title: string; subtitle: string; firstName: string } | null {
  const targetId = invitation.target_participant_id;
  if (!targetId) return null;
  const person = (participants ?? []).find((entry) => entry.id === targetId);
  const first = firstName(person?.full_name);
  if (!first) return null;
  const expires = new Date(invitation.expires_at).getTime();
  const when = claimLinkShortDate(invitation.expires_at);
  const subtitle = Number.isFinite(expires) && expires <= now
    ? "Single use · expired"
    : when
      ? `Single use · expires ${when}`
      : "Single use";
  return { title: `Link for ${first}`, subtitle, firstName: first };
}

/** Refusals from create_participant_invite_link, as fixed copy. */
export type ClaimLinkRefusal = "not_allowed" | "not_claimable" | "invite_claim_disabled" | "unavailable";

export function claimLinkRefusal(error: unknown): { reason: ClaimLinkRefusal; message: string } {
  const code = errorCode(error);
  if (code === "not_allowed" || code === "not_authenticated") {
    return { reason: "not_allowed", message: "You can't send a link for this group." };
  }
  if (code === "not_claimable") {
    return { reason: "not_claimable", message: "This person can't get a link anymore. They may have joined already." };
  }
  if (code === "invite_claim_disabled") {
    return { reason: "invite_claim_disabled", message: "Links for a person aren't available right now." };
  }
  return { reason: "unavailable", message: "Couldn't create the link. Check your connection and try again." };
}

// ---------------------------------------------------------------------------
// Join step: "Is that you?"
// ---------------------------------------------------------------------------

export type InviteClaimViewModel = {
  title: string;
  subtitle: string;
  question: string;
  body: string;
  /** One-letter placeholder for the person's avatar ("D?"). */
  placeholder: string;
  placeholderAccessibilityLabel: string;
  footnote: string;
  yesLabel: string;
  yesAccessibilityLabel: string;
  notMeLabel: string;
  notMeAccessibilityLabel: string;
  /** What "not me" does: join as yourself, without the named person's bills. */
  notMeNote: string;
  laterLabel: string;
  laterAccessibilityLabel: string;
};

function peopleSoFar(count: number): string {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (n === 0) return "No one has joined yet.";
  return n === 1 ? "1 person so far." : `${n} people so far.`;
}

/**
 * Built from the four allowed fields only: group name, the inviter's first
 * name, the placeholder name and the member count. Anything else on the
 * input (amounts, contacts, ids) is never read.
 */
export function inviteClaimViewModel(preview: Pick<
  InviteClaimPreview,
  "group_name" | "inviter_first_name" | "person_name" | "member_count"
>): InviteClaimViewModel {
  const group = (preview.group_name ?? "").trim() || "a group";
  const inviter = firstName(preview.inviter_first_name) ?? "Someone";
  const person = (preview.person_name ?? "").trim();
  const personFirst = firstName(person);
  const question = personFirst
    ? `${inviter} added someone called ${person}. Is that you?`
    : `${inviter} added someone to ${group}. Is that you?`;
  const body = personFirst
    ? `Say yes to take ${personFirst}'s place and see ${personFirst}'s bills and balance. Nothing is shown until you confirm.`
    : "Say yes to take their place and see their bills and balance. Nothing is shown until you confirm.";
  return {
    title: `${inviter} invited you to ${group}`,
    subtitle: peopleSoFar(preview.member_count),
    question,
    body,
    placeholder: personFirst ? `${personFirst.charAt(0).toLocaleUpperCase()}?` : "?",
    placeholderAccessibilityLabel: personFirst ? `${person}, not joined yet` : "Not joined yet",
    footnote: "Until you confirm, this shows only first names.",
    yesLabel: "Yes, that's me",
    yesAccessibilityLabel: personFirst ? `Yes, I'm ${person}` : "Yes, that's me",
    notMeLabel: personFirst ? `I'm not ${personFirst}` : "Not me",
    notMeAccessibilityLabel: personFirst
      ? `I'm not ${person}. Join ${group} as yourself, with no bills`
      : `Not me. Join ${group} as yourself, with no bills`,
    notMeNote: personFirst
      ? `Not ${personFirst}? You'll join as yourself, with no bills.`
      : "Not them? You'll join as yourself, with no bills.",
    laterLabel: "Later",
    laterAccessibilityLabel: "Decide later",
  };
}

// ---------------------------------------------------------------------------
// Join step refusals
// ---------------------------------------------------------------------------

/**
 * What the app does with a refusal while the flag is on:
 * - `link_unusable`: the one generic screen (invalid, used, cancelled and
 *   expired all look the same on purpose);
 * - `not_claimable`: fixed copy, same screen;
 * - `open_group`: already a member, open the group;
 * - `already_in_group`: has a place in the group already (fixed copy);
 * - `sign_in`: guests sign in first;
 * - `retry`: anything else (network). The invite stays saved.
 */
export type InviteClaimRefusalKind =
  | "link_unusable"
  | "not_claimable"
  | "open_group"
  | "already_in_group"
  | "sign_in"
  | "retry";

export type InviteClaimNotice = {
  kind: InviteClaimRefusalKind;
  title: string;
  message: string;
};

export const INVITE_LINK_UNUSABLE: InviteClaimNotice = Object.freeze({
  kind: "link_unusable",
  title: "This link can't be used anymore",
  message: "Ask for a new one.",
});

function errorCode(error: unknown): string {
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message?: unknown }).message ?? "");
  }
  return "";
}

/**
 * Fixed copy for a claim/redeem refusal. Accepts either the server's short
 * code (error.message) or an `InviteFailure.reason` from inviteHandoff.
 */
export function inviteClaimRefusal(error: unknown): InviteClaimNotice {
  const code = errorCode(error);
  switch (code) {
    case "invalid":
    case "used":
    case "cancelled":
    case "expired":
      return INVITE_LINK_UNUSABLE;
    case "not_claimable":
      return {
        kind: "not_claimable",
        title: "You can't join as this person",
        message: "Ask for a new link, or join as someone new from a fresh invite.",
      };
    case "already_member":
      return {
        kind: "already_in_group",
        title: "You already have a place in this group.",
        message: "Ask the person who invited you if something looks wrong.",
      };
    case "GUEST_SIGNIN_REQUIRED":
      return {
        kind: "sign_in",
        title: "Sign in to join.",
        message: "Sign in with your account to join this group.",
      };
    default:
      return {
        kind: "retry",
        title: "Couldn't join right now.",
        message: "Check your connection and open the link again to retry.",
      };
  }
}

/** Notices shown on the full screen (the rest are a banner or another flow). */
export function isInviteClaimScreenNotice(notice: InviteClaimNotice): boolean {
  return notice.kind === "link_unusable" || notice.kind === "not_claimable";
}

/** Short confirmation after a claim (names only, no amounts). */
export function inviteClaimedMessage(personName: string | null | undefined, groupName: string | null | undefined): string {
  const person = (personName ?? "").trim();
  const group = (groupName ?? "").trim();
  if (person && group) return `You're in ${group}. ${person}'s bills are now yours.`;
  if (group) return `You're in ${group}.`;
  return "You're in the group.";
}
