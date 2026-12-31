#!/usr/bin/env node
// Feature map check for docs/feature-map.json (#830).
// Node 22 built-ins only. See ".github/workflows/README.md" → "Feature map".
//
// Commands
//   gate     --base <ref> --head <ref> [--repo <dir>] [--main-ref <ref>]
//            [--summary <file>] [--now <iso-datetime>]
//            Runs the whole check. Exit 0 pass, 1 fail, 2 usage error.
//
//   drift-v1 [--repo <dir>] --ref <commit> --head <commit>
//   newer-v1 [--repo <dir>] --base <commit> --ref <commit> --head <commit>
//            Frozen interfaces. `gate` runs drift-v1 from the merge-base copy
//            of this file and newer-v1 from the base-branch-tip copy, so their
//            arguments, output and exit codes must never change. A different
//            behaviour needs a new name (drift-v2) while v1 stays available.
//            Output: one JSON line on stdout.
//              drift-v1 → {"interface":"drift-v1","affected":[{"id","files","updated"}],"drift":[{"id","files"}]}
//              newer-v1 → {"interface":"newer-v1","newer":[{"id","files"}]}
//              on error → {"interface":"<name>","error":"<message>"}
//            Exit 0: nothing found. 1: drift / newer entries hit. 2: cannot decide
//            (with the JSON error line once the arguments parse; a usage
//            message on stderr otherwise). --repo defaults to the current
//            directory; other --name value pairs are ignored.
//            Both read only features[].id, features[].paths and exclude, and
//            never validate other fields. "Updated" compares the whole parsed
//            entry (object key order ignored, array order kept).

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAP_PATH = "docs/feature-map.json";
export const VALIDATOR_PATH = "scripts/ci/feature-map-check.mjs";
const VALIDATOR_TEST_PATH = "scripts/ci/feature-map-check.test.mjs";
const WORKFLOW_PATH = ".github/workflows/pr-check.yml";
const VERSION_JSON = "mobile/version.json";
const VERSION_CONFIG = "supabase/functions/_shared/version-config.ts";
const REMOTE_FLAGS = "mobile/utils/remoteFlags.ts";
// Files a mapped glob may never cover: the map itself, and the version and
// manifest files the local version commands rewrite on fork PRs.
const PROTECTED_PATHS = [MAP_PATH, VERSION_JSON, "mobile/app.json", "mobile/package.json"];

const SURFACES = ["web", "server", "ios", "android"];
const STORE_SURFACES = new Set(["ios", "android"]);
const STATES = new Set(["on", "off", "internal", "not-available", "unknown"]);
const SWITCH_TYPES = new Set(["client-flag", "server-switch", "server-flag", "server-env", "build-env", "runtime-config"]);
const TOP_KEYS = new Set(["schemaVersion", "description", "surfaces", "exclude", "features"]);
const FEATURE_KEYS = new Set(["id", "name", "paths", "switches", "surfaces", "checked", "note"]);
const SWITCH_KEYS = new Set(["key", "type", "ref"]);
const FEATURE_SURFACE_KEYS = new Set(["state", "evidence", "checked"]);
const LIVE_KEYS = new Set(["liveVersion", "source", "checked"]);
const STORE_LIVE_KEYS = new Set([...LIVE_KEYS, "ota", "otaSource", "otaChecked"]);

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_REF_RE = /^([A-Za-z0-9._\-/]+)(#[A-Za-z0-9._\-]+)?$/;
// The furthest-ahead time zone is UTC+14. A `checked` date is a calendar date
// with no zone, so it counts as "in the future" only when it is later than
// today's date there: anyone, anywhere, can record their own local today.
const MAX_ZONE_AHEAD_MS = 14 * 60 * 60 * 1000;

class CheckError extends Error {}

// ---------------------------------------------------------------- git helpers

function git(repo, args, { allowFail = false } = {}) {
  const r = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (r.status !== 0) {
    if (allowFail) return null;
    const why = (r.stderr || "").trim().split("\n").slice(-1)[0] || `exit ${r.status}`;
    throw new CheckError(`git ${args[0]} failed: ${why}`);
  }
  return r.stdout;
}

function resolveCommit(repo, ref) {
  if (!ref || ref.startsWith("-")) return null;
  const out = git(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], { allowFail: true });
  return out ? out.trim() : null;
}

function existsAt(repo, commit, file) {
  const out = git(repo, ["ls-tree", "--name-only", commit, "--", file]);
  return out.split("\n").includes(file);
}

function showAt(repo, commit, file) {
  return git(repo, ["cat-file", "blob", `${commit}:${file}`]);
}

function readAt(repo, commit, file) {
  return existsAt(repo, commit, file) ? showAt(repo, commit, file) : null;
}

function trackedFiles(repo, commit) {
  return git(repo, ["ls-tree", "-r", "--name-only", "-z", commit]).split("\0").filter(Boolean);
}

