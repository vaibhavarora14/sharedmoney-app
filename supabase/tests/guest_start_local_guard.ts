// Loopback-only guard for the destructive guest start real-stack tests (#817).
//
// guest_start_recovery_race.test.ts, guest_start_recovery_edge.test.ts and
// guest_start_edge_gateway.ts flip guest_runtime_config flags, move the prune
// watermark, age rate-limit rows and create users. They refuse to start unless
// every URL they were given points at this machine (127.0.0.1 or localhost).
// Errors name the variable only, never its value (it may hold a password).

const LOOPBACK = new Set(["127.0.0.1", "localhost"]);

/** True when `url` parses unambiguously and its host is 127.0.0.1 or localhost. */
export function isLoopbackUrl(url: string): boolean {
  // Reject authorities other parsers may read differently: several `@` (an
  // unencoded password) or `,` (a multi-host list).
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url)?.[1];
  if (authority === undefined) return false;
  if (authority.includes(",") || authority.split("@").length > 2) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  // A libpq-style `?host=` override (socket path or another server) is never local here.
  if (parsed.searchParams.has("host") || parsed.searchParams.has("hostaddr")) {
    return false;
  }
  return LOOPBACK.has(parsed.hostname.toLowerCase());
}

/** Throws unless every non-empty variable value is a loopback URL. */
export function assertLoopbackUrls(vars: Record<string, string>): void {
  for (const [name, value] of Object.entries(vars)) {
    if (value.length > 0 && !isLoopbackUrl(value)) {
      throw new Error(
        `${name} must point at a throwaway stack on 127.0.0.1 or localhost; refusing to run destructive tests against it`,
      );
    }
  }
}
