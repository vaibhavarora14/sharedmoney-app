/**
 * "Invite claims a name" (redesign slice 9, #701 / #647), client side.
 *
 * Pure logic only (no React Native imports) so it runs under Deno tests:
 * - who gets the "Send <name> a link" entry point;
 * - the "Is that you?" join step's view model (allowed fields only);
 * - fixed copy for every server refusal. Server messages never reach the UI.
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
  /** The `invite_claim` server switch (off while loading or after an error). */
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
): { title: string; subtitle: string; subtitleParts: string[]; firstName: string } | null {
  const targetId = invitation.target_participant_id;
  if (!targetId) return null;
  const person = (participants ?? []).find((entry) => entry.id === targetId);
  const first = firstName(person?.full_name);
  if (!first) return null;
  const expires = new Date(invitation.expires_at).getTime();
  const when = claimLinkShortDate(invitation.expires_at);
  // #749: the pieces are drawn as separate runs, so a wrap never leaves the
  // "·" at the end or start of a line; `subtitle` is the one-line text (and
  // the screen-reader label).
  const subtitleParts = Number.isFinite(expires) && expires <= now
    ? ["Single use", "expired"]
    : when
      ? ["Single use", `expires ${when}`]
      : ["Single use"];
  return {
    title: `Link for ${first}`,
    subtitle: subtitleParts.join(" · "),
    subtitleParts,
    firstName: first,
  };
}

// ---------------------------------------------------------------------------
// Used links for one named person (#737)
// ---------------------------------------------------------------------------

/** Used links for one person stay in the invitations area for 7 days. */
export const CLAIM_LINK_HISTORY_MS = 7 * 24 * 60 * 60 * 1000;

export type ClaimLinkHistoryInvitation = {
  id?: string;
  status?: string | null;
  email?: string | null;
  phone?: string | null;
  expires_at?: string | null;
  accepted_at?: string | null;
  max_uses?: number | null;
  uses_count?: number | null;
  target_participant_id?: string | null;
  /** Missing on older servers. */
  claimed_person_name?: string | null;
  /** User id of the account that used the link. Missing on older servers. */
  accepted_by?: string | null;
};

export type ClaimLinkHistoryPerson = {
  id: string;
  full_name?: string | null;
  user_id?: string | null;
  type?: string | null;
};

export type ClaimLinkHistoryRow =
  | {
    kind: "claimed";
    participantId: string;
    title: string;
    subtitle: string;
    /** Display only: the subtitle as pieces (#749); `subtitle` stays the one-line text. */
    subtitleParts: string[];
    accessibilityLabel: string;
  }
  | {
    kind: "not_me";
    participantId: string;
    /** The person's first name ("Dev"). */
    firstName: string;
    title: string;
    subtitle: string;
    /** Display only (#749): ["Charlie joined as themselves", "Dev hasn't joined yet"]. */
    subtitleParts: string[];
    accessibilityLabel: string;
    /** No pending, unexpired link for the person exists (the viewer check is separate). */
    canOfferNewLink: boolean;
    newLinkLabel: string;
    newLinkAccessibilityLabel: string;
  };

const EMAIL_LIKE = /@/;
const PHONE_LIKE = /^\+?[0-9][0-9 ()-]{5,}$/;

/** A first name that is never an email or a phone number. */
function safeFirstName(name: string | null | undefined): string | null {
  const trimmed = (name ?? "").trim();
  if (!trimmed || EMAIL_LIKE.test(trimmed) || PHONE_LIKE.test(trimmed)) return null;
  return firstName(trimmed);
}

function hasAccount(person: ClaimLinkHistoryPerson): boolean {
  return typeof person.user_id === "string" && person.user_id.trim().length > 0;
}

function timeOf(iso: string | null | undefined): number {
  const value = iso ? new Date(iso).getTime() : Number.NaN;
  return Number.isFinite(value) ? value : Number.NaN;
}

/** A targeted link with status "accepted" and a usable accepted_at. */
function usedLinkTime(invitation: ClaimLinkHistoryInvitation): number | null {
  if (!invitation.target_participant_id || invitation.email || invitation.phone) return null;
  if (invitation.status !== "accepted") return null;
  const accepted = timeOf(invitation.accepted_at);
  return Number.isNaN(accepted) ? null : accepted;
}

/**
 * Invitations-area row for a link made for one named person that was used in
 * the last 7 days. Decided from the list data only:
 * - claimed: the link now points at a person with an account, so "<account>
 *   joined as <name>" (or "... with a link for one person" when the server
 *   has no name for it). When `accepted_by` names a different account, the
 *   link was a normal join by someone else, so no row;
 * - not_me: the person still has no account and is not former, so the link
 *   was redeemed as a normal join and the person hasn't joined yet. The
 *   joiner's first name comes from `accepted_by` in `accountNames`, else
 *   "Someone".
 * Null for pending, cancelled and expired links, links older than 7 days,
 * other invitations, and people who are gone or former. When `invitations`
 * holds more than one used link for the same person, only the latest one gets
 * a row (a claim keeps older used links pointing at the account).
 *
 * `accountNames` maps user ids to account (profile) names: after a claim the
 * person row keeps the claimed name, so the row reads the account's own name
 * from here. Without one, a name equal to the claimed name reads "Someone".
 */
