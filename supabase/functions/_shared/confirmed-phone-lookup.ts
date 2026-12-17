/**
 * Finds an account by phone number using only its confirmed sign-in number:
 * auth.users.phone with phone_confirmed_at set (WhatsApp sign-in creates
 * accounts this way). The number saved on the profile (profiles.phone) is
 * contact information and never identifies an account on its own.
 *
 * Primary path: the service-role-only RPC get_user_id_by_confirmed_phone
 * (compares digits, matches auth.users.phone stored with or without '+').
 *
 * Until that RPC exists (edge functions deployed before the migration), the
 * lookup falls back to the accounts whose profile phone is this number and
 * keeps only one whose confirmed sign-in number is the same number.
 *
 * No imports, so it can be tested with stubs.
 */

export const CONFIRMED_PHONE_RPC = "get_user_id_by_confirmed_phone";

/** Profile rows read by the fallback, at most. */
export const FALLBACK_PROFILE_LIMIT = 10;

export type LookupError = { message: string; code?: string } | null;

export interface SignInPhone {
  phone?: string | null;
  phone_confirmed_at?: string | null;
}

export interface ConfirmedPhoneLookupDeps {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: LookupError }>;
  /** Ids of accounts whose profile phone equals this E.164 number. */
  profileIdsByPhone(phone: string, limit: number): Promise<string[]>;
  /** The account's sign-in number fields, or null if there is no account. */
  getSignInPhone(userId: string): Promise<SignInPhone | null>;
  /** Called when getSignInPhone fails for a fallback candidate. */
  onCandidateError?(error: unknown): void;
}

export function phoneDigits(phone: string | null | undefined): string {
  return (phone ?? "").replace(/\D/g, "");
}

/** True when `phone` is the account's confirmed sign-in number. */
export function isConfirmedSignInNumber(
  account: SignInPhone | null | undefined,
  phone: string,
): boolean {
  if (!account?.phone || !account.phone_confirmed_at) return false;
  const digits = phoneDigits(phone);
  return digits.length > 0 && phoneDigits(account.phone) === digits;
}

/** PostgREST / Postgres "function does not exist". */
export function isMissingFunctionError(error: LookupError): boolean {
  return error?.code === "PGRST202" || error?.code === "42883";
}

export async function lookupUserIdByConfirmedPhone(
  deps: ConfirmedPhoneLookupDeps,
  phone: string,
): Promise<string | null> {
  const trimmed = phone.trim();
  if (phoneDigits(trimmed).length === 0) return null;

  const { data, error } = await deps.rpc(CONFIRMED_PHONE_RPC, {
    p_phone: trimmed,
  });

  if (!error) {
    return typeof data === "string" && data.length > 0 ? data : null;
  }
  if (!isMissingFunctionError(error)) {
    throw new Error(`Failed to look up user by phone: ${error.message}`);
  }

  // Fallback while the RPC is not deployed yet.
  // A candidate whose account cannot be read (for example a deleted
  // account) is skipped; the other candidates are still checked.
  const candidates = await deps.profileIdsByPhone(trimmed, FALLBACK_PROFILE_LIMIT);
  for (const id of candidates) {
    let account: SignInPhone | null;
    try {
      account = await deps.getSignInPhone(id);
    } catch (error: unknown) {
      deps.onCandidateError?.(error);
      continue;
    }
    if (isConfirmedSignInNumber(account, trimmed)) return id;
  }
  return null;
}
