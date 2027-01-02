/**
 * Test helpers for #818. Synthetic data only: fake ids, fake JWT-shaped
 * strings built here, a stubbed auth server and in-memory storage.
 * Named *.test.ts so tsc skips it; it holds no tests itself.
 */

export const AUTH_URL = "https://example.invalid/auth/v1";
export const ANON_KEY = "anon-test-key";
export const STORAGE_KEY = "sb-example-auth-token";

function b64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fakeJwt(claims: { sub: string; exp: number; [key: string]: unknown }): string {
  return `${b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64url(JSON.stringify({ aud: "authenticated", role: "authenticated", ...claims }))}.sig`;
}

export function decodeJwtSub(jwt: string): string | null {
  try {
    const payload = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return (JSON.parse(atob(payload)) as { sub?: string }).sub ?? null;
  } catch {
    return null;
  }
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export interface FakeUser {
  id: string;
  email?: string;
  is_anonymous: boolean;
  updated_at: string;
  user_metadata: Record<string, unknown>;
  aud: string;
  role: string;
  app_metadata: Record<string, unknown>;
  created_at: string;
}

export function fakeUser(id: string, options: { anonymous?: boolean; name?: string; updatedAt?: string } = {}): FakeUser {
  return {
    id,
    email: options.anonymous ? undefined : `${id}@example.invalid`,
    is_anonymous: options.anonymous === true,
    updated_at: options.updatedAt ?? "2026-01-01T00:00:00Z",
    user_metadata: options.name ? { full_name: options.name } : {},
    aud: "authenticated",
    role: "authenticated",
    app_metadata: {},
    created_at: "2026-01-01T00:00:00Z",
  };
}

export function fakeSession(user: FakeUser, options: { rt?: string; expiresIn?: number; at?: string } = {}) {
  const expiresIn = options.expiresIn ?? 3600;
  const expiresAt = nowSeconds() + expiresIn;
  return {
    access_token: options.at ?? fakeJwt({ sub: user.id, exp: expiresAt, n: Math.random() }),
    refresh_token: options.rt ?? `rt-${user.id}-${Math.random().toString(36).slice(2, 8)}`,
    token_type: "bearer",
    expires_in: expiresIn,
    expires_at: expiresAt,
    user,
  };
}

type Gate = { pattern: RegExp; wait: Promise<void>; release: () => void; hits: number };

/** A stub GoTrue server. Requests matching a gate wait until it is released. */
export class FakeAuthServer {
  users = new Map<string, FakeUser>();
  refreshTokens = new Map<string, string>(); // rt -> userId
  calls: string[] = [];
  private gates: Gate[] = [];
  fatalRefresh = new Set<string>();
  /** Transient refresh trouble: "network" throws like an offline fetch; a number answers with that status. */
  refreshFailure: "network" | number | null = null;

  addUser(user: FakeUser): FakeUser {
    this.users.set(user.id, user);
    return user;
  }

  issue(userId: string, expiresIn = 3600) {
    const user = this.users.get(userId)!;
    const session = fakeSession(user, { expiresIn });
    this.refreshTokens.set(session.refresh_token, userId);
    return session;
  }

  gate(pattern: RegExp): () => void {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.gates.push({ pattern, wait, release, hits: 0 });
    return release;
  }

  // Typed as the global fetch so it type-checks whether or not React Native's
  // global RequestInit is in the same program.
  fetch: typeof fetch = async (input, rawInit) => {
    // Several RequestInit declarations can merge into a union here; read the
    // three fields through one plain shape.
    const init = rawInit as { method?: string; headers?: HeadersInit; body?: unknown } | undefined;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const label = `${method} ${url.replace(AUTH_URL, "")}`;
    this.calls.push(label);
    for (const gate of this.gates) {
      if (gate.pattern.test(label)) {
        gate.hits += 1;
        await gate.wait;
      }
    }
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    const json = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });

    if (label.includes("/token?grant_type=password")) {
      const user = [...this.users.values()].find((u) => u.email === body.email);
      if (!user) return json(400, { error: "invalid_grant", error_description: "Invalid login credentials" });
      return json(200, this.issue(user.id));
    }
    if (label.includes("/token?grant_type=id_token") && body.link_identity === true) {
      // Link a provider to the caller's own (anonymous) user: same id, now registered.
      const sub = decodeJwtSub((headers.get("Authorization") ?? "").replace(/^Bearer /, ""));
      const user = sub ? this.users.get(sub) : undefined;
      if (!user) return json(401, { code: "bad_jwt", msg: "invalid JWT" });
      this.users.set(user.id, {
        ...user,
        is_anonymous: false,
        email: `${user.id}@example.invalid`,
        updated_at: new Date(Date.parse(user.updated_at) + 60_000).toISOString(),
      });
      return json(200, this.issue(user.id));
    }
    if (label.includes("/token?grant_type=id_token")) {
      const sub = decodeJwtSub(String(body.id_token ?? ""));
      const user = sub ? this.users.get(sub) : undefined;
      if (!user) return json(400, { error: "invalid_grant", error_description: "bad id token" });
      return json(200, this.issue(user.id));
    }
    if (label.includes("/token?grant_type=refresh_token")) {
      if (this.refreshFailure === "network") throw new TypeError("Failed to fetch");
      if (typeof this.refreshFailure === "number") {
        return json(this.refreshFailure, { code: "over_request_rate_limit", msg: "Request rate limit reached" });
      }
      const rt = String(body.refresh_token ?? "");
      if (this.fatalRefresh.has(rt)) {
        return json(400, { code: "refresh_token_not_found", error_code: "refresh_token_not_found", msg: "Invalid Refresh Token: Refresh Token Not Found" });
      }
      const userId = this.refreshTokens.get(rt);
      if (!userId) {
        return json(400, { code: "refresh_token_not_found", error_code: "refresh_token_not_found", msg: "Invalid Refresh Token: Refresh Token Not Found" });
      }
      this.refreshTokens.delete(rt);
      return json(200, this.issue(userId));
    }
    if (label.endsWith("/user") && method === "GET") {
      const sub = decodeJwtSub((headers.get("Authorization") ?? "").replace(/^Bearer /, ""));
      const user = sub ? this.users.get(sub) : undefined;
      if (!user) return json(401, { code: "bad_jwt", msg: "invalid JWT" });
      return json(200, user);
    }
    if (label.endsWith("/user") && method === "PUT") {
      const sub = decodeJwtSub((headers.get("Authorization") ?? "").replace(/^Bearer /, ""));
      const user = sub ? this.users.get(sub) : undefined;
      if (!user) return json(401, { code: "bad_jwt", msg: "invalid JWT" });
      const next: FakeUser = {
        ...user,
        ...(body.email ? { email: String(body.email), is_anonymous: false } : {}),
        user_metadata: { ...user.user_metadata, ...((body.data as Record<string, unknown>) ?? {}) },
        updated_at: new Date(Date.parse(user.updated_at) + 60_000).toISOString(),
      };
      this.users.set(user.id, next);
      return json(200, next);
    }
    if (label.includes("/logout")) {
      return new Response(null, { status: 204 });
    }
    return json(404, { msg: `unhandled ${label}` });
  };
}

