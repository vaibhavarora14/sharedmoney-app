import { Platform } from "react-native";
import { shouldRequestGuestCaptcha } from "./guestMode";

import {
  GuestStartError,
  GUEST_START_CAPTCHA_MESSAGE,
  GUEST_START_NETWORK_MESSAGE,
  GUEST_START_TIMEOUT_MESSAGE,
  GUEST_START_TIMEOUT_MS,
} from "./guestStart";

const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileApi {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      size: "invisible";
      callback: (token: string) => void;
      "error-callback": () => void;
      "expired-callback": () => void;
    },
  ) => string;
  remove: (id: string) => void;
}

function turnstileApi(): TurnstileApi | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { turnstile?: TurnstileApi }).turnstile;
}

/** One deadline covers script loading and the challenge, including a silent provider. */
export async function anonymousCaptchaToken(timeoutMs = GUEST_START_TIMEOUT_MS): Promise<string | undefined> {
  const siteKey = process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY?.trim();
  if (!siteKey || !shouldRequestGuestCaptcha(siteKey, Platform.OS) || typeof document === "undefined") {
    return undefined;
  }

  let script: HTMLScriptElement | undefined;
  let host: HTMLElement | undefined;
  let widget: string | undefined;
  let provider: TurnstileApi | undefined;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () =>
        reject(
          typeof navigator !== "undefined" && navigator.onLine === false
            ? new GuestStartError(GUEST_START_NETWORK_MESSAGE, "NETWORK_ERROR")
            : new GuestStartError(GUEST_START_CAPTCHA_MESSAGE, "CAPTCHA_FAILED"),
        );
      timer = setTimeout(() => reject(new GuestStartError(GUEST_START_TIMEOUT_MESSAGE, "TIMEOUT_ERROR")), timeoutMs);
      const render = () => {
        if (controller.signal.aborted || host) return;
        provider = turnstileApi();
        if (!provider) return fail();
        try {
          host = document.createElement("div");
          document.body.appendChild(host);
          widget = provider.render(host, {
            sitekey: siteKey,
            size: "invisible",
            callback: token => token ? resolve(token) : fail(),
            "error-callback": fail,
            "expired-callback": fail,
          });
        } catch {
          fail();
        }
      };
      if (turnstileApi()) return render();
      const existing = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SRC}"]`);
      const target = existing ?? document.createElement("script");
      target.addEventListener("load", render, { signal: controller.signal });
      target.addEventListener("error", fail, { signal: controller.signal });
      if (!existing) {
        script = target;
        script.src = TURNSTILE_SRC;
        script.async = true;
        document.head.appendChild(script);
      }
    });
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (!provider) script?.remove();
    try {
      if (widget) provider?.remove(widget);
    } catch {
      // Cleanup must not replace the verification result.
    }
    host?.remove();
  }
}