function rawChangedFiles(repo, from, to) {
  return git(repo, ["diff", "--no-renames", "--no-ext-diff", "--name-only", "-z", from, to, "--"])
    .split("\0").filter(Boolean);
}

function isAncestor(repo, maybeAncestor, of) {
  const r = spawnSync("git", ["merge-base", "--is-ancestor", maybeAncestor, of], { cwd: repo, encoding: "utf8" });
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  throw new CheckError(`git merge-base --is-ancestor failed for ${maybeAncestor.slice(0, 12)}`);
}

function commitExists(repo, sha) {
  return git(repo, ["cat-file", "-e", `${sha}^{commit}`], { allowFail: true }) !== null;
}

function taggedContains(repo, sha) {
  const out = git(repo, ["for-each-ref", "--count=1", "--contains", sha, "--format=%(refname)", "refs/tags"], { allowFail: true });
  return Boolean(out && out.trim());
}

// PR Version Sync only rewrites the `LATEST_VERSION:` line in version-config.ts.
function versionConfigOnlyLatest(repo, from, to) {
  const diff = git(repo, ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "-U0", from, to, "--", VERSION_CONFIG]);
  let removed = 0;
  let added = 0;
  let inHunks = false;
  for (const line of diff.split("\n")) {
    if (!inHunks) {
      // File header: only the plain diff/index/---/+++ lines are expected.
      if (line.startsWith("@@")) { inHunks = true; continue; }
      if (/^(diff --git |index |--- |\+\+\+ )/.test(line)) continue;
      return false;
    }
    if (line.startsWith("@@") || line.startsWith("\\ ") || line === "") continue;
    if (!/^[+-]\s*LATEST_VERSION:\s*["'][^"']*["'],?\s*$/.test(line)) return false;
    if (line.startsWith("+")) added++;
    else removed++;
  }
  // PR Version Sync replaces the one line in place.
  return added === 1 && removed === 1;
}

/** Changed files for the drift rule: version files written by PR Version Sync are ignored. */
function changedForDrift(repo, from, to) {
  const files = rawChangedFiles(repo, from, to);
  const ignored = [];
  const kept = [];
  for (const f of files) {
    if (f === VERSION_JSON || (f === VERSION_CONFIG && versionConfigOnlyLatest(repo, from, to))) ignored.push(f);
    else kept.push(f);
  }
  return { kept, ignored };
}

// ---------------------------------------------------------------- pure helpers

/** `*` matches within one path segment; `**` matches any number of segments. */
export function globToRegExp(glob) {
  let re = "^";
  let i = 0;
  while (i < glob.length) {
    if (glob.startsWith("**/", i)) { re += "(?:.*/)?"; i += 3; continue; }
    if (glob.startsWith("/**", i) && i + 3 === glob.length) { re += "/.+"; i += 3; continue; }
    if (glob.startsWith("**", i)) { re += ".*"; i += 2; continue; }
    const c = glob[i];
    re += c === "*" ? "[^/]*" : c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    i++;
  }
  return new RegExp(`${re}$`);
}

export function globProblem(glob) {
  if (typeof glob !== "string" || glob === "") return "must be a non-empty string";
  if (/[?[\]{}!\\]/.test(glob)) return "may use only * and ** wildcards";
  if (glob.startsWith("/") || glob.startsWith("./")) return "must be relative to the repository root";
  if (glob.split("/").some((s) => s === "" || s === "." || s === "..")) return "has an empty, . or .. segment";
  if (glob.split("/").some((s) => s.includes("**") && s !== "**")) return "may use ** only as a whole path segment";
  return null;
}

function matchesAny(file, regexps) {
  return regexps.some((re) => re.test(file));
}

export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/** JSON.parse keeps the last of duplicate keys silently; scan the raw text for them. */
export function findDuplicateKeys(text) {
  const dups = [];
  let i = 0;
  const num = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  const ws = () => { while (i < text.length && " \t\n\r".includes(text[i])) i++; };
  const fail = () => { throw new SyntaxError(`unexpected character at offset ${i}`); };
  const str = () => {
    let j = i + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    if (j >= text.length) fail();
    const s = JSON.parse(text.slice(i, j + 1));
    i = j + 1;
    return s;
  };
  const value = (where) => {
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      const seen = new Set();
      ws();
      if (text[i] === "}") { i++; return; }
      for (;;) {
        ws();
        if (text[i] !== '"') fail();
        const key = str();
        if (seen.has(key)) dups.push(`${where}.${key}`);
        seen.add(key);
        ws();
        if (text[i] !== ":") fail();
        i++;
        value(`${where}.${key}`);
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "}") { i++; return; }
        fail();
      }
    } else if (c === "[") {
      i++;
      ws();
      if (text[i] === "]") { i++; return; }
      for (let n = 0; ; n++) {
        value(`${where}[${n}]`);
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "]") { i++; return; }
        fail();
      }
    } else if (c === '"') {
      str();
    } else {
      num.lastIndex = i;
      const m = num.exec(text);
      if (!m) fail();
      i += m[0].length;
    }
  };
  value("$");
  ws();
  if (i !== text.length) fail();
  return dups;
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function parseDate(s) {
  const m = typeof s === "string" ? DATE_RE.exec(s) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.toISOString().slice(0, 10) === s ? s : null;
}