/** Synchronous Storage with optional per-key delays for the async view. */
export class MemoryStorage {
  map = new Map<string, string>();
  writes: Array<{ op: "set" | "remove"; key: string }> = [];
  throwOnRead = false;

  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    if (this.throwOnRead) throw new Error("SecurityError");
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.writes.push({ op: "set", key });
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.writes.push({ op: "remove", key });
    this.map.delete(key);
  }
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.map);
  }
}

/** AsyncStorage-like view with a delay on each call (native processes). */
export class DelayedAsyncStorage {
  readonly backing: MemoryStorage;
  readonly delayMs: number;
  constructor(backing: MemoryStorage, delayMs = 1) {
    this.backing = backing;
    this.delayMs = delayMs;
  }
  private pause() {
    return new Promise((resolve) => setTimeout(resolve, this.delayMs));
  }
  async getItem(key: string) {
    await this.pause();
    return this.backing.getItem(key);
  }
  async setItem(key: string, value: string) {
    await this.pause();
    this.backing.setItem(key, value);
  }
  async removeItem(key: string) {
    await this.pause();
    this.backing.removeItem(key);
  }
}

/** A minimal navigator.locks with query(). Exclusive, FIFO per name. */
export class FakeLocks {
  private queues = new Map<string, Promise<unknown>>();
  held = new Set<string>();
  request(name: string, optionsOrCallback: unknown, maybeCallback?: (lock: unknown) => unknown): Promise<unknown> {
    const callback = (typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback) as (lock: unknown) => unknown;
    const previous = this.queues.get(name) ?? Promise.resolve();
    const run = previous.then(async () => {
      this.held.add(name);
      try {
        return await callback({ name });
      } finally {
        this.held.delete(name);
      }
    });
    this.queues.set(name, run.catch(() => undefined));
    return run;
  }
  query() {
    return Promise.resolve({ held: [...this.held].map((name) => ({ name })) });
  }
}

