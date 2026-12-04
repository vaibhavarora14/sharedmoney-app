const SECRET_TOKEN = /[a-f0-9]{64}/i;
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const INTL_SEPARATED_PHONE_PATTERN =
  /(?<![\w/])\+\d{1,3}(?:[\s.-]?(?:\(\d{2,4}\)|\d{2,4})){2,4}(?!\d)/g;
const INTL_COMPACT_PHONE_PATTERN = /(?<![\w/])\+\d{8,15}(?!\d)/g;
const PAREN_PHONE_PATTERN = /(?<!\w)\(\d{3}\)[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
const SEPARATED_PHONE_PATTERN =
  /(?<![\w/.-])\d{3}[-.\s]\d{3}[-.\s]\d{4}(?![\w.-])/g;

const PII_ANALYTICS_KEYS = new Set([
  "email",
  "user_email",
  "email_address",
  "name",
  "username",
  "user_name",
  "full_name",
  "display_name",
  "first_name",
  "last_name",
  "given_name",
  "family_name",
  "group_name",
  "participant_name",
  "user_id",
  "user_uuid",
  "auth_user_id",
  "auth_user_uuid",
  "user_profile",
  "userprofile",
  "profile",
  "address",
  "street_address",
  "postal_code",
  "date_of_birth",
  "birth_date",
  "dob",
  "national_id",
  "account_number",
  "bank_account",
  "ifsc",
  "pan",
  "upi_id",
  "vpa",
  "credit_card",
  "card_number",
  "phone",
  "phone_number",
  "mobile",
  "whatsapp_number",
  "$email",
  "$name",
  "$phone",
  "$phone_number",
]);
const NORMALIZED_PII_ANALYTICS_KEYS = new Set(
  [...PII_ANALYTICS_KEYS].map((key) =>
    key.toLowerCase().replace(/[^a-z0-9$]/g, "")
  ),
);
const FREE_TEXT_ANALYTICS_KEYS = new Set([
  "body",
  "comment",
  "content",
  "description",
  "detail",
  "error",
  "label",
  "message",
  "note",
  "notes",
  "query",
  "search",
  "searchquery",
  "text",
  "title",
  "summary",
  "reason",
  "cause",
  "input",
  "output",
  "value",
  "errordescription",
  "error_description",
  "details",
]);

/** Invite links and guest bill links are 64-hex bearer secrets. */
function redactSecretTokens(value: string): string {
  return value.replace(/[a-f0-9]{64}/gi, ":token");
}

function redactInlinePii(value: string): string {
  return redactSecretTokens(value)
    .replace(EMAIL_PATTERN, "[redacted-email]")
    .replace(INTL_SEPARATED_PHONE_PATTERN, "[redacted-phone]")
    .replace(INTL_COMPACT_PHONE_PATTERN, "[redacted-phone]")
    .replace(PAREN_PHONE_PATTERN, "[redacted-phone]")
    .replace(SEPARATED_PHONE_PATTERN, "[redacted-phone]");
}

export function containsSecretToken(value: unknown): boolean {
  if (typeof value === "string") return SECRET_TOKEN.test(value);
  if (Array.isArray(value)) return value.some(containsSecretToken);
  if (value && typeof value === "object") {
    return Object.values(value).some(containsSecretToken);
  }
  return false;
}

function stripQueryAndHash(value: string): string {
  return value.split(/[?#]/, 1)[0] ?? value;
}

/**
 * Keep the page path for vitals and drop query, hash, credentials, and
 * bearer tokens. Returns null when the value is not an http(s) URL.
 */
export function sanitizeWebVitalUrl(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  url.pathname = redactSecretTokens(url.pathname);
  return url.toString();
}

export type WebVitalEvent = {
  url: string;
  route?: string | null;
};

/**
 * Rewrite a Speed Insights vital before it is sent.
 * The injected script replaces `href` with the returned `url` and drops the
 * vital when this returns null. It does not apply a rewritten `route`, so
 * callers must not set the script `route` option to a raw path.
 */
export function sanitizeSpeedInsightsVital<T extends WebVitalEvent>(event: T): T | null {
  const url = sanitizeWebVitalUrl(event.url);
  if (!url || containsSecretToken(url)) return null;

  if (typeof event.route !== "string") {
    return { ...event, url };
  }

  const route = redactSecretTokens(stripQueryAndHash(event.route));
  if (containsSecretToken(route)) return null;
  return { ...event, url, route };
}

function sanitizeAnalyticsString(value: string): string {
  if (/^https?:\/\//i.test(value)) {
    const cleanUrl = sanitizeWebVitalUrl(value);
    return redactInlinePii(cleanUrl ?? stripQueryAndHash(value));
  }

  if (value.startsWith("/") || value.includes("?") || value.includes("#")) {
    return redactInlinePii(stripQueryAndHash(value));
  }

  return redactInlinePii(value);
}

function isStrippedAnalyticsKey(
  rawKey: string,
  depth: number,
  parentKey: string,
): boolean {
  const normalized = rawKey.toLowerCase().replace(/[^a-z0-9$]/g, "");
  if (
    !normalized.startsWith("$") &&
    (normalized.includes("email") ||
      /(?:phone|mobile|whatsapp)(?:number)?$/.test(normalized))
  ) return true;
  if (!NORMALIZED_PII_ANALYTICS_KEYS.has(normalized)) return false;
  // This fixed metric identifier is schema, not a person's name.
  if (
    normalized === "name" &&
    depth > 0 &&
    parentKey.startsWith("$web_vitals_")
  ) {
    return false;
  }
  return true;
}

function sanitizeAnalyticsValue(
  value: unknown,
  depth: number,
  parentKey = "",
): unknown {
  if (value === undefined) return undefined;
  if (depth > 8) return null;
  if (typeof value === "string") return sanitizeAnalyticsString(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAnalyticsValue(item, depth + 1, parentKey));
  }
  if (typeof value === "object") {
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9$]/g, "");
      if (isStrippedAnalyticsKey(key, depth, parentKey)) continue;
      if (FREE_TEXT_ANALYTICS_KEYS.has(normalizedKey)) continue;
      const isWebVitalMetricName =
        normalizedKey === "name" && parentKey.startsWith("$web_vitals_");
      if (
        !isWebVitalMetricName &&
        !normalizedKey.startsWith("$") &&
        /name$/.test(normalizedKey) &&
        typeof item === "string"
      ) continue;
      // Marketing events have a flat, typed schema. Discard nested records so
      // future caller objects cannot add person details or unreviewed text.
      if (
        item &&
        typeof item === "object" &&
        !key.startsWith("$web_vitals_") &&
        !parentKey.startsWith("$web_vitals_")
      ) continue;
      const sanitized = sanitizeAnalyticsValue(item, depth + 1, key);
      if (sanitized !== undefined) next[key] = sanitized;
    }
    return next;
  }
  return null;
}

/** Scrub PostHog event properties. Null means the event must not be sent. */
export function sanitizeAnalyticsRecord(
  properties: Record<string, unknown>,
): Record<string, unknown> | null {
  const sanitized = sanitizeAnalyticsValue(properties, 0);
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return null;
  }
  if (containsSecretToken(sanitized)) return null;
  return sanitized as Record<string, unknown>;
}
