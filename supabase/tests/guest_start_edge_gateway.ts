// Local gateway for the guest start Edge integration test (#817).
//
// Serves the real supabase/functions/guest-start and guest-start-lookup
// entrypoints in one Deno process and forwards /rest/v1 and /auth/v1 to a
// throwaway PostgREST and GoTrue, like the Supabase API gateway does.
// Cloudflare siteverify is answered locally (token "turnstile-pass" passes,
// anything else is rejected), so no request leaves 127.0.0.1.
//
// Local throwaway stacks only. Never point it at a hosted project.
//
//   GUEST_START_EDGE_PORT        listen port on 127.0.0.1 (default 55400)
//   GUEST_START_EDGE_REST_URL    PostgREST base URL (e.g. http://127.0.0.1:53000)
//   GUEST_START_EDGE_AUTH_URL    GoTrue base URL (e.g. http://127.0.0.1:59999)
//   GUEST_START_EDGE_JWT_SECRET  JWT secret shared with PostgREST and GoTrue;
//                                anon and service_role keys are minted from it
//   TURNSTILE_SECRET_KEY, GUEST_START_IP_SALT, GUEST_START_RECOVERY_CLAIM_KEY
//
// deno run --no-lock --allow-env --allow-net=127.0.0.1 --allow-read \
//   supabase/tests/guest_start_edge_gateway.ts
import { TURNSTILE_SITEVERIFY_URL } from "../functions/_shared/guest-start.ts";
import { assertLoopbackUrls } from "./guest_start_local_guard.ts";

export const TURNSTILE_PASS_TOKEN = "turnstile-pass";

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

const PORT = Number(Deno.env.get("GUEST_START_EDGE_PORT") ?? "55400");
const REST_URL = required("GUEST_START_EDGE_REST_URL").replace(/\/$/, "");
const AUTH_URL = required("GUEST_START_EDGE_AUTH_URL").replace(/\/$/, "");
assertLoopbackUrls({ GUEST_START_EDGE_REST_URL: REST_URL, GUEST_START_EDGE_AUTH_URL: AUTH_URL });

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function mintKey(secret: string, role: string): Promise<string> {
  const enc = new TextEncoder();
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify({ iss: "supabase-local", role, iat: now, exp: now + 6 * 3600 })));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

{
  const secret = required("GUEST_START_EDGE_JWT_SECRET");
  Deno.env.set("SUPABASE_URL", `http://127.0.0.1:${PORT}`);
  Deno.env.set("SUPABASE_ANON_KEY", await mintKey(secret, "anon"));
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", await mintKey(secret, "service_role"));
  Deno.env.delete("GUEST_START_EDGE_JWT_SECRET");
}

// Local siteverify stand-in. Every other request goes to the real fetch,
// which --allow-net=127.0.0.1 keeps on this machine.
const realFetch = globalThis.fetch.bind(globalThis);
let siteverifyCalls = 0;
globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = input instanceof Request ? input.url : String(input);
  if (url !== TURNSTILE_SITEVERIFY_URL) return realFetch(input, init);
  siteverifyCalls += 1;
  const form = new URLSearchParams(String(init?.body ?? ""));
  const ok = form.get("response") === TURNSTILE_PASS_TOKEN &&
    form.get("secret") === Deno.env.get("TURNSTILE_SECRET_KEY") && Boolean(form.get("remoteip"));
  return Promise.resolve(
    new Response(JSON.stringify({ success: ok, "error-codes": ok ? [] : ["invalid-input-response"] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
};

// Capture each function's Deno.serve handler instead of listening.
type Handler = (req: Request, info: Deno.ServeHandlerInfo) => Response | Promise<Response>;
const handlers = new Map<string, Handler>();
const realServe = Deno.serve;
const serveDescriptor = Object.getOwnPropertyDescriptor(Deno, "serve")!;
for (const name of ["guest-start", "guest-start-lookup"]) {
  Object.defineProperty(Deno, "serve", {
    configurable: true,
    writable: true,
    value: (a: unknown, b?: unknown) => {
      const handler = (typeof a === "function" ? a : typeof b === "function" ? b : (a as { handler: Handler }).handler) as Handler;
      handlers.set(name, handler);
      return { finished: Promise.resolve(), shutdown: () => Promise.resolve(), ref() {}, unref() {} };
    },
  });
  await import(new URL(`../functions/${name}/index.ts`, import.meta.url).href);
}
Object.defineProperty(Deno, "serve", serveDescriptor);

const HOP = ["host", "connection", "content-length", "accept-encoding", "content-encoding", "transfer-encoding"];

async function forward(req: Request, target: string): Promise<Response> {
  const headers = new Headers(req.headers);
  for (const h of HOP) headers.delete(h);
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const upstream = await realFetch(target, {
    method: req.method,
    headers,
    body: hasBody ? await req.arrayBuffer() : undefined,
    redirect: "manual",
  });
  const out = new Headers(upstream.headers);
  for (const h of HOP) out.delete(h);
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

realServe({
  hostname: "127.0.0.1",
  port: PORT,
  onListen: () => console.log(`guest start edge gateway ready on 127.0.0.1:${PORT}`),
}, async (req, info) => {
  const url = new URL(req.url);
  const fn = /^\/functions\/v1\/([a-z-]+)\/?$/.exec(url.pathname);
  if (fn) {
    const handler = handlers.get(fn[1]);
    return handler ? await handler(req, info) : new Response("{}", { status: 404 });
  }
  if (url.pathname === "/__gateway/siteverify-calls") {
    return Response.json({ calls: siteverifyCalls });
  }
  if (url.pathname.startsWith("/rest/v1/")) return forward(req, REST_URL + url.pathname.slice(8) + url.search);
  if (url.pathname.startsWith("/auth/v1/")) return forward(req, AUTH_URL + url.pathname.slice(8) + url.search);
  return new Response("{}", { status: 404 });
});
