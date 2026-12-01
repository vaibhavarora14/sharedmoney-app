#!/usr/bin/env node
// Minimal static server for web/dist that applies vercel.json rewrites and
// (host-independent) redirects, so CI can test the production build locally.
// Usage: node scripts/ci/serve-dist.mjs [port] [distDir]
import http from "node:http";
import { readFileSync, existsSync, statSync, createReadStream } from "node:fs";
import path from "node:path";

const port = Number(process.argv[2] ?? 4173);
const root = path.resolve(process.argv[3] ?? "web/dist");
const vercel = JSON.parse(readFileSync(path.resolve("vercel.json"), "utf8"));

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webp": "image/webp",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".txt": "text/plain",
  ".xml": "application/xml", ".webmanifest": "application/manifest+json", ".map": "application/json",
};

// Convert a Vercel path-to-regexp source into a RegExp with named params.
function compile(source) {
  const names = [];
  let re = "";
  for (let i = 0; i < source.length;) {
    if (source[i] === ":") {
      const m = /^:([A-Za-z_]\w*)/.exec(source.slice(i));
      const name = m[1];
      i += m[0].length;
      let pat = "[^/]+";
      if (source[i] === "(") {
        let depth = 0, j = i;
        for (; j < source.length; j++) {
          if (source[j] === "(") depth++;
          else if (source[j] === ")" && --depth === 0) break;
        }
        pat = source.slice(i + 1, j);
        i = j + 1;
      }
      if (source[i] === "*") { pat = ".*"; i++; }
      names.push(name);
      re += `(${pat})`;
    } else {
      re += source[i].replace(/[.+?^${}|[\]\\]/g, "\\$&");
      i++;
    }
  }
  return { re: new RegExp(`^${re}$`), names };
}
const subst = (dest, names, m) =>
  names.reduce((d, n, k) => d.replaceAll(`:${n}*`, m[k + 1] ?? "").replaceAll(`:${n}`, m[k + 1] ?? ""), dest);

const redirects = (vercel.redirects ?? []).filter((r) => !r.has).map((r) => ({ ...r, ...compile(r.source) }));
const rewrites = (vercel.rewrites ?? []).map((r) => ({ ...r, ...compile(r.source) }));

function fileFor(p) {
  const abs = path.join(root, decodeURIComponent(p));
  if (!abs.startsWith(root)) return null;
  for (const c of [abs, path.join(abs, "index.html"), `${abs}.html`]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  let p = url.pathname;
  for (const r of redirects) {
    const m = r.re.exec(p);
    if (m) {
      res.writeHead(r.permanent === false ? 307 : 308, { Location: subst(r.destination, r.names, m) + url.search });
      return res.end();
    }
  }
  let file = fileFor(p);
  if (!file) {
    for (const r of rewrites) {
      const m = r.re.exec(p);
      if (m) { file = fileFor(subst(r.destination, r.names, m)); break; }
    }
  }
  let status = 200;
  if (!file) { file = fileFor("/404.html"); status = 404; }
  if (!file) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(status, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
}).listen(port, "127.0.0.1", () => console.log(`serving ${root} on http://127.0.0.1:${port}`));