export function latestAllowedDate(nowMs) {
  return new Date(nowMs + MAX_ZONE_AHEAD_MS).toISOString().slice(0, 10);
}

function compareSemver(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let k = 0; k < 3; k++) if (pa[k] !== pb[k]) return pa[k] < pb[k] ? -1 : 1;
  return 0;
}

/** Strings in `export const REMOTE_FLAG_KEYS = [ ... ] as const`, or null when unparseable. */
export function parseRemoteFlagKeys(source) {
  const m = /export\s+const\s+REMOTE_FLAG_KEYS\s*=\s*\[([\s\S]*?)\]\s*as\s+const/.exec(source ?? "");
  if (!m) return null;
  const body = m[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const items = body.split(",").map((s) => s.trim()).filter(Boolean);
  const keys = [];
  for (const item of items) {
    const q = /^(["'])([A-Za-z0-9_\-.]+)\1$/.exec(item);
    if (!q) return null;
    keys.push(q[2]);
  }
  return keys.length ? keys : null;
}

// ---------------------------------------------------------------- core reading (frozen commands)

/** Reads only features[].id, features[].paths and exclude. Throws CheckError. */
function readCoreMap(text, label) {
  let map;
  try { map = JSON.parse(text); } catch (e) { throw new CheckError(`${label} is not valid JSON (${e.message})`); }
  if (!isPlainObject(map) || !Array.isArray(map.features) || !Array.isArray(map.exclude)
    || !map.exclude.every((g) => typeof g === "string")) {
    throw new CheckError(`${label} has no readable "features" and "exclude" lists`);
  }
  const entries = new Map();
  for (const f of map.features) {
    if (!isPlainObject(f) || typeof f.id !== "string" || !Array.isArray(f.paths)
      || !f.paths.every((p) => typeof p === "string")) {
      throw new CheckError(`${label} has a feature without a readable "id" and "paths"`);
    }
    if (entries.has(f.id)) throw new CheckError(`${label} has the feature id "${f.id}" twice`);
    entries.set(f.id, { entry: f, globs: f.paths.map(globToRegExp) });
  }
  return { entries, exclude: map.exclude.map(globToRegExp) };
}

function driftV1(repo, ref, head) {
  const refMap = readCoreMap(showAt(repo, ref, MAP_PATH), "The reference feature map");
  const headMap = readCoreMap(showAt(repo, head, MAP_PATH), "The head feature map");
  const { kept } = changedForDrift(repo, ref, head);
  const changed = kept.filter((f) => !matchesAny(f, refMap.exclude));
  const ids = [...new Set([...refMap.entries.keys(), ...headMap.entries.keys()])];
  const affected = [];
  for (const id of ids) {
    const r = refMap.entries.get(id);
    const h = headMap.entries.get(id);
    const globs = [...(r ? r.globs : []), ...(h ? h.globs : [])];
    const files = changed.filter((f) => matchesAny(f, globs));
    if (!files.length) continue;
    const updated = !r || !h || canonical(r.entry) !== canonical(h.entry);
    affected.push({ id, files, updated });
  }
  return {
    interface: "drift-v1",
    affected,
    drift: affected.filter((a) => !a.updated).map(({ id, files }) => ({ id, files })),
  };
}

function newerV1(repo, base, ref, head) {
  const baseText = readAt(repo, base, MAP_PATH);
  if (baseText === null) return { interface: "newer-v1", newer: [] };
  const baseMap = readCoreMap(baseText, "The feature map on the base branch");
  const refText = readAt(repo, ref, MAP_PATH);
  const refMap = refText === null ? { entries: new Map() } : readCoreMap(refText, "The reference feature map");
  const { kept } = changedForDrift(repo, ref, head);
  const changed = kept.filter((f) => !matchesAny(f, baseMap.exclude));
  const newer = [];
  for (const [id, b] of baseMap.entries) {
    const r = refMap.entries.get(id);
    if (r && canonical(r.entry.paths) === canonical(b.entry.paths)) continue;
    const files = changed.filter((f) => matchesAny(f, b.globs));
    if (files.length) newer.push({ id, files });
  }
  return { interface: "newer-v1", newer };
}

// ---------------------------------------------------------------- full validation (rules 1–7, head copy)

function checkRef(value, where, errors, refs, { allowUrl = true } = {}) {
  if (typeof value !== "string" || value === "") {
    errors.push(`${where} must be a repo path or an https:// URL`);
    return;
  }
  if (value.startsWith("https://")) {
    if (!allowUrl) { errors.push(`${where} must be a repo path`); return; }
    let url;
    try { url = new URL(value); } catch { errors.push(`${where} is not a valid URL`); return; }
    if (url.protocol !== "https:" || url.username || url.password) errors.push(`${where} must be a plain https:// URL`);
    return;
  }
  const m = REPO_REF_RE.exec(value);
  const p = m ? m[1] : null;
  if (!p || p.startsWith("/") || p.split("/").some((s) => s === "" || s === "." || s === "..")) {
    errors.push(`${where} must be a tracked repo path (optionally with #anchor)${allowUrl ? " or an https:// URL" : ""}`);
    return;
  }
  refs.push({ where, path: p });
}

function checkDate(value, where, errors, dates) {
  if (parseDate(value) === null) {
    errors.push(`${where} must be an ISO date (YYYY-MM-DD)`);
    return;
  }
  dates.push({ where, value });
}

function checkKeys(obj, allowed, where, errors) {
  for (const k of Object.keys(obj)) if (!allowed.has(k)) errors.push(`${where} has an unknown field "${k}"`);
}

/**
 * Structure, enum values, formats and uniqueness (rules 1 and 2 without repo
 * state). Returns the refs, dates, globs and versions the repo checks need.
 */
function checkSchema(map, errors) {
  const refs = [];
  const dates = [];
  const globs = [];
  const versions = [];
  if (!isPlainObject(map)) { errors.push("The feature map must be a JSON object"); return { refs, dates, globs, versions }; }
  checkKeys(map, TOP_KEYS, "The feature map", errors);
  if (map.schemaVersion !== 1) errors.push('"schemaVersion" must be 1');
  if ("description" in map && typeof map.description !== "string") errors.push('"description" must be a string');

  if (!isPlainObject(map.surfaces)) {
    errors.push('"surfaces" must be an object with web, server, ios and android');
  } else {
    for (const k of Object.keys(map.surfaces)) if (!SURFACES.includes(k)) errors.push(`"surfaces" has an unknown surface "${k}"`);
    for (const s of SURFACES) {
      const v = map.surfaces[s];
      const where = `surfaces.${s}`;
      if (!isPlainObject(v)) { errors.push(`${where} must be an object`); continue; }
      checkKeys(v, STORE_SURFACES.has(s) ? STORE_LIVE_KEYS : LIVE_KEYS, where, errors);
      const known = v.liveVersion !== "unknown";
      if (typeof v.liveVersion !== "string") {
        errors.push(`${where}.liveVersion must be "unknown" or a version`);
      } else if (known) {
        if (STORE_SURFACES.has(s) ? !SEMVER_RE.test(v.liveVersion) : !SHA_RE.test(v.liveVersion)) {
          errors.push(`${where}.liveVersion must be "unknown" or ${STORE_SURFACES.has(s) ? "a semver version like 2.10.0" : "a full 40-character commit id"}`);
        } else {
          versions.push({ surface: s, kind: STORE_SURFACES.has(s) ? "store" : "main", value: v.liveVersion, where: `${where}.liveVersion` });
        }
        if (!("source" in v) || !("checked" in v)) errors.push(`${where}.liveVersion needs a "source" and a "checked" date`);
      }
      if ("source" in v) checkRef(v.source, `${where}.source`, errors, refs);
      if ("checked" in v) checkDate(v.checked, `${where}.checked`, errors, dates);
      if ("ota" in v) {
        if (typeof v.ota !== "string" || (v.ota !== "unknown" && !SHA_RE.test(v.ota))) {
          errors.push(`${where}.ota must be "unknown" or a full 40-character commit id`);
        } else if (v.ota !== "unknown") {
          versions.push({ surface: s, kind: "ota", value: v.ota, where: `${where}.ota` });
          if (!("otaSource" in v) || !("otaChecked" in v)) errors.push(`${where}.ota needs an "otaSource" and an "otaChecked" date`);
        }
      }
      if ("otaSource" in v) checkRef(v.otaSource, `${where}.otaSource`, errors, refs);
      if ("otaChecked" in v) checkDate(v.otaChecked, `${where}.otaChecked`, errors, dates);
    }
  }

  if (!Array.isArray(map.exclude)) {
    errors.push('"exclude" must be a list of globs');
  } else {
    map.exclude.forEach((g, n) => {
      const problem = globProblem(g);
      if (problem) errors.push(`exclude[${n}] ${problem}`);
    });
  }

  if (!Array.isArray(map.features)) {
    errors.push('"features" must be a list');
    return { refs, dates, globs, versions };
  }
  const ids = new Map();
  const names = new Map();
  map.features.forEach((f, n) => {
    let where = `features[${n}]`;
    if (!isPlainObject(f)) { errors.push(`${where} must be an object`); return; }
    if (typeof f.id === "string") where = `features[${n}] "${f.id}"`;
    checkKeys(f, FEATURE_KEYS, where, errors);
    if (typeof f.id !== "string" || !ID_RE.test(f.id)) errors.push(`${where}.id must be kebab-case`);
    else if (ids.has(f.id)) errors.push(`Feature id "${f.id}" is used more than once`);
    else ids.set(f.id, n);
    if (typeof f.name !== "string" || f.name.trim() === "") errors.push(`${where}.name must be a non-empty string`);
    else {
      const key = f.name.trim().toLowerCase();
      if (names.has(key)) errors.push(`Feature name "${f.name}" is used more than once`);
      else names.set(key, n);
    }
    if (!Array.isArray(f.paths) || f.paths.length === 0) errors.push(`${where}.paths must be a non-empty list of globs`);
    else f.paths.forEach((g, k) => {
      const problem = globProblem(g);
      if (problem) errors.push(`${where}.paths[${k}] ${problem}`);
      else globs.push({ where: `${where}.paths[${k}]`, glob: g });
    });
    if (f.switches !== "none") {
      if (!Array.isArray(f.switches) || f.switches.length === 0) {
        errors.push(`${where}.switches must be "none" or a non-empty list`);
      } else {
        f.switches.forEach((sw, k) => {
          const w = `${where}.switches[${k}]`;
          if (!isPlainObject(sw)) { errors.push(`${w} must be an object`); return; }
          checkKeys(sw, SWITCH_KEYS, w, errors);
          if (typeof sw.key !== "string" || sw.key.trim() === "") errors.push(`${w}.key must be a non-empty string`);
          if (!SWITCH_TYPES.has(sw.type)) errors.push(`${w}.type must be one of ${[...SWITCH_TYPES].join(", ")}`);
          checkRef(sw.ref, `${w}.ref`, errors, refs, { allowUrl: false });
        });
      }
    }
    if (!isPlainObject(f.surfaces)) {
      errors.push(`${where}.surfaces must be an object with web, server, ios and android`);
    } else {
      for (const k of Object.keys(f.surfaces)) if (!SURFACES.includes(k)) errors.push(`${where}.surfaces has an unknown surface "${k}"`);
      for (const s of SURFACES) {
        const st = f.surfaces[s];
        const w = `${where}.surfaces.${s}`;
        if (!isPlainObject(st)) { errors.push(`${w} must be an object`); continue; }
        checkKeys(st, FEATURE_SURFACE_KEYS, w, errors);
        if (!STATES.has(st.state)) errors.push(`${w}.state must be one of ${[...STATES].join(", ")}`);
        else if (st.state !== "unknown" && (!("evidence" in st) || !("checked" in st))) {
          errors.push(`${w} is "${st.state}" and needs "evidence" and a "checked" date`);
        }
        if ("evidence" in st) checkRef(st.evidence, `${w}.evidence`, errors, refs);
        if ("checked" in st) checkDate(st.checked, `${w}.checked`, errors, dates);
      }
    }
    checkDate(f.checked, `${where}.checked`, errors, dates);
    if ("note" in f && (typeof f.note !== "string" || f.note.length > 280)) errors.push(`${where}.note must be a string of at most 280 characters`);
  });
  return { refs, dates, globs, versions };
}

function parseMapText(text, errors) {
  let map;
  try { map = JSON.parse(text); } catch (e) { errors.push(`${MAP_PATH} is not valid JSON (${e.message})`); return null; }
  for (const d of findDuplicateKeys(text)) errors.push(`Duplicate JSON key ${d}`);
  return map;
}

/** Parse + schema only: what the reference (merge-base) map has to pass. */
export function schemaErrors(text) {
  const errors = [];
  const map = parseMapText(text, errors);
  if (map !== null) checkSchema(map, errors);
  return errors;
}

function storeVersionAt(repo, commit) {
  const text = readAt(repo, commit, VERSION_JSON);
  if (text === null) return null;
  try {
    const v = JSON.parse(text).version;
    return typeof v === "string" && SEMVER_RE.test(v) ? v : null;
  } catch { return null; }
}

/** Rules 1–6 on the head map. */
function fullErrors(text, ctx) {
  const errors = [];
  const map = parseMapText(text, errors);
  if (map === null) return errors;
  const { refs, dates, globs, versions } = checkSchema(map, errors);
  const tracked = trackedFiles(ctx.repo, ctx.head);
  const trackedSet = new Set(tracked);

  for (const r of refs) if (!trackedSet.has(r.path)) errors.push(`${r.where} points to ${r.path}, which is not a tracked file`);

  const latest = latestAllowedDate(ctx.nowMs);
  for (const d of dates) if (d.value > latest) errors.push(`${d.where} (${d.value}) is in the future`);

  for (const g of globs) {
    const re = globToRegExp(g.glob);
    if (!tracked.some((f) => re.test(f))) errors.push(`${g.where} "${g.glob}" matches no tracked file`);
    for (const p of PROTECTED_PATHS) if (re.test(p)) errors.push(`${g.where} "${g.glob}" must not cover ${p}`);
  }

  const keys = parseRemoteFlagKeys(readAt(ctx.repo, ctx.head, REMOTE_FLAGS));
  if (keys === null) {
    errors.push(`Could not read REMOTE_FLAG_KEYS from ${REMOTE_FLAGS}; update the feature-map check to read the new form`);
  } else if (Array.isArray(map.features)) {
    const mapped = new Set();
    for (const f of map.features) {
      if (isPlainObject(f) && Array.isArray(f.switches)) {
        for (const sw of f.switches) if (isPlainObject(sw) && sw.type === "client-flag") mapped.add(sw.key);
      }
    }
    for (const k of keys) if (!mapped.has(k)) errors.push(`Client flag "${k}" from ${REMOTE_FLAGS} is not mapped as a client-flag switch`);
  }

  if (versions.length) {
    const storeCap = [storeVersionAt(ctx.repo, ctx.baseTip), storeVersionAt(ctx.repo, ctx.head)]
      .filter(Boolean).sort(compareSemver).pop();
    const mainTip = resolveCommit(ctx.repo, ctx.mainRef);
    for (const v of versions) {
      if (v.kind === "store") {
        if (!storeCap) errors.push(`${v.where}: no readable ${VERSION_JSON} on the base tip or head to compare with`);
        else if (compareSemver(v.value, storeCap) > 0) {
          errors.push(`${v.where} ${v.value} is higher than ${VERSION_JSON} on the base tip and head (${storeCap})`);
        }
        continue;
      }
      if (!commitExists(ctx.repo, v.value)) { errors.push(`${v.where} ${v.value.slice(0, 12)} is not a known commit`); continue; }
      if (!mainTip) { errors.push(`${v.where}: ${ctx.mainRef} is not available to check reachability`); continue; }
      const onMain = isAncestor(ctx.repo, v.value, mainTip);
      if (v.kind === "main" && !onMain) {
        errors.push(`${v.where} ${v.value.slice(0, 12)} is not reachable from the ${ctx.mainRef} tip; keep it "unknown" for deploys from other branches`);
      }
      if (v.kind === "ota" && !onMain && !taggedContains(ctx.repo, v.value)) {
        errors.push(`${v.where} ${v.value.slice(0, 12)} is not reachable from the ${ctx.mainRef} tip or any tag; keep it "unknown"`);
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------- gate

function listFiles(files) {
  const shown = files.slice(0, 8).join(", ");
  return files.length > 8 ? `${shown} and ${files.length - 8} more` : shown;
}

/** Run a frozen command from the copy of this file stored at `commit`. */
function runFrozen(repo, commit, command, args) {
  if (!existsAt(repo, commit, VALIDATOR_PATH)) return { missing: true };
  const dir = mkdtempSync(path.join(tmpdir(), "feature-map-"));
  try {
    const file = path.join(dir, "feature-map-check.mjs");
    writeFileSync(file, showAt(repo, commit, VALIDATOR_PATH));
    const r = spawnSync(process.execPath, [file, command, "--repo", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    let result = null;
    try { result = JSON.parse((r.stdout || "").trim().split("\n").pop()); } catch { /* handled below */ }
    if (!result || result.interface !== command || (r.status !== 0 && r.status !== 1)) {
      const why = (result && result.error) || (r.stderr || "").trim().split("\n").pop() || `exit ${r.status}`;
      return { error: why };
    }
    return { result, status: r.status };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const MERGE_OR_REBASE = "Merge or rebase on the base branch, then push again.";

export function gate(opts) {
  const repo = opts.repo;
  const out = { errors: [], notices: [], drift: [], updated: [], notes: [] };
  const finish = () => report(out, opts);

  const baseTip = resolveCommit(repo, opts.base);
  const head = resolveCommit(repo, opts.head);
  if (!baseTip) out.errors.push(`Base ${opts.base} is not available, so the check can't decide. It never passes without it.`);
  if (!head) out.errors.push(`Head ${opts.head} is not available, so the check can't decide.`);
  if (!baseTip || !head) return finish();
  const mbOut = git(repo, ["merge-base", baseTip, head], { allowFail: true });
  const mb = mbOut && mbOut.trim();
  if (!mb) { out.errors.push("No merge-base between the base branch and this branch, so the check can't decide."); return finish(); }

  const inBase = existsAt(repo, baseTip, MAP_PATH);
  const inRef = existsAt(repo, mb, MAP_PATH);
  const inHead = existsAt(repo, head, MAP_PATH);

  if (!inHead) {
    if (inRef) out.errors.push(`${MAP_PATH} was deleted on this branch. Restore it; the feature map is required once it exists.`);
    else if (inBase) out.errors.push(`This branch predates the feature map. ${MERGE_OR_REBASE}`);
    else out.notices.push("No feature map on this base; nothing to check.");
    return finish();
  }

  const headText = showAt(repo, head, MAP_PATH);
  const ctx = { repo, head, baseTip, mainRef: opts.mainRef, nowMs: opts.nowMs };
  const headErrors = fullErrors(headText, ctx);
  out.errors.push(...headErrors);

  if (!inRef) {
    if (!inBase) {
      out.notices.push("First feature map on this base: only the head map is validated.");
      return finish();
    }
    // The branch started before the map landed but carries a copy of it:
    // there is no reference for drift, so only entries on the base branch apply.
    out.notices.push("The feature map landed on the base branch after this branch started: changed files are checked against the entries there.");
    newerCheck(repo, baseTip, mb, head, out);
    return finish();
  }

  // Changes to the check itself are listed for reviewers.
  const raw = rawChangedFiles(repo, mb, head);
  const meta = [VALIDATOR_PATH, VALIDATOR_TEST_PATH, WORKFLOW_PATH].filter((f) => raw.includes(f));
  const refText = showAt(repo, mb, MAP_PATH);
  try {
    const before = JSON.parse(refText).exclude;
    const after = JSON.parse(headText).exclude;
    if (canonical(before) !== canonical(after)) meta.push(`${MAP_PATH} "exclude"`);
  } catch { /* an unreadable map is reported elsewhere */ }
  if (meta.length) {
    out.notes.push(`This pull request changes the feature-map check: ${meta.join(", ")}. The drift comparison uses the copy already merged on the base branch, so changes to it take effect after merge; reviewers should check changes to the check itself.`);
  }

  const refErrors = schemaErrors(refText);
  if (refErrors.length === 0) {
    const r = runFrozen(repo, mb, "drift-v1", ["--ref", mb, "--head", head]);
    if (r.missing) out.errors.push(`The merge-base of this branch has the feature map but not its check. ${MERGE_OR_REBASE}`);
    else if (r.error) out.errors.push(`The drift check couldn't decide: ${r.error}`);
    else {
      out.drift.push(...r.result.drift);
      if (Array.isArray(r.result.affected)) {
        out.updated.push(...r.result.affected.filter((a) => a.updated).map(({ id, files }) => ({ id, files })));
      }
    }
  } else {
    strictMode(repo, mb, head, headText, refText, headErrors, refErrors, out);
  }

  if (baseTip !== mb && inBase) newerCheck(repo, baseTip, mb, head, out);
  return finish();
}

/** Entries added or widened on the base branch after this branch started (base-tip copy). */
function newerCheck(repo, baseTip, mb, head, out) {
  const r = runFrozen(repo, baseTip, "newer-v1", ["--base", baseTip, "--ref", mb, "--head", head]);
  if (r.missing) out.errors.push(`The base branch has the feature map but not its check, so the check can't decide. ${MERGE_OR_REBASE}`);
  else if (r.error) out.errors.push(`The comparison with entries on the base branch couldn't decide (${r.error}). ${MERGE_OR_REBASE}`);
  else {
    for (const n of r.result.newer) {
      out.errors.push(`Entry "${n.id}" was added or changed on the base branch after this branch started, and this PR changes ${listFiles(n.files)}. Merge or rebase on the base branch and update the map.`);
    }
  }
}

/** The reference map is broken: no exclusions, head map must be valid and an entry must change. */
function strictMode(repo, mb, head, headText, refText, headErrors, refErrors, out) {
  out.notices.push(`The feature map at the merge-base fails the schema (${refErrors[0]}${refErrors.length > 1 ? `, and ${refErrors.length - 1} more` : ""}). Using strict mode: no exclusions.`);
  let headCore;
  try { headCore = readCoreMap(headText, "The head feature map"); } catch (e) {
    out.errors.push(`Strict mode: ${e.message}`);
    return;
  }
  const { kept } = changedForDrift(repo, mb, head);
  const affected = [];
  for (const [id, h] of headCore.entries) {
    const files = kept.filter((f) => matchesAny(f, h.globs));
    if (files.length) affected.push({ id, files });
  }
  if (!affected.length) return;
  if (headErrors.length) out.errors.push("Strict mode: a mapped file changed, so the head feature map must pass every check.");
  let refParsed;
  try { refParsed = JSON.parse(refText); } catch { return; } // unparseable reference: a valid head map is the update
  const before = Array.isArray(refParsed?.features) ? refParsed.features.map(canonical) : null;
  const after = JSON.parse(headText).features.map(canonical);
  const differs = before === null || before.length !== after.length || after.some((c, k) => c !== before[k]);
  for (const a of affected) (differs ? out.updated : out.drift).push(a);
}

function report(out, opts) {
  const lines = [];
  const problems = out.errors.length + out.drift.length;
  if (out.drift.length) {
    lines.push(`Feature map: ${out.drift.length} ${out.drift.length === 1 ? "entry needs" : "entries need"} an update`);
    for (const d of out.drift) {
      lines.push(`- ${d.id}: ${listFiles(d.files)} changed; ${MAP_PATH} entry "${d.id}" unchanged.`);
      lines.push(`  Review the entry against the change and update it (at minimum its "checked" date).`);
    }
  }
  if (out.errors.length) {
    lines.push(`Feature map: ${out.errors.length} ${out.errors.length === 1 ? "problem" : "problems"}`);
    for (const e of out.errors) lines.push(`- ${e}`);
  }
  if (out.updated.length) {
    lines.push("Updated entries for the changed files:");
    for (const u of out.updated) lines.push(`- ${u.id}: ${listFiles(u.files)}`);
  }
  for (const n of out.notices) lines.push(`Note: ${n}`);
  for (const n of out.notes) lines.push(`Note: ${n}`);
  lines.push(problems ? "Feature map: FAILED" : "Feature map: OK");
  const text = lines.join("\n");
  console.log(text);
  if (process.env.GITHUB_ACTIONS === "true" && problems) {
    console.log(`::error title=Feature map::${problems} problem(s); see the job summary.`);
  }
  if (opts.summary) {
    try { appendFileSync(opts.summary, `## Feature map\n\n\`\`\`text\n${text}\n\`\`\`\n`); } catch { /* summary is optional */ }
  }
  return problems ? 1 : 0;
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const opts = {};
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (!a.startsWith("--") || k + 1 >= argv.length) throw new CheckError(`Unexpected argument ${a}`);
    opts[a.slice(2)] = argv[++k];
  }
  return opts;
}

const USAGE = "usage: feature-map-check.mjs gate --base <ref> --head <ref> [--repo <dir>] [--main-ref <ref>] [--summary <file>] [--now <iso>]\n"
  + "       feature-map-check.mjs drift-v1 [--repo <dir>] --ref <commit> --head <commit>\n"
  + "       feature-map-check.mjs newer-v1 [--repo <dir>] --base <commit> --ref <commit> --head <commit>";

function frozen(command, fn) {
  try {
    const result = fn();
    console.log(JSON.stringify(result));
    const hits = command === "drift-v1" ? result.drift.length : result.newer.length;
    return hits ? 1 : 0;
  } catch (e) {
    const message = e instanceof CheckError ? e.message : `unexpected error: ${e && e.message}`;
    console.log(JSON.stringify({ interface: command, error: message }));
    console.error(message);
    return 2;
  }
}

export function main(argv) {
  const [command, ...rest] = argv;
  let opts;
  try { opts = parseArgs(rest); } catch (e) { console.error(`${e.message}\n${USAGE}`); return 2; }
  const repo = path.resolve(opts.repo || ".");
  if (command === "drift-v1") {
    if (!opts.ref || !opts.head) { console.error(USAGE); return 2; }
    return frozen(command, () => driftV1(repo, opts.ref, opts.head));
  }
  if (command === "newer-v1") {
    if (!opts.base || !opts.ref || !opts.head) { console.error(USAGE); return 2; }
    return frozen(command, () => newerV1(repo, opts.base, opts.ref, opts.head));
  }
  if (command === "gate") {
    if (!opts.base || !opts.head) { console.error(USAGE); return 2; }
    const nowMs = opts.now ? Date.parse(opts.now) : Date.now();
    if (Number.isNaN(nowMs)) { console.error(`Invalid --now ${opts.now}`); return 2; }
    try {
      return gate({ repo, base: opts.base, head: opts.head, mainRef: opts["main-ref"] || "origin/main", summary: opts.summary, nowMs });
    } catch (e) {
      const message = e instanceof CheckError ? e.message : `unexpected error: ${e && e.stack}`;
      const text = `Feature map: the check couldn't decide (${message}). It never passes in that case.\nFeature map: FAILED`;
      console.log(text);
      console.log("::error title=Feature map::The check couldn't decide; see the job summary.");
      if (opts.summary) {
        try { appendFileSync(opts.summary, `## Feature map\n\n\`\`\`text\n${text}\n\`\`\`\n`); } catch { /* summary is optional */ }
      }
      return 1;
    }
  }
  console.error(USAGE);
  return 2;
}

function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch { return false; }
}

if (isMain()) process.exitCode = main(process.argv.slice(2));
