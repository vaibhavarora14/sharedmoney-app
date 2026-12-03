/**
 * Pure PostHog event, exception, and URL sanitization helpers (zero RN / SDK
 * imports) so both mobile/web runtime `before_send` hooks and Deno unit tests
 * share identical PII-stripping and exception-storm guards.
 */

const INVALID_CREDENTIALS_MESSAGE = "invalid login credentials";

const ALWAYS_STRIP_PII_KEYS = new Set([
  "email",
  "user_email",
  "email_address",
  "emailaddress",
  "name",
  "username",
  "user_name",
  "person_name",
  "full_name",
  "display_name",
  "first_name",
  "last_name",
  "given_name",
  "family_name",
  "phone",
  "phone_number",
  "mobile",
  "whatsapp_number",
  "address",
  "street_address",
  "postal_code",
  "zipcode",
  "date_of_birth",
  "birth_date",
  "dob",
  "gender",
  "ssn",
  "national_id",
  "account_number",
  "bank_account",
  "ifsc",
  "pan",
  "upi_id",
  "vpa",
  "credit_card",
  "card_number",
  "invite_token",
  "share_token",
  "user_id",
  "user_uuid",
  "auth_user_id",
  "auth_user_uuid",
  "user_profile",
  "userprofile",
  "profile",
  "contact",
  "contacts",
  "invitee",
  "recipient",
  "user_metadata",
  "raw_user_meta_data",
  "$email",
  "$name",
  "$phone",
  "$phone_number",
]);
const NORMALIZED_PII_KEYS = new Set(
  [...ALWAYS_STRIP_PII_KEYS].map((key) =>
    key.toLowerCase().replace(/[^a-z0-9$]/g, "")
  ),
);
const FREE_TEXT_KEYS = new Set([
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

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{3,}/g;
const HEX_64_TOKEN_PATTERN = /[a-f0-9]{64}/gi;
const INTL_SEPARATED_PHONE_PATTERN =
  /(?<![\w/])\+\d{1,3}(?:[\s.-]?(?:\(\d{2,4}\)|\d{2,4})){2,4}(?!\d)/g;
const INTL_COMPACT_PHONE_PATTERN = /(?<![\w/])\+\d{8,15}(?!\d)/g;
const PAREN_PHONE_PATTERN = /(?<!\w)\(\d{3}\)[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
const SEPARATED_PHONE_PATTERN =
  /(?<![\w/.-])\d{3}[-.\s]\d{3}[-.\s]\d{4}(?![\w.-])/g;
const EMBEDDED_URL_PATTERN = /(?:https?|sharedmoney|exp\+sharedmoney):\/\/[^\s"'<>)\]]+/gi;
const EMBEDDED_RELATIVE_URL_PATTERN =
  /(^|[\s"'(<])(\/[^\s"'<>)\]]*[?#][^\s"'<>)\]]*)/g;
const URL_KEY_HINTS = new Set(["url", "href", "$current_url", "$referrer", "$pathname", "initial_url"]);

function stripQueryAndHash(value: string): string {
  return value.split(/[?#]/, 1)[0] ?? value;
}

/**
 * Strip query string, hash fragment, embedded credentials, 64-hex tokens,
 * and email addresses from HTTP(S) or custom deep-link URLs.
 */
export function sanitizePostHogUrl(rawUrl: string): string {
  if (/^https?:\/\//i.test(rawUrl)) {
    try {
      const parsed = new URL(rawUrl);
      parsed.username = "";
      parsed.password = "";
      parsed.search = "";
      parsed.hash = "";
      parsed.pathname = parsed.pathname
        .replace(HEX_64_TOKEN_PATTERN, ":token")
        .replace(EMAIL_PATTERN, "[redacted-email]");
      return parsed.toString();
    } catch {
      // Fall through to string-based scrubbing when malformed.
    }
  }

  return stripQueryAndHash(rawUrl)
    .replace(/:\/\/[^/@\s]+@/g, "://")
    .replace(HEX_64_TOKEN_PATTERN, ":token")
    .replace(EMAIL_PATTERN, "[redacted-email]");
}

/**
 * Redact emails, phone numbers, bearer tokens, JWTs, 64-hex capability tokens,
 * and URL query/hash params from arbitrary error messages and properties.
 */
export function scrubPiiText(value: string): string {
  if (!value) return value;

  let next = value.replace(EMBEDDED_URL_PATTERN, (match) =>
    sanitizePostHogUrl(match),
  );
  next = next.replace(
    EMBEDDED_RELATIVE_URL_PATTERN,
    (_full, prefix: string, pathWithQuery: string) =>
      `${prefix}${sanitizePostHogUrl(pathWithQuery)}`,
  );
  next = next.replace(BEARER_PATTERN, "Bearer [redacted-token]");
  next = next.replace(JWT_PATTERN, "[redacted-jwt]");
  next = next.replace(EMAIL_PATTERN, "[redacted-email]");
  next = next.replace(HEX_64_TOKEN_PATTERN, ":token");
  next = next.replace(INTL_SEPARATED_PHONE_PATTERN, "[redacted-phone]");
  next = next.replace(INTL_COMPACT_PHONE_PATTERN, "[redacted-phone]");
  next = next.replace(PAREN_PHONE_PATTERN, "[redacted-phone]");
  next = next.replace(SEPARATED_PHONE_PATTERN, "[redacted-phone]");
  return next;
}

function shouldStripKey(rawKey: string, parentKey: string): boolean {
  const normalized = rawKey.toLowerCase().replace(/[^a-z0-9$]/g, "");
  if (NORMALIZED_PII_KEYS.has(normalized)) return true;
  if (
    !normalized.startsWith("$") &&
    (normalized.includes("email") ||
      /(?:phone|mobile|whatsapp)(?:number)?$/.test(normalized))
  ) return true;
  if (/^\$?(?:user|person|participant|member)(?:email|phone|name)$/.test(normalized)) {
    return true;
  }
  if (
    /^\$?(?:auth)?(?:user|person|participant|member)(?:id|uuid)$/.test(normalized) ||
    (/name$/.test(normalized) && !normalized.startsWith("$") && normalized !== "updatedname")
  ) return true;
  // Parent is kept in the signature to make the nested context explicit at call sites.
  void parentKey;
  return false;
}

function isExceptionFreeTextKey(
  rawKey: string,
  parentKey: string,
  eventName: string,
): boolean {
  if (eventName !== "$exception") return false;
  const key = rawKey.toLowerCase();
  const parent = parentKey.toLowerCase();
  return (
    key === "$exception_message" ||
    key === "message" ||
    key === "error_description" ||
    (key === "value" && parent === "$exception_list")
  );
}

function sanitizeRecordValue(
  value: unknown,
  parentKey: string,
  depth: number,
  eventName: string,
): unknown {
  if (value === undefined) return undefined;
  if (depth > 8) return "[truncated]";

  if (typeof value === "string") {
    const normalizedParent = parentKey.toLowerCase().replace(/[^a-z0-9$]/g, "");
    if (
      FREE_TEXT_KEYS.has(normalizedParent) ||
      (!normalizedParent.startsWith("$") && /name$/.test(normalizedParent))
    ) {
      return undefined;
    }
    if (
      URL_KEY_HINTS.has(normalizedParent) ||
      value.startsWith("http://") ||
      value.startsWith("https://") ||
      value.startsWith("sharedmoney://") ||
      value.startsWith("exp+sharedmoney://") ||
      value.startsWith("/")
    ) {
      return scrubPiiText(sanitizePostHogUrl(value));
    }
    return scrubPiiText(value);
  }

  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null ||
    value instanceof Date
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    if (eventName !== "$exception" && depth > 0) return undefined;
    return value.map((item) =>
      sanitizeRecordValue(item, parentKey, depth + 1, eventName)
    );
  }

  if (typeof value === "object") {
    // Product events use a flat, typed schema. Drop arbitrary nested records
    // so new caller fields cannot silently introduce profile/free-text PII.
    if (eventName !== "$exception" && depth > 0) return undefined;
    const next: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (shouldStripKey(key, parentKey)) {
        continue;
      }
      if (isExceptionFreeTextKey(key, parentKey, eventName)) {
        next[key] = "[redacted-exception-message]";
        continue;
      }
      const sanitized = sanitizeRecordValue(entry, key, depth + 1, eventName);
      if (sanitized !== undefined) {
        next[key] = sanitized;
      }
    }
    return next;
  }

  return undefined;
}

function isExpectedAuthExceptionEvent(event: SanitizedCaptureShape): boolean {
  if (event.event !== "$exception") return false;
  const list = event.properties?.$exception_list;
  if (!Array.isArray(list) || list.length === 0) return false;

  return list.every((item) => {
    if (!item || typeof item !== "object") return false;
    const msg = (item as { value?: unknown }).value;
    return (
      typeof msg === "string" &&
      msg.trim().toLowerCase() === INVALID_CREDENTIALS_MESSAGE
    );
  });
}

export type SanitizedCaptureShape = {
  uuid?: string;
  event: string;
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
  timestamp?: Date | string;
};

function sanitizePostHogPersonProperties(
  value: unknown,
): Record<string, boolean> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const isGuest = (value as Record<string, unknown>).is_guest;
  return typeof isGuest === "boolean" ? { is_guest: isGuest } : undefined;
}

export type ExceptionBurstLimiter = {
  allow: (event: SanitizedCaptureShape) => boolean;
  reset: () => void;
};

/**
 * Prevent double-report storms and tight render-loop floods for `$exception`
 * events without affecting product analytics events.
 */
export function createExceptionBurstLimiter(options?: {
  dedupWindowMs?: number;
  maxExceptionsPerWindow?: number;
  rateWindowMs?: number;
  now?: () => number;
}): ExceptionBurstLimiter {
  const dedupWindowMs = options?.dedupWindowMs ?? 10_000;
  const maxExceptionsPerWindow = options?.maxExceptionsPerWindow ?? 10;
  const rateWindowMs = options?.rateWindowMs ?? 60_000;
  const now = options?.now ?? (() => Date.now());

  const lastSeenByFingerprint = new Map<string, number>();
  const recentTimestamps: number[] = [];

  function fingerprintFor(event: SanitizedCaptureShape): string {
    const list = event.properties?.$exception_list;
    const first = Array.isArray(list) && list.length > 0 ? list[0] : null;
    if (first && typeof first === "object") {
      const record = first as {
        type?: unknown;
        value?: unknown;
        stacktrace?: { frames?: Array<{ filename?: unknown; lineno?: unknown }> };
      };
      const frame = record.stacktrace?.frames?.[0];
      const typePart = typeof record.type === "string" ? record.type : "";
      const valuePart = typeof record.value === "string" ? record.value : "";
      const filePart = typeof frame?.filename === "string" ? frame.filename : "";
      const linePart = typeof frame?.lineno === "number" ? String(frame.lineno) : "";
      return `${typePart}|${valuePart}|${filePart}:${linePart}`;
    }

    const message =
      typeof event.properties?.$exception_message === "string"
        ? event.properties.$exception_message
        : "";
    return `${event.event}|${message}`;
  }

  return {
    allow(event: SanitizedCaptureShape): boolean {
      if (event.event !== "$exception") {
        return true;
      }

      const ts = now();
      const fingerprint = fingerprintFor(event);
      const lastSeen = lastSeenByFingerprint.get(fingerprint);
      if (lastSeen !== undefined && ts - lastSeen < dedupWindowMs) {
        return false;
      }

      const cutoff = ts - rateWindowMs;
      while (recentTimestamps.length > 0 && recentTimestamps[0] <= cutoff) {
        recentTimestamps.shift();
      }
      if (recentTimestamps.length >= maxExceptionsPerWindow) {
        return false;
      }

      // Evict stale dedup entries so long-lived sessions keep bounded memory.
      for (const [key, seenAt] of lastSeenByFingerprint) {
        if (ts - seenAt >= dedupWindowMs) {
          lastSeenByFingerprint.delete(key);
        }
      }

      lastSeenByFingerprint.set(fingerprint, ts);
      recentTimestamps.push(ts);
      return true;
    },
    reset(): void {
      lastSeenByFingerprint.clear();
      recentTimestamps.length = 0;
    },
  };
}

export type SanitizePostHogEventOptions = {
  suppressAll?: boolean;
  exceptionLimiter?: ExceptionBurstLimiter;
};

/**
 * Shared `before_send` transformer for both native (`posthog-react-native`) and
 * Expo web (`posthog-js`) clients: strips PII, scrubs tokens/queries/emails/phones,
 * drops expected auth credential typos, and throttles exception storms.
 */
export function sanitizePostHogEvent<T extends SanitizedCaptureShape>(
  event: T | null,
  options?: SanitizePostHogEventOptions,
): T | null {
  if (!event || options?.suppressAll) {
    return null;
  }

  if (isExpectedAuthExceptionEvent(event)) {
    return null;
  }

  const nextProperties = event.properties
    ? Object.fromEntries(
        Object.entries(event.properties).flatMap(([key, value]) => {
          // The SDK masks replay text/inputs/images before serializing this
          // rrweb/native snapshot. Keep its opaque nested payload intact; the
          // normal flat analytics sanitizer would otherwise break recordings.
          if (event.event === "$snapshot" && key === "$snapshot_data") {
            return [[key, value]];
          }
          if (
            (event.event === "$identify" || event.event === "$set") &&
            (key === "$set" || key === "$set_once")
          ) {
            const safePersonProperties = sanitizePostHogPersonProperties(value);
            return safePersonProperties ? [[key, safePersonProperties]] : [];
          }
          if (shouldStripKey(key, "properties")) return [];
          if (isExceptionFreeTextKey(key, "properties", event.event)) {
            return [[key, "[redacted-exception-message]"]];
          }
          const sanitized = sanitizeRecordValue(value, key, 1, event.event);
          return sanitized === undefined ? [] : [[key, sanitized]];
        }),
      )
    : undefined;
  const nextSet = sanitizePostHogPersonProperties(event.$set);
  const nextSetOnce = sanitizePostHogPersonProperties(event.$set_once);

  const sanitized: T = {
    ...event,
    ...(event.properties !== undefined ? { properties: nextProperties } : {}),
    ...(nextSet ? { $set: nextSet } : {}),
    ...(nextSetOnce ? { $set_once: nextSetOnce } : {}),
  };

  if (options?.exceptionLimiter && !options.exceptionLimiter.allow(sanitized)) {
    return null;
  }

  return sanitized;
}
