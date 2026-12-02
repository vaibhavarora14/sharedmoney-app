#!/usr/bin/env node
// Bundle-size budget for the production web build (web/dist).
// Measures gzip bytes per group and compares with scripts/ci/bundle-budgets.json.
// Usage: node scripts/ci/bundle-size.mjs [--write-baseline]
import { readdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";

const DIST = process.env.DIST ?? "web/dist";
const BUDGETS = "scripts/ci/bundle-budgets.json";
const groups = {
  "marketing JS (web/dist/assets/*.js)": (f) => f.startsWith("assets/") && f.endsWith(".js"),
  "marketing CSS (web/dist/assets/*.css)": (f) => f.startsWith("assets/") && f.endsWith(".css"),
  "marketing home HTML (index.html)": (f) => f === "index.html",
  "app JS (web/dist/app/_expo/**/*.js)": (f) => f.startsWith("app/_expo/") && f.endsWith(".js"),
  "app entry HTML (app/index.html)": (f) => f === "app/index.html",
};

function walk(dir, base = dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join("/")];
  });
}

const files = walk(DIST);
const measured = {};
for (const [name, match] of Object.entries(groups)) {
  let raw = 0, gz = 0, count = 0;
  for (const f of files.filter(match)) {
    const buf = readFileSync(path.join(DIST, f));
    raw += buf.length; gz += gzipSync(buf, { level: 9 }).length; count++;
  }
  measured[name] = { files: count, raw, gzip: gz };
}

if (process.argv.includes("--write-baseline")) {
  const budgets = Object.fromEntries(Object.entries(measured).map(([k, v]) => [k, { maxGzip: Math.ceil(v.gzip * 1.1 / 1024) * 1024 }]));
  writeFileSync(BUDGETS, JSON.stringify({ note: "max gzip bytes; baseline + 10% headroom", budgets }, null, 2) + "\n");
  console.log(`wrote ${BUDGETS}`);
}

const { budgets } = JSON.parse(readFileSync(BUDGETS, "utf8"));
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const rows = [];
let over = 0;
for (const [name, m] of Object.entries(measured)) {
  const b = budgets[name]?.maxGzip;
  const ok = b === undefined || m.gzip <= b;
  if (!ok) over++;
  rows.push(`| ${name} | ${m.files} | ${kb(m.raw)} | ${kb(m.gzip)} | ${b ? kb(b) : "-"} | ${ok ? "ok" : "OVER"} |`);
  console.log(`${ok ? "ok  " : "OVER"} ${name}: ${kb(m.gzip)} gzip (budget ${b ? kb(b) : "none"})`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    "### Bundle size (gzip)", "| group | files | raw | gzip | budget | status |", "|---|---|---|---|---|---|", ...rows, "",
  ].join("\n"));
}
if (over) {
  console.error(`::error::${over} bundle group(s) over budget. If the growth is intended, raise the budget in ${BUDGETS} in the same PR.`);
  process.exit(1);
}
