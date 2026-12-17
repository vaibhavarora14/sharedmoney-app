import { injectSpeedInsights } from "@vercel/speed-insights";
import { sanitizeSpeedInsightsVital } from "../../shared/webVitalsPrivacy";

/**
 * Free Vercel Speed Insights for the Expo web app at /app, disabled on Cloudflare.
 * The script is same-origin (`/_vercel/speed-insights/script.js`), so no DSN
 * or paid Observability plan is required. Do not set `route`; the script
 * would send that raw path even after beforeSend.
 */
export function enableSpeedInsights(): void {
  if (
    typeof window === "undefined" ||
    process.env.EXPO_PUBLIC_WEB_HOST === "cloudflare"
  ) {
    return;
  }

  injectSpeedInsights({
    beforeSend: (event) => sanitizeSpeedInsightsVital(event),
  });
}
