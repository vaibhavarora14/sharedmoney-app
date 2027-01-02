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
  confirmedShutdown = false;
  retryAfterSeconds?: number;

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
export function guestStartErrorFromResponse(
  status: number,
  body: unknown,
  retryAfter?: string | null,
): GuestStartError {
  const error = errorForResponse(status, body);
  const delay = retryAfter?.trim();
  if (delay && error.code === "RATE_LIMITED") {
    const seconds = /^\d+$/.test(delay) ? Number(delay)
      : /GMT$/i.test(delay) ? Math.ceil((Date.parse(delay) - Date.now()) / 1000) : 0;
    if (seconds > 0 && Number.isSafeInteger(seconds * 1000 + Date.now())) {
      error.retryAfterSeconds = seconds;
    }
  }
  return error;
}

function errorForResponse(status: number, body: unknown): GuestStartError {
  const code = readCode(body);
  if (code === "GUEST_START_UNAVAILABLE" || status === 404) {
    const error = new GuestStartError(GUEST_START_UNAVAILABLE_MESSAGE, "GUEST_START_UNAVAILABLE", status);
    error.confirmedShutdown = status === 404 && code === "GUEST_START_UNAVAILABLE";
    return error;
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
      if (controller.signal.aborted) {
        throw new GuestStartError(GUEST_START_TIMEOUT_MESSAGE, "TIMEOUT_ERROR");
      }
      payload = null;
    }

    if (!response.ok) {
      // Too-old app: show the existing update screen (#804). The guest error
      // itself is unchanged.
      handleUpgradeRequired(response.status, payload, input.onUpgradeRequired);
      throw guestStartErrorFromResponse(response.status, payload, response.headers?.get("Retry-After"));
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
 * startGuestSession uses it on web; the server gate decides whether it
 * applies (see withRecoveryFallback in guestStartFlow.ts).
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
  /** True once the server can no longer return this attempt's guest. */
  expired?(id: string): Promise<boolean>;
  /** Drop this attempt's local journal without telling the server. */
  forget?(id: string): Promise<void>;
}

const activeStarts = new WeakSet<object>();

function savedGuest(session: SavedGuest | null): session is SavedGuest {
  return Boolean(session?.user?.is_anonymous === true && session.user.id &&
    session.access_token && session.refresh_token);
}

async function recoverOrStart(
  recovery: GuestStartRecovery,
  verify: () => Promise<string | undefined>,
): Promise<GuestStartFlowResult> {
  const failed = (): GuestStartFlowResult => ({
    ok: false, stage: "session",
    error: new GuestStartError(GUEST_START_FAILED_MESSAGE, "GUEST_START_FAILED"),
  });
  if (activeStarts.has(recovery.scope)) return failed();
  activeStarts.add(recovery.scope);
  async function step<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!recovery.isCurrent()) throw new Error("Stale guest attempt");
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new GuestStartError(GUEST_START_TIMEOUT_MESSAGE, "TIMEOUT_ERROR"));
          controller.abort();
        }, recovery.timeoutMs ?? GUEST_START_TIMEOUT_MS);
      });
      const value = await Promise.race([run(controller.signal), timeout]);
      if (!recovery.isCurrent()) throw new Error("Stale guest attempt");
      return value;
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    const pending = await step(() => recovery.pending());
    const existing = await step(() => recovery.readSession());
    if (existing && !savedGuest(existing)) return failed();
    let id: string;
    let receipt: GuestReceipt;
    if (pending !== null) {
      if (!pending) return failed();
      id = pending;
      // Never post again on this tap. Once the server can no longer return
      // the guest, drop the attempt so a later manual tap can start afresh
      // instead of failing forever.
      const forgetIfExpired = async () => {
        if (await recovery.expired?.(id)) await recovery.forget?.(id);
      };
      let result: GuestStartLookupResult;
      try {
        result = await step(signal => recovery.lookup(id, signal));
      } catch (error) {
        // Only an answer from the server counts, never being offline.
        if (error instanceof GuestStartError && error.status !== null) await forgetIfExpired();
        throw error;
      }
      if (result.status !== "created") {
        if (result.status === "not-created" && !existing) await step(signal => recovery.finish(id, signal));
        if (result.status === "unknown") await forgetIfExpired();
        return failed();
      }
      receipt = result;
    } else {
      if (existing) return { ok: true };
      const proof = await step(verify);
      if (!proof) return failed();
      const claimed = await step(signal => recovery.claim(signal));
      if (!claimed || await step(() => recovery.pending()) !== claimed) return failed();
      id = claimed;
      receipt = await step(signal => recovery.create(id, proof, signal));
    }

    const { guestId, tokens } = receipt;
    if (!guestId) return failed();
    const pair = parseGuestStartTokens({ session: tokens });
    const saved = await step(() => recovery.readSession());
    if (await step(() => recovery.pending()) !== id) return failed();
    if (!saved) {
      const { error } = await step(signal => recovery.install(id, pair, guestId, signal));
      if (error) return failed();
    }
    // A successful SDK call alone does not prove that the next launch can resume.
    const readback = await step(() => recovery.readSession());
    if (!savedGuest(readback) || readback.user.id !== guestId ||
      readback.access_token !== pair.access_token || readback.refresh_token !== pair.refresh_token) return failed();
    await step(signal => recovery.finish(id, signal));
    return { ok: true };
  } catch (error) {
    // An ambiguous reply or persistence failure leaves the journal intact.
    if (error instanceof GuestStartError) return { ok: false, stage: "server", error };
    return failed();
  } finally {
    activeStarts.delete(recovery.scope);
  }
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
  recovery?: GuestStartRecovery;
  postGuestStart: (captchaToken: string) => Promise<GuestStartTokens>;
  setSession: (tokens: GuestStartTokens) => Promise<{ error: Error | null }>;
}): Promise<GuestStartFlowResult> {
  const unavailable = (): GuestStartFlowResult => ({
    ok: false,
    stage: "unavailable",
    error: new GuestStartError(GUEST_START_UNAVAILABLE_MESSAGE, "GUEST_START_UNAVAILABLE"),
  });

  if (!canStartGuestSession(deps.siteKey, deps.platform)) return unavailable();

  if (deps.recovery) return recoverOrStart(deps.recovery, deps.getCaptchaToken);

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
