/**
 * The text shown under "Try it without an account" after a failed guest start
 * (#804). Only the six existing guest messages (guestStart.ts) are ever shown.
 * Raw developer or auth text, such as a Turnstile "Captcha failed to load" or
 * a Supabase setSession error, never reaches the screen: a session-step error
 * is only classified (rate limit, network, otherwise failed).
 *
 * Pure: no React Native imports, so Deno tests can run it.
 */
import {
  GUEST_START_CAPTCHA_MESSAGE,
  GUEST_START_FAILED_MESSAGE,
  GUEST_START_NETWORK_MESSAGE,
  GUEST_START_RATE_LIMIT_MESSAGE,
  GuestStartError,
} from "./guestStart";

export type GuestStartErrorStage = "captcha" | "session";

const STAGE_KEY = "guestStartStage";

/** Marks where a guest start failed so the screen can pick the right message. */
export function tagGuestStartStage(error: unknown, stage: GuestStartErrorStage): Error {
  const err = error instanceof Error ? error : new Error(GUEST_START_FAILED_MESSAGE);
  (err as Error & { [STAGE_KEY]?: GuestStartErrorStage })[STAGE_KEY] = stage;
  return err;
}

function stageOf(error: unknown): GuestStartErrorStage | undefined {
  if (!error || typeof error !== "object") return undefined;
  const stage = (error as { [STAGE_KEY]?: unknown })[STAGE_KEY];
  return stage === "captcha" || stage === "session" ? stage : undefined;
}

type ClassifiableError = { status?: unknown; code?: unknown; name?: unknown; message?: unknown };

function isRateLimited(error: ClassifiableError): boolean {
  if (error.status === 429) return true;
  const code = typeof error.code === "string" ? error.code : "";
  if (code === "over_request_rate_limit" || code === "too_many_requests") return true;
  const message = typeof error.message === "string" ? error.message.toLowerCase() : "";
  return message.includes("rate limit") || message.includes("too many");
}

function isNetworkFailure(error: ClassifiableError): boolean {
  if (error.name === "AuthRetryableFetchError") return true;
  const message = typeof error.message === "string" ? error.message.toLowerCase() : "";
  return (
    message.includes("failed to fetch") ||
    message.includes("network request failed") ||
    message.includes("networkerror")
  );
}

/** Maps a setSession failure to an existing guest message; never its own text. */
function sessionStageMessage(error: unknown): string {
  if (!error || typeof error !== "object") return GUEST_START_FAILED_MESSAGE;
  const err = error as ClassifiableError;
  if (isRateLimited(err)) return GUEST_START_RATE_LIMIT_MESSAGE;
  if (isNetworkFailure(err)) return GUEST_START_NETWORK_MESSAGE;
  return GUEST_START_FAILED_MESSAGE;
}

export function guestStartDisplayMessage(error: unknown): string {
  if (error instanceof GuestStartError) return error.message || GUEST_START_FAILED_MESSAGE;
  const stage = stageOf(error);
  if (stage === "session") return sessionStageMessage(error);
  if (stage === "captcha") return GUEST_START_CAPTCHA_MESSAGE;
  return GUEST_START_FAILED_MESSAGE;
}
