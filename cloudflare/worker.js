// Handles the Vercel "rewrites" that static assets cannot express:
//   /app/join/:token -> /app/join (join.html)    (200 rewrite)
//   /app, /app/*     -> /app (index.html) (SPA fallback, only when no real file)
//   /split*, /owe/*  -> / (index.html)  (client-routed share pages, no-store)
// Everything else is served by the static assets layer (see _redirects/_headers).

const NOINDEX = "noindex, nofollow";

async function serve(env, request, path, extra) {
  const url = new URL(request.url);
  url.pathname = path;
  url.search = "";
  const res = await env.ASSETS.fetch(new Request(url, request));
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(extra || {})) out.headers.set(k, v);
  return out;
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    // Google Search Console verification file must answer 200 at the .html URL;
    // html_handling would otherwise redirect it to the extensionless path.
    if (pathname === "/googlea53f844e27a366a2.html") {
      return serve(env, request, "/googlea53f844e27a366a2", {});
    }

    if (pathname === "/split" || pathname.startsWith("/split/") || pathname.startsWith("/owe/")) {
      return serve(env, request, "/", {
        "X-Robots-Tag": NOINDEX,
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
      });
    }

    const robots = { "X-Robots-Tag": NOINDEX };
    if (/^\/app\/join\/[^/]+\/?$/.test(pathname)) {
      return serve(env, request, "/app/join", robots);
    }

    // /app or /app/<anything not a real file>: try the real file first.
    const direct = await env.ASSETS.fetch(request);
    if (direct.status === 200) {
      const out = new Response(direct.body, direct);
      out.headers.set("X-Robots-Tag", NOINDEX);
      return out;
    }
    return serve(env, request, "/app", robots);
  },
};