type FakeElement = {
  id: string;
  textContent: string;
  attrs: Map<string, string>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  remove(): void;
};

export function fakeDocument() {
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const elements = new Map<string, FakeElement>();
  const element = (id: string): FakeElement => {
    if (!elements.has(id)) {
      const own = new Map<string, string>();
      elements.set(id, {
        id,
        textContent: "",
        attrs: own,
        setAttribute: (n, v) => own.set(n, v),
        getAttribute: (n) => own.get(n) ?? null,
        removeAttribute: (n) => own.delete(n),
        remove: () => elements.delete(id),
      });
    }
    return elements.get(id)!;
  };
  return {
    title: "SharedMoney",
    documentElement: {
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => attrs.set(name, value),
      removeAttribute: (name: string) => attrs.delete(name),
      classList: { add: (name: string) => classes.add(name) },
    },
    getElementById: (id: string) => element(id),
    addEventListener: () => undefined,
    attrs,
    classes,
    element,
  };
}

/** Run an inline shell script against fake browser globals. */
export function runShellScript(
  script: string,
  env: { pathname: string; search?: string; hash?: string; storage: MemoryStorage; document: ReturnType<typeof fakeDocument> },
): void {
  const location = { pathname: env.pathname, search: env.search ?? "", hash: env.hash ?? "" };
  const sessionStorage = new MemoryStorage();
  const fn = new Function("location", "document", "localStorage", "sessionStorage", "globalThis", script);
  fn(location, env.document, env.storage, sessionStorage, {});
}

export function journalValue(confirmed: {
  state: string;
  userId: string | null;
  epoch: number;
  isAnonymous?: boolean | null;
}, pending: unknown = null, epoch = confirmed.epoch): string {
  return JSON.stringify({
    v: 1,
    epoch,
    confirmed: {
      state: confirmed.state,
      userId: confirmed.userId,
      isAnonymous: confirmed.isAnonymous ?? (confirmed.userId ? false : null),
      epoch: confirmed.epoch,
      ownerOrigin: "origin-test",
      updatedAt: 1,
    },
    pending,
  });
}

/** Strip <script> contents so shell markup/styles can be compared across revisions. */
export function stripScripts(html: string): string {
  return html.replace(/<script>[\s\S]*?<\/script>/g, "<script></script>");
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const EXPO_INDEX = `<!DOCTYPE html>
<html lang="en">
  <head>
    <title>SharedMoney</title>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

export function tick(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
