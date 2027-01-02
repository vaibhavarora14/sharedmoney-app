import { isAuthSessionMissingError } from "./authErrors";

export type UnauthorizedPolicy = "sign-out-local" | "throw";

type SignOutLocal = (options: {
  scope: "local";
}) => Promise<{ error: unknown | null }>;

export async function handleUnauthorizedResponse(
  policy: UnauthorizedPolicy = "sign-out-local",
  signOutLocal: SignOutLocal,
  /**
   * #818: decides (and records) whether this 401 may sign out. It returns
   * false when the request's identity is no longer confirmed, a refresh is
   * still running, or the token sent is not the one stored now.
   */
  shouldSignOut?: () => Promise<boolean>,
): Promise<never> {
  let allowed = policy === "sign-out-local";
  if (allowed && shouldSignOut) {
    try {
      allowed = await shouldSignOut();
    } catch {
      allowed = false;
    }
  }
  if (allowed) {
    try {
      const { error } = await signOutLocal({ scope: "local" });
      if (error && !isAuthSessionMissingError(error)) {
        // The request still resolves to the stable Unauthorized error below.
        // Callers should not receive provider-specific session details.
      }
    } catch {
      // A failed best-effort local sign-out must not obscure the 401 response.
    }
  }

  throw new Error("Unauthorized");
}
