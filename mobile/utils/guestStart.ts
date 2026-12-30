/**
 * Client for the guest-start Edge Function (#524).
 *
 * Guest sessions are minted server-side after a Cloudflare Turnstile check.
 * The client never calls supabase.auth.signInAnonymously directly; hosted
 * anonymous sign-up also refuses rows without a server-issued ticket.
 *
 * Platforms: Turnstile runs only on web here. iOS and Android have no
 * native-capable bot check yet, so they cannot start a guest and the
 * "Try it without an account" entry stays hidden there. See
 * docs/guest-start.md.
 *
 * Pure: no React Native imports, so Deno tests can run it.
 */
import { shouldRequestGuestCaptcha } from "./guestMode";
import { handleUpgradeRequired, type UpgradeTrigger } from "./upgradeRequired";

export const GUEST_START_UNAVAILABLE_MESSAGE =
  "Guest mode isn't available right now. Sign in to continue.";
export const GUEST_START_CAPTCHA_MESSAGE =
  "We couldn't verify this browser. Refresh the page and try again.";
export const GUEST_START_RATE_LIMIT_MESSAGE =
  "Too many guest sessions from this network. Try again later or sign in.";
export const GUEST_START_FAILED_MESSAGE =
  "Could not start a guest session. Try again.";
export const GUEST_START_NETWORK_MESSAGE =
  "Unable to connect. Check your internet connection and try again.";
export const GUEST_START_TIMEOUT_MESSAGE =
  "Request timed out. Check your connection and try again.";

export const GUEST_START_TIMEOUT_MS = 20_000;

export type GuestStartClientErrorCode =
  | "GUEST_START_UNAVAILABLE"
  | "CAPTCHA_FAILED"
  | "RATE_LIMITED"
  | "GUEST_START_FAILED"
  | "NETWORK_ERROR"
  | "TIMEOUT_ERROR";

export class GuestStartError extends Error {
  readonly code: GuestStartClientErrorCode;
  readonly status: number | null;

  constructor(message: string, code: GuestStartClientErrorCode, status: number | null = null) {
    super(message);
    this.name = "GuestStartError";
    this.code = code;
    this.status = status;
  }
}

export interface GuestStartTokens {
  access_token: string;
  refresh_token: string;
}

/** Web with a Turnstile site key only. Native has no Turnstile widget. */
export function canStartGuestSession(siteKey: string | undefined, platform: string): boolean {
  return shouldRequestGuestCaptcha(siteKey, platform);
}

function readCode(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

/** Map a non-2xx guest-start response to a user-facing error. */
export function guestStartErrorFromResponse(status: number, body: unknown): GuestStartError {
  const code = readCode(body);
  if (code === "GUEST_START_UNAVAILABLE" || status === 404) {
    return new GuestStartError(GUEST_START_UNAVAILABLE_MESSAGE, "GUEST_START_UNAVAILABLE", status);
  }
  if (code === "CAPTCHA_REQUIRED" || code === "CAPTCHA_FAILED") {
    return new GuestStartError(GUEST_START_CAPTCHA_MESSAGE, "CAPTCHA_FAILED", status);
  }
  if (code === "GUEST_START_RATE_LIMITED" || status === 429) {
    return new GuestStartError(GUEST_START_RATE_LIMIT_MESSAGE, "RATE_LIMITED", status);
  }
  if (status === 408 || status === 504) {
    return new GuestStartError(GUEST_START_TIMEOUT_MESSAGE, "TIMEOUT_ERROR", status);
  }
  return new GuestStartError(GUEST_START_FAILED_MESSAGE, "GUEST_START_FAILED", status);
}

/** Read `{ session: { access_token, refresh_token } }`. Anything else is a failure. */
export function parseGuestStartTokens(payload: unknown): GuestStartTokens {
  const session = payload && typeof payload === "object"
    ? (payload as { session?: unknown }).session
    : undefined;
  const s = (session && typeof session === "object" ? session : {}) as Record<string, unknown>;
  if (
    typeof s.access_token !== "string" || !s.access_token
    || typeof s.refresh_token !== "string" || !s.refresh_token
  ) {
    throw new GuestStartError(GUEST_START_FAILED_MESSAGE, "GUEST_START_FAILED", 200);
  }
  return { access_token: s.access_token, refresh_token: s.refresh_token };
}

/** POST { captchaToken } to guest-start and return the session tokens. */
export async function requestGuestStart(input: {
  apiUrl: string | undefined;
  captchaToken: string;
  appVersion?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** 426 from the server. Defaults to the app-wide update screen. */
  onUpgradeRequired?: UpgradeTrigger;
}): Promise<GuestStartTokens> {
  if (!input.apiUrl) {
    throw new GuestStartError(GUEST_START_UNAVAILABLE_MESSAGE, "GUEST_START_UNAVAILABLE");
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? GUEST_START_TIMEOUT_MS);

  try {
    let response: Response;
    try {
      response = await fetchImpl(`${input.apiUrl}/guest-start`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(input.appVersion ? { "X-App-Version": input.appVersion } : {}),
        },
        body: JSON.stringify({ captchaToken: input.captchaToken }),
        signal: controller.signal,
      });
    } catch (networkError) {
      const name = (networkError as { name?: string } | null)?.name ?? "";
      if (controller.signal.aborted || name === "AbortError" || name === "TimeoutError") {
        throw new GuestStartError(GUEST_START_TIMEOUT_MESSAGE, "TIMEOUT_ERROR");
      }
      throw new GuestStartError(GUEST_START_NETWORK_MESSAGE, "NETWORK_ERROR");
    }

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      // Too-old app: show the existing update screen (#804). The guest error
      // itself is unchanged.
      handleUpgradeRequired(response.status, payload, input.onUpgradeRequired);
      throw guestStartErrorFromResponse(response.status, payload);
    }
    return parseGuestStartTokens(payload);
  } finally {
    clearTimeout(timer);
  }
}

