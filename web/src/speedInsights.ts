import { injectSpeedInsights } from "@vercel/speed-insights";
import { sanitizeSpeedInsightsVital } from "../../shared/webVitalsPrivacy";

/**
 * Register the browser reporter only for builds that serve the Vercel endpoint.
 * Cloudflare builds use a separate bundle and do not serve this script.
 * Do not pass `route`: the script keeps the original route and only replaces
 * href with the URL returned from `beforeSend`.
 */
export function enableSpeedInsights(): void {
  if (typeof window === "undefined" || import.meta.env.VITE_WEB_HOST === "cloudflare") return;

  injectSpeedInsights({
    beforeSend: (event) => sanitizeSpeedInsightsVital(event),
  });
}