export function claimLinkHistoryRow(
  invitation: ClaimLinkHistoryInvitation,
  participants: ReadonlyArray<ClaimLinkHistoryPerson> | null | undefined,
  now: number,
  options: {
    invitations?: ReadonlyArray<ClaimLinkHistoryInvitation>;
    accountNames?: Readonly<Record<string, string | null | undefined>>;
  } = {},
): ClaimLinkHistoryRow | null {
  const invitations = options.invitations ?? [];
  const accepted = usedLinkTime(invitation);
  if (accepted === null || now - accepted > CLAIM_LINK_HISTORY_MS) return null;
  const targetId = invitation.target_participant_id as string;
  const newer = invitations.some((other) => {
    if (other === invitation || other.target_participant_id !== targetId) return false;
    if (invitation.id && other.id === invitation.id) return false;
    const otherAccepted = usedLinkTime(other);
    return otherAccepted !== null && otherAccepted > accepted;
  });
  if (newer) return null;

  const person = (participants ?? []).find((entry) => entry.id === targetId);
  if (!person || person.type === "former") return null;

  if (hasAccount(person)) {
    // Someone else used the link and joined as themselves; this person got an
    // account another way later. Older functions omit accepted_by.
    if (typeof invitation.accepted_by === "string" && invitation.accepted_by !== person.user_id) {
      return null;
    }
    const claimed = safeFirstName(invitation.claimed_person_name);
    const profileFirst = safeFirstName(options.accountNames?.[person.user_id as string]);
    const rowFirst = safeFirstName(person.full_name);
    const who = profileFirst
      ?? (rowFirst && (!claimed || rowFirst.toLowerCase() !== claimed.toLowerCase()) ? rowFirst : null)
      ?? "Someone";
    const when = claimLinkShortDate(invitation.accepted_at as string);
    const title = claimed ? `${who} joined as ${claimed}` : `${who} joined with a link for one person`;
    const subtitle = when ?? "Joined";
    return {
      kind: "claimed",
      participantId: person.id,
      title,
      subtitle,
      subtitleParts: [subtitle],
      accessibilityLabel: `${title}. ${subtitle}`,
    };
  }

  const first = safeFirstName(person.full_name);
  if (!first) return null;
  const pending = invitations.some((other) =>
    other.target_participant_id === targetId
    && other.status === "pending"
    && !(timeOf(other.expires_at) <= now)
  );
  const acceptedBy = typeof invitation.accepted_by === "string" ? invitation.accepted_by : null;
  const joiner = (acceptedBy ? safeFirstName(options.accountNames?.[acceptedBy]) : null) ?? "Someone";
  const title = `Link for ${first} was used`;
  // #749: drawn as separate pieces so a wrap at 320 px never starts a line
  // with the "·"; `subtitle` stays the one-line text.
  const subtitleParts = [`${joiner} joined as themselves`, `${first} hasn't joined yet`];
  const subtitle = subtitleParts.join(" · ");
  return {
    kind: "not_me",
    participantId: person.id,
    firstName: first,
    title,
    subtitle,
    subtitleParts,
    accessibilityLabel: `${title}. ${joiner} joined as themselves. ${first} hasn't joined yet`,
    canOfferNewLink: !pending,
    newLinkLabel: "Send a new link",
    newLinkAccessibilityLabel: `Send ${first} a new link`,
  };
}

/**
 * Person screen: "Joined as Ravi · 18 Dec" for a person
 * with an account who claimed a named person in this group with a link.
 * Null when no claimed link with a stored name points at them.
 */
export function claimedAsLine(
  invitations: ReadonlyArray<ClaimLinkHistoryInvitation> | null | undefined,
  participantId: string | null | undefined,
): string | null {
  if (!participantId) return null;
  let best: { name: string; at: number; iso: string } | null = null;
  for (const invitation of invitations ?? []) {
    if (invitation.target_participant_id !== participantId || invitation.status !== "accepted") continue;
    const name = safeFirstName(invitation.claimed_person_name);
    const at = timeOf(invitation.accepted_at);
    if (!name || Number.isNaN(at)) continue;
    if (!best || at > best.at) best = { name, at, iso: invitation.accepted_at as string };
  }
  if (!best) return null;
  const when = claimLinkShortDate(best.iso);
  return when ? `Joined as ${best.name} · ${when}` : `Joined as ${best.name}`;
}

/**
 * #742: a group People row for a member who joined by claiming a named
 * person. The row is titled with the account name; the one detail line is
 * the Person screen's "Joined as <name> · <date>". Null for everyone else
 * (unclaimed people and members who were never a named person), whose rows
 * stay as they are.
 */
export function claimedMemberRow(
  invitations: ReadonlyArray<ClaimLinkHistoryInvitation> | null | undefined,
  person: { id: string; user_id?: string | null },
  accountName: string | null | undefined,
): { title: string; detail: string; accessibilityLabel: string } | null {
  if (!person.user_id) return null;
  const title = (accountName ?? "").trim();
  if (!title) return null;
  const detail = claimedAsLine(invitations, person.id);
  if (!detail) return null;
  // Screen readers get both full names, even when the row truncates them.
  let fullName = "";
  let latest = Number.NEGATIVE_INFINITY;
  for (const invitation of invitations ?? []) {
    if (invitation.target_participant_id !== person.id || invitation.status !== "accepted") continue;
    const at = timeOf(invitation.accepted_at);
    const name = (invitation.claimed_person_name ?? "").trim();
    if (!name || !safeFirstName(name) || Number.isNaN(at) || at <= latest) continue;
    latest = at;
    fullName = name;
  }
  const when = Number.isFinite(latest) ? claimLinkShortDate(new Date(latest).toISOString()) : null;
  return {
    title,
    detail,
    accessibilityLabel: `${title}, joined as ${fullName}${when ? ` on ${when}` : ""}`,
  };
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