export type GuestStartFlowResult =
  | { ok: true }
  | { ok: false; stage: "unavailable" | "server" | "session"; error: Error };

/** A saved, resumable session as read back from persisted storage. */
export type SavedGuest = GuestStartTokens & { user: { id: string; is_anonymous?: boolean } };
/** Tokens recovered for one attempt, plus the guest user they belong to. */
export type GuestReceipt = { tokens: GuestStartTokens; guestId: string };
export type GuestStartLookupResult =
  | ({ status: "created" } & GuestReceipt)
  | { status: "unknown" | "not-created" };

/**
 * Guest start recovery (#817), implemented by utils/guestStartRecovery.ts.
 * Not wired into startGuestSession yet: integration is gated on #818.
 *
 * Local journal: the Turnstile proof and bearer session tokens are never
 * journaled. The per-attempt recovery proof, the server-signed claim window
 * and the ephemeral ECDH private key (JWK) stay in local storage only until
 * finish, so a lost reply or failed save can be looked up instead of
 * creating a second guest.
 *
 * claim durably reserves a fresh attempt before creation. lookup
 * distinguishes an authoritative non-creation ("not-created") from an
 * ambiguous one ("unknown"); neither authorizes another creation on the
 * same tap. install never overwrites a saved session. readSession returns a
 * validated, resumable session or null for absence, and throws on
 * unreadable storage. Writes honor abort before commit.
 */
export interface GuestStartRecovery {
  scope: object; // stable across renders for this install
  timeoutMs?: number;
  isCurrent(): boolean;
  readSession(): Promise<SavedGuest | null>;
  pending(): Promise<string | null>;
  claim(signal: AbortSignal): Promise<string | null>;
  create(id: string, proof: string, signal: AbortSignal): Promise<GuestReceipt>;
  lookup(id: string, signal: AbortSignal): Promise<GuestStartLookupResult>;
  install(
    id: string,
    tokens: GuestStartTokens,
    guestId: string,
    signal: AbortSignal,
  ): Promise<{ error: Error | null }>;
  finish(id: string, signal: AbortSignal): Promise<void>;
}

/**
 * The guest start sequence used by AuthContext.signInAnonymously:
 * platform gate → Turnstile token → guest-start → setSession.
 * Captcha widget errors are thrown to the caller (logged there).
 */
export async function startGuestSession(deps: {
  platform: string;
  siteKey: string | undefined;
  getCaptchaToken: () => Promise<string | undefined>;
  postGuestStart: (captchaToken: string) => Promise<GuestStartTokens>;
  setSession: (tokens: GuestStartTokens) => Promise<{ error: Error | null }>;
}): Promise<GuestStartFlowResult> {
  const unavailable = (): GuestStartFlowResult => ({
    ok: false,
    stage: "unavailable",
    error: new GuestStartError(GUEST_START_UNAVAILABLE_MESSAGE, "GUEST_START_UNAVAILABLE"),
  });

  if (!canStartGuestSession(deps.siteKey, deps.platform)) return unavailable();

  const captchaToken = await deps.getCaptchaToken();
  if (!captchaToken) return unavailable();

  let tokens: GuestStartTokens;
  try {
    tokens = await deps.postGuestStart(captchaToken);
  } catch (error) {
    if (error instanceof GuestStartError) return { ok: false, stage: "server", error };
    throw error;
  }

  const { error } = await deps.setSession(tokens);
  if (error) return { ok: false, stage: "session", error };
  return { ok: true };
}
