/**
 * Response mapping for POST /invitations/:id/accept.
 *
 * public.accept_group_invitation raises 42501 when the invitation cannot be
 * accepted for this account (for example a phone invitation whose number is
 * not the account's confirmed sign-in number). That becomes a 403 with fixed
 * copy; the database message is not passed on. Other errors keep the
 * existing handling.
 *
 * No imports, so it can be tested with stubs.
 */

export const INVITATION_NOT_ACCEPTABLE_MESSAGE =
  "This invitation can't be accepted from this account.";

export type AcceptInvitationError = { message: string; code?: string } | null;

export interface AcceptInvitationRefusal {
  status: 403;
  code: "PERMISSION_DENIED";
  message: string;
}

export function acceptInvitationRefusal(
  error: AcceptInvitationError,
): AcceptInvitationRefusal | null {
  if (error?.code !== "42501") return null;
  return {
    status: 403,
    code: "PERMISSION_DENIED",
    message: INVITATION_NOT_ACCEPTABLE_MESSAGE,
  };
}
