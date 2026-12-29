/**
 * The text shown under "Try it without an account" after a failed guest start
 * (#804). Only the six existing guest messages (guestStart.ts) are shown, plus
 * the session-stage auth error AuthContext already maps. Raw developer text,
 * such as a Turnstile "Captcha failed to load", never reaches the screen.
 *
 * Pure: no React Native imports, so Deno tests can run it.
 */
import {
  GUEST_START_CAPTCHA_MESSAGE,
  GUEST_START_FAILED_MESSAGE,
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

export function guestStartDisplayMessage(error: unknown): string {
  if (error instanceof GuestStartError) return error.message || GUEST_START_FAILED_MESSAGE;
  const stage = stageOf(error);
  if (stage === "session") {
    return (error as Error).message || GUEST_START_FAILED_MESSAGE;
  }
  if (stage === "captcha") return GUEST_START_CAPTCHA_MESSAGE;
  return GUEST_START_FAILED_MESSAGE;
}
