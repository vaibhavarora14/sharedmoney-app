// Tests for scripts/ci/feature-map-check.mjs (#830). Each scenario builds a
// temporary git repository, so nothing depends on this repository's history.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonical,
  findDuplicateKeys,
  globProblem,
  globToRegExp,
  latestAllowedDate,
  parseRemoteFlagKeys,
} from "./feature-map-check.mjs";

const VALIDATOR = fileURLToPath(new URL("./feature-map-check.mjs", import.meta.url));
const VALIDATOR_SOURCE = readFileSync(VALIDATOR, "utf8");
const WORKFLOW = fileURLToPath(new URL("../../.github/workflows/pr-check.yml", import.meta.url));
const NOW = "2026-12-31T00:00:00Z";
const DAY = "2026-12-01";

// Isolate git from any user or system configuration (signing, hooks, names).
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_TERMINAL_PROMPT: "0",
};
delete GIT_ENV.GITHUB_ACTIONS;

const unknown = () => ({ web: { state: "unknown" }, server: { state: "unknown" }, ios: { state: "unknown" }, android: { state: "unknown" } });

function baseMap() {
  return {
    schemaVersion: 1,
    surfaces: {
      web: { liveVersion: "unknown" },
      server: { liveVersion: "unknown" },
      ios: { liveVersion: "unknown", ota: "unknown" },
      android: { liveVersion: "unknown" },
    },
    exclude: ["**/*.test.ts", "**/*.md"],
    features: [
      {
        id: "alpha",
        name: "Alpha",
        paths: ["app/alpha.ts"],
        switches: [{ key: "guest_mode", type: "client-flag", ref: "mobile/utils/remoteFlags.ts" }],
        surfaces: unknown(),
        checked: DAY,
      },
      { id: "beta", name: "Beta", paths: ["app/beta/**"], switches: "none", surfaces: unknown(), checked: DAY },
      {
        id: "upgrade",
        name: "Upgrade gate",
        paths: ["supabase/functions/_shared/version-config.ts"],
        switches: "none",
        surfaces: unknown(),
        checked: DAY,
      },
    ],
  };
}

const VERSION_CONFIG = (min, latest) =>
  `export const VERSION_CONFIG = {\n  MIN_SUPPORTED_VERSION: "${min}",\n  LATEST_VERSION: "${latest}",\n};\n`;
const REMOTE_FLAGS = (keys) =>
  `export const REMOTE_FLAG_KEYS = [\n${keys.map((k) => `  "${k}",`).join("\n")}\n] as const;\n`;

class Repo {
  constructor() {
    this.dir = mkdtempSync(path.join(tmpdir(), "fmc-test-"));
    this.git("init", "-q", "-b", "main");
  }
  git(...args) {
    const r = spawnSync("git", args, { cwd: this.dir, env: GIT_ENV, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  }
  write(file, content) {
    const full = path.join(this.dir, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
    return this;
  }
  read(file) {
    return readFileSync(path.join(this.dir, file), "utf8");
  }
  map(m, indent = 2) {
    return this.write("docs/feature-map.json", `${JSON.stringify(m, null, indent)}\n`);
  }
  editMap(fn) {
    const m = JSON.parse(this.read("docs/feature-map.json"));
    fn(m);
    return this.map(m);
  }
  rm(file) {
    this.git("rm", "-q", file);
    return this;
  }
  commit(msg = "change") {
    this.git("add", "-A");
    this.git("commit", "-q", "--allow-empty", "-m", msg);
    return this.git("rev-parse", "HEAD");
  }
  checkout(...args) {
    this.git("checkout", "-q", ...args);
    return this;
  }
  gate({ base = "main", head = "feature", mainRef = "main", now = NOW, validator = VALIDATOR } = {}) {
    const summary = path.join(this.dir, "..", `${path.basename(this.dir)}-summary.md`);
    const r = spawnSync(process.execPath, [validator, "gate", "--repo", this.dir, "--base", base, "--head", head,
      "--main-ref", mainRef, "--now", now, "--summary", summary], { env: GIT_ENV, encoding: "utf8" });
    let summaryText = "";
    try { summaryText = readFileSync(summary, "utf8"); rmSync(summary); } catch { /* none */ }
    return { code: r.status, out: `${r.stdout}${r.stderr}`, summary: summaryText };
  }
  cleanup() {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** A repo whose main has the map and validator, checked out on branch `feature`. */
function setup({ withMap = true, map = baseMap(), validator = VALIDATOR_SOURCE } = {}) {
  const repo = new Repo();
  repo.write("scripts/ci/feature-map-check.mjs", validator)
    .write("mobile/utils/remoteFlags.ts", REMOTE_FLAGS(["guest_mode"]))
    .write("mobile/version.json", '{\n  "version": "2.0.0",\n  "buildNumber": 1\n}\n')
    .write("supabase/functions/_shared/version-config.ts", VERSION_CONFIG("1.0.0", "2.0.0"))
    .write("app/alpha.ts", "export const alpha = 1;\n")
    .write("app/alpha.test.ts", "// test\n")
    .write("app/beta/one.ts", "export const one = 1;\n")
    .write("app/other.ts", "export const other = 1;\n")
    .write("docs/guide.md", "# Guide\n");
  if (withMap) repo.map(map);
  repo.commit("base");
  repo.checkout("-b", "feature");
  return repo;
}

function scenario(name, fn) {
  test(name, () => {
    const repos = [];
    try { fn((opts) => { const r = setup(opts); repos.push(r); return r; }); } finally { for (const r of repos) r.cleanup(); }
  });
}

const passes = (res) => assert.equal(res.code, 0, res.out);
const fails = (res, ...patterns) => {
  assert.equal(res.code, 1, res.out);
  for (const p of patterns) assert.match(res.out, p);
};

// ---------------------------------------------------------------- drift rule

scenario("S1 edit a mapped file with the map unchanged fails and names the entry", (make) => {
  const repo = make();
  repo.write("app/alpha.ts", "export const alpha = 2;\n").commit();
  const res = repo.gate();
  fails(res, /1 entry needs an update/, /- alpha: app\/alpha\.ts changed; docs\/feature-map\.json entry "alpha" unchanged\./,
    /at minimum its "checked" date/);
  assert.match(res.summary, /entry "alpha" unchanged/);
});

scenario("S2 the same edit plus an update to that entry passes", (make) => {
  const repo = make();
  repo.write("app/alpha.ts", "export const alpha = 2;\n");
  repo.editMap((m) => { m.features[0].checked = "2026-12-30"; }).commit();
  const res = repo.gate();
  passes(res);
  assert.match(res.summary, /Updated entries for the changed files:\n- alpha: app\/alpha\.ts/);
});

scenario("S3 updating a different entry does not count", (make) => {
  const repo = make();
  repo.write("app/alpha.ts", "export const alpha = 2;\n");
  repo.editMap((m) => { m.features[1].checked = "2026-12-30"; }).commit();
  fails(repo.gate(), /- alpha: /);
});

scenario("S4 a test or doc file under a mapped folder is excluded", (make) => {
  const repo = make({ map: (() => { const m = baseMap(); m.features[1].paths = ["app/**"]; m.features[0].paths = ["app/alpha.ts"]; return m; })() });
  repo.write("app/alpha.test.ts", "// changed test\n").write("app/notes.md", "# notes\n").commit();
  passes(repo.gate());
});

scenario("S5 indentation-only or comment-only edits still need a map update", (make) => {
  const repo = make();
  repo.write("app/alpha.ts", "  export const alpha = 1;\n").commit();
  fails(repo.gate(), /- alpha: /);
  repo.checkout("-q", "-B", "feature", "main");
  repo.write("app/alpha.ts", "export const alpha = 1; // why\n").commit();
  assert.deepEqual(repo.git("diff", "--name-only", "main", "feature").split("\n"), ["app/alpha.ts"]);
  fails(repo.gate(), /- alpha: /);
});

scenario("S1b a mode-only change to a mapped file still needs a map update", (make) => {
  const repo = make();
  chmodSync(path.join(repo.dir, "app/alpha.ts"), 0o755);
  repo.commit();
  fails(repo.gate(), /- alpha: app\/alpha\.ts changed/);
});

scenario("S3b adding an entry for the changed file, or removing its entry, counts as the update", (make) => {
  const repo = make();
  repo.write("app/other.ts", "export const other = 2;\n");
  repo.editMap((m) => { m.features.push({ id: "other", name: "Other", paths: ["app/other.ts"], switches: "none", surfaces: unknown(), checked: DAY }); }).commit();
  const res = repo.gate();
  passes(res);
  assert.match(res.summary, /- other: app\/other\.ts/);
  repo.checkout("-q", "-B", "feature", "main");
  repo.write("app/beta/one.ts", "export const one = 2;\n");
  repo.editMap((m) => { m.features.splice(1, 1); }).commit();
  passes(repo.gate());
});

scenario("S6 PR Version Sync changes (version.json and LATEST_VERSION only) pass", (make) => {
  const repo = make();
  repo.write("mobile/version.json", '{\n  "version": "2.1.0",\n  "buildNumber": 2\n}\n')
    .write("supabase/functions/_shared/version-config.ts", VERSION_CONFIG("1.0.0", "2.1.0"))
    .commit("chore: auto-sync version with PR title [bot]");
  passes(repo.gate());
});

scenario("S6c deleting or duplicating the LATEST_VERSION line is not a version sync", (make) => {
  const repo = make();
  repo.write("supabase/functions/_shared/version-config.ts", VERSION_CONFIG("1.0.0", "2.0.0").replace(/ {2}LATEST_VERSION.*\n/, "")).commit();
  fails(repo.gate(), /- upgrade: supabase\/functions\/_shared\/version-config\.ts changed/);
  repo.checkout("-q", "-B", "feature", "main");
  repo.write("supabase/functions/_shared/version-config.ts", VERSION_CONFIG("1.0.0", "2.0.0").replace(/( {2}LATEST_VERSION.*\n)/, "$1  LATEST_VERSION: \"2.1.0\",\n")).commit();
  fails(repo.gate(), /- upgrade: /);
});

scenario("S6b a content line that looks like a diff header is not ignored in version-config.ts", (make) => {
  const repo = make();
  repo.write("supabase/functions/_shared/version-config.ts", `${VERSION_CONFIG("1.0.0", "2.1.0")}++ extra\n`).commit();
  fails(repo.gate(), /- upgrade: supabase\/functions\/_shared\/version-config\.ts changed/);
});

scenario("S7 any other edit to version-config.ts while mapped fails", (make) => {
  const repo = make();
  repo.write("supabase/functions/_shared/version-config.ts", VERSION_CONFIG("1.5.0", "2.1.0")).commit();
  fails(repo.gate(), /- upgrade: supabase\/functions\/_shared\/version-config\.ts changed/);
});

scenario("S8 renaming or deleting a mapped file fails for drift and the stale glob", (make) => {
  const repo = make();
  repo.git("mv", "app/alpha.ts", "app/alpha2.ts");
  repo.commit();
  fails(repo.gate(), /- alpha: app\/alpha\.ts changed/, /"app\/alpha\.ts" matches no tracked file/);
  const del = make();
  del.rm("app/alpha.ts").commit();
  fails(del.gate(), /- alpha: /, /matches no tracked file/);
});

scenario("S9 a REMOTE_FLAG_KEYS entry missing from the map fails", (make) => {
  const repo = make();
  repo.write("mobile/utils/remoteFlags.ts", REMOTE_FLAGS(["guest_mode", "guest_cleanup"])).commit();
  fails(repo.gate(), /Client flag "guest_cleanup" from mobile\/utils\/remoteFlags\.ts is not mapped/);
});

scenario("S9b an unparseable REMOTE_FLAG_KEYS list fails", (make) => {
  const repo = make();
  repo.write("mobile/utils/remoteFlags.ts", "export const REMOTE_FLAG_KEYS = [...OTHER] as const;\n").commit();
  fails(repo.gate(), /Could not read REMOTE_FLAG_KEYS/);
});

scenario("S10 schema violations each fail", (make) => {
  const repo = make();
  const variants = [
    ["duplicate id", (m) => { m.features[1].id = "alpha"; }, /Feature id "alpha" is used more than once/],
    ["bad enum", (m) => { m.features[0].surfaces.web.state = "maybe"; }, /surfaces\.web\.state must be one of/],
    ["bad switch type", (m) => { m.features[0].switches[0].type = "flag"; }, /\.type must be one of/],
    ["version without a source", (m) => { m.surfaces.ios.liveVersion = "1.0.0"; }, /needs a "source" and a "checked" date/],
    ["source not a path or https", (m) => { Object.assign(m.surfaces.ios, { liveVersion: "1.0.0", source: "http://example.com/x", checked: DAY }); },
      /surfaces\.ios\.source must be a tracked repo path/],
    ["untracked evidence path", (m) => { m.features[0].surfaces.web = { state: "on", evidence: "docs/missing.md", checked: DAY }; },
      /points to docs\/missing\.md, which is not a tracked file/],
    ["state without evidence", (m) => { m.features[0].surfaces.web = { state: "on" }; }, /needs "evidence" and a "checked" date/],
    ["future checked date", (m) => { m.features[0].checked = "2027-02-01"; }, /\(2027-02-01\) is in the future/],
    ["impossible date", (m) => { m.features[0].checked = "2026-02-30"; }, /must be an ISO date/],
    ["unknown field", (m) => { m.features[0].owner = "x"; }, /unknown field "owner"/],
    ["non-kebab id", (m) => { m.features[0].id = "Alpha_1"; }, /\.id must be kebab-case/],
    ["unsupported glob", (m) => { m.features[0].paths = ["app/alph?.ts"]; }, /may use only \* and \*\* wildcards/],
    ["** inside a segment", (m) => { m.features[1].paths = ["app/b**"]; }, /may use \*\* only as a whole path segment/],
  ];
  for (const [label, fn, pattern] of variants) {
    repo.checkout("-q", "-B", "feature", "main");
    repo.editMap(fn).commit(label);
    const res = repo.gate();
    assert.equal(res.code, 1, `${label}: ${res.out}`);
    assert.match(res.out, pattern, label);
  }
  // Duplicate JSON keys are invisible to JSON.parse, so the raw text is scanned.
  repo.checkout("-q", "-B", "feature", "main");
  const text = repo.read("docs/feature-map.json").replace('"id": "beta",', '"id": "beta",\n      "id": "beta",');
  repo.write("docs/feature-map.json", text).commit("dup key");
  fails(repo.gate(), /Duplicate JSON key \$\.features\[1\]\.id/);
});

scenario("S11 widening exclude in the PR does not exempt its own edit", (make) => {
  const repo = make();
  repo.write("app/alpha.ts", "export const alpha = 2;\n");
  repo.editMap((m) => { m.exclude.push("app/alpha.ts"); }).commit();
  const res = repo.gate();
  fails(res, /- alpha: /);
  assert.match(res.out, /changes the feature-map check: docs\/feature-map\.json "exclude"/);
});

scenario("S12 a branch behind main gets no credit for main's edit to the entry", (make) => {
  const repo = make();
  repo.checkout("main");
  repo.editMap((m) => { m.features[0].note = "reviewed on main"; }).commit("main edits alpha entry");
  repo.checkout("feature");
  repo.write("app/alpha.ts", "export const alpha = 2;\n").commit();
  fails(repo.gate(), /- alpha: /);
});

scenario("S13 a missing base commit fails closed", (make) => {
  const repo = make();
  repo.commit();
  fails(repo.gate({ base: "origin/does-not-exist" }), /is not available, so the check can't decide/);
  fails(repo.gate({ head: "0000000000000000000000000000000000000000" }), /Head .* is not available/);
});

scenario("S14 first PR: base tip and merge-base lack the map, head adds it", (make) => {
  const repo = make({ withMap: false });
  repo.map(baseMap()).write("app/alpha.ts", "export const alpha = 2;\n").commit();
  const res = repo.gate();
  passes(res);
  assert.match(res.out, /First feature map on this base: only the head map is validated/);
  repo.editMap((m) => { m.features[0].paths = ["app/nope.ts"]; }).commit();
  fails(repo.gate(), /matches no tracked file/);
});

scenario("S15 deleting the map fails", (make) => {
  const repo = make();
  repo.rm("docs/feature-map.json").commit();
  fails(repo.gate(), /docs\/feature-map\.json was deleted on this branch/);
});

scenario("S16 a stale glob on main can be fixed by the PR", (make) => {
  const repo = make();
  repo.checkout("main");
  repo.write("app/gone.ts", "x\n").commit();
  repo.editMap((m) => { m.features[0].paths.push("app/gone.ts"); }).commit();
  repo.rm("app/gone.ts").commit("main deletes a mapped file without the check");
  repo.checkout("-q", "-B", "feature", "main");
  repo.editMap((m) => { m.features[0].paths = ["app/alpha.ts"]; }).commit("fix stale glob");
  passes(repo.gate());
});

scenario("S17 a formatting-only map change does not count as an update", (make) => {
  const repo = make();
  repo.write("app/alpha.ts", "export const alpha = 2;\n");
  const m = JSON.parse(repo.read("docs/feature-map.json"));
  const reordered = { ...m, features: m.features.map((f) => Object.fromEntries(Object.entries(f).reverse())) };
  repo.map(reordered, 4).commit();
  fails(repo.gate(), /- alpha: /);
});

scenario("S18a base tip, merge-base and head all lack a map: pass with notice", (make) => {
  const repo = make({ withMap: false });
  repo.write("app/alpha.ts", "export const alpha = 2;\n").commit();
  const res = repo.gate();
  passes(res);
  assert.match(res.out, /No feature map on this base; nothing to check/);
});

for (const [label, file] of [["S18b a path the base-tip map covers", "app/alpha.ts"], ["S18c only unmapped paths", "app/other.ts"]]) {
  scenario(`${label}: branch without the map asks to merge or rebase`, (make) => {
    const repo = make({ withMap: false });
    repo.checkout("main");
    repo.map(baseMap()).commit("map lands on main");
    repo.checkout("feature");
    repo.write(file, "changed\n").commit();
    fails(repo.gate(), /This branch predates the feature map\. Merge or rebase on the base branch/);
  });
}

scenario("S18e a branch that started before the map but carries a copy is checked against the base-tip entries", (make) => {
  const repo = make({ withMap: false });
  repo.checkout("main");
  repo.map(baseMap()).commit("map lands on main");
  repo.checkout("feature");
  repo.map(baseMap()).write("app/other.ts", "export const other = 2;\n").commit();
  const res = repo.gate();
  passes(res);
  assert.match(res.out, /landed on the base branch after this branch started/);
  repo.write("app/alpha.ts", "export const alpha = 2;\n").commit();
  fails(repo.gate(), /Entry "alpha" was added or changed on the base branch.*Merge or rebase/);
});

scenario("S18d an entry added on main after the branch started asks to merge or rebase", (make) => {
  const repo = make();
  repo.checkout("main");
  repo.write("app/gamma.ts", "x\n").commit();
  repo.editMap((m) => { m.features.push({ id: "gamma", name: "Gamma", paths: ["app/gamma.ts"], switches: "none", surfaces: unknown(), checked: DAY }); })
    .commit("main maps gamma");
  repo.checkout("feature");
  repo.git("checkout", "main", "--", "app/gamma.ts");
  repo.write("app/gamma.ts", "y\n").commit();
  fails(repo.gate(), /Entry "gamma" was added or changed on the base branch.*Merge or rebase on the base branch and update the map/);
});

scenario("S19 a fix to rules 1–7 is judged by the head copy of the validator", (make) => {
  const buggy = VALIDATOR_SOURCE.replace('"checked", "note"]);', '"checked"]);');
  assert.notEqual(buggy, VALIDATOR_SOURCE, "fixture must inject the bug");
  const repo = make({ validator: buggy });
  repo.write("scripts/ci/feature-map-check.mjs", VALIDATOR_SOURCE);
  repo.write("app/alpha.ts", "export const alpha = 2;\n");
  repo.editMap((m) => { m.features[0].note = "confirmed"; }).commit();
  const res = repo.gate();
  passes(res);
  assert.match(res.out, /changes the feature-map check: scripts\/ci\/feature-map-check\.mjs/);
  assert.match(res.out, /take effect after merge/);
  // The merged (buggy) copy would have rejected the same map.
  const buggyFile = path.join(repo.dir, "..", `${path.basename(repo.dir)}-buggy.mjs`);
  writeFileSync(buggyFile, buggy);
  try { fails(repo.gate({ validator: buggyFile }), /unknown field "note"/); } finally { rmSync(buggyFile); }
});

scenario("S20 a reference map that fails the schema switches to strict mode", (make) => {
  const broken = baseMap();
  broken.features[1].surfaces.web.state = "maybe";
  const repo = make({ map: broken });
  repo.write("app/beta/one.test.ts", "// excluded normally\n").commit();
  const res = repo.gate();
  fails(res, /Using strict mode/, /- beta: app\/beta\/one\.test\.ts changed/, /must pass every check/);
  // Fixing the map alongside the mapped edit passes.
  repo.editMap((m) => { m.features[1].surfaces.web.state = "unknown"; }).commit();
  passes(repo.gate());
});

scenario("S20b an unparseable reference map: a valid head map counts as the update", (make) => {
  const repo = make();
  repo.checkout("main");
  repo.write("docs/feature-map.json", "{ not json").commit("break the map on main");
  repo.checkout("-q", "-B", "feature", "main");
  repo.map(baseMap()).write("app/alpha.ts", "export const alpha = 2;\n").commit();
  const res = repo.gate();
  passes(res);
  assert.match(res.out, /Using strict mode/);
});

scenario("S20c strict mode: a valid head map with unchanged features still needs the entry updated", (make) => {
  const broken = baseMap();
  broken.surfaces.web.liveVersion = 5;
  const repo = make({ map: broken });
  repo.editMap((m) => { m.surfaces.web.liveVersion = "unknown"; });
  repo.write("app/alpha.ts", "export const alpha = 2;\n").commit();
  fails(repo.gate(), /Using strict mode/, /- alpha: app\/alpha\.ts changed/);
});

scenario("S21 an entry already checked today can be confirmed by changing its note", (make) => {
  const m = baseMap();
  m.features[0].checked = "2026-12-31";
  const repo = make({ map: m });
  repo.write("app/alpha.ts", "export const alpha = 2;\n");
  repo.editMap((x) => { x.features[0].note = "re-confirmed after refactor"; }).commit();
  passes(repo.gate());
});

scenario("S22/S23 ota must be on main or tagged, not only on another branch", (make) => {
  const repo = make();
  repo.checkout("-b", "hotfix");
  const tagged = repo.write("app/hotfix.ts", "x\n").commit("hotfix");
  repo.git("tag", "v2.0.1-ota", tagged);
  const untagged = repo.write("app/hotfix.ts", "y\n").commit("untagged");
  repo.checkout("feature");
  repo.editMap((m) => { Object.assign(m.surfaces.ios, { ota: tagged, otaSource: "https://example.com/release", otaChecked: DAY }); }).commit();
  passes(repo.gate());
  repo.editMap((m) => { m.surfaces.ios.ota = untagged; }).commit();
  fails(repo.gate(), /surfaces\.ios\.ota .* is not reachable from the main tip or any tag/);
});

scenario("S24 merging main (which changed a mapped file and its entry) passes", (make) => {
  const repo = make();
  repo.checkout("main");
  repo.write("app/alpha.ts", "export const alpha = 3;\n");
  repo.editMap((m) => { m.features[0].checked = "2026-12-20"; }).commit("main changes alpha");
  repo.checkout("feature");
  repo.write("app/other.ts", "export const other = 2;\n").commit();
  repo.git("merge", "-q", "--no-edit", "main");
  passes(repo.gate());
});

scenario("S25 duplicate feature names fail", (make) => {
  const repo = make();
  repo.editMap((m) => { m.features[1].name = "alpha"; }).commit();
  fails(repo.gate(), /Feature name "alpha" is used more than once/);
});

scenario("S26 globs may not cover version, manifest or map files", (make) => {
  const repo = make();
  for (const glob of ["mobile/*.json", "docs/**", "mobile/**"]) {
    repo.checkout("-q", "-B", "feature", "main");
    repo.editMap((m) => { m.features[1].paths = [glob]; }).commit(glob);
    fails(repo.gate(), /must not cover (mobile\/version\.json|docs\/feature-map\.json)/);
  }
});

scenario("S27 iOS liveVersion above both base-tip and head version.json fails", (make) => {
  const repo = make();
  repo.editMap((m) => { Object.assign(m.surfaces.ios, { liveVersion: "2.0.1", source: "https://example.com/store", checked: DAY }); }).commit();
  fails(repo.gate(), /surfaces\.ios\.liveVersion 2\.0\.1 is higher than mobile\/version\.json on the base tip and head \(2\.0\.0\)/);
});

scenario("S27b a branch behind main may record the base-tip store version", (make) => {
  const repo = make();
  repo.checkout("main");
  repo.write("mobile/version.json", '{\n  "version": "2.1.0",\n  "buildNumber": 2\n}\n').commit("release 2.1.0");
  repo.checkout("feature");
  repo.editMap((m) => { Object.assign(m.surfaces.android, { liveVersion: "2.1.0", source: "https://example.com/store", checked: DAY }); }).commit();
  passes(repo.gate());
});

scenario("S28 web liveVersion must be reachable from the main tip", (make) => {
  const repo = make();
  const side = repo.write("app/side.ts", "x\n").commit("side commit");
  repo.git("reset", "-q", "--hard", "main");
  repo.editMap((m) => { Object.assign(m.surfaces.web, { liveVersion: side, source: "https://example.com/deploy", checked: DAY }); }).commit();
  fails(repo.gate(), /surfaces\.web\.liveVersion .* is not reachable from the main tip/);
  const onMain = repo.git("rev-parse", "main");
  repo.editMap((m) => { m.surfaces.web.liveVersion = onMain; }).commit();
  passes(repo.gate());
});

// ---------------------------------------------------------------- r5 review points

scenario("old branch whose merge-base has the map but not the validator: merge or rebase, no crash", (make) => {
  const repo = make();
  repo.checkout("main");
  repo.rm("scripts/ci/feature-map-check.mjs").commit("history without the validator");
  repo.checkout("-q", "-B", "feature", "main");
  repo.write("app/alpha.ts", "export const alpha = 2;\n").commit();
  const res = repo.gate();
  fails(res, /has the feature map but not its check\. Merge or rebase on the base branch/);
  assert.doesNotMatch(res.out, /ERR_MODULE_NOT_FOUND|Cannot find module/);
});

scenario("broken map on main: a branch behind it is asked to merge or rebase", (make) => {
  const repo = make();
  repo.checkout("main");
  repo.write("docs/feature-map.json", "{ broken").commit("main map broken");
  repo.checkout("feature");
  repo.write("app/other.ts", "export const other = 2;\n").commit();
  fails(repo.gate(), /The comparison with entries on the base branch couldn't decide .*Merge or rebase on the base branch/);
});

scenario("checked dates allow today in any time zone, not later", (make) => {
  const repo = make();
  // 10:00 UTC on 31 Dec is already 1 Jan in UTC+14.
  repo.editMap((m) => { m.features[0].checked = "2027-01-01"; }).commit();
  passes(repo.gate({ now: "2026-12-31T10:00:00Z" }));
  fails(repo.gate({ now: "2026-12-31T09:59:00Z" }), /is in the future/);
  repo.editMap((m) => { m.features[0].checked = "2027-01-02"; }).commit();
  fails(repo.gate({ now: "2026-12-31T23:59:00Z" }), /is in the future/);
});

scenario("frozen drift-v1 and newer-v1 interfaces: JSON line and exit codes", (make) => {
  const repo = make();
  const ref = repo.git("rev-parse", "main");
  const head = repo.write("app/alpha.ts", "export const alpha = 2;\n").commit();
  const run = (...args) => spawnSync(process.execPath, [VALIDATOR, ...args], { env: GIT_ENV, encoding: "utf8" });
  let r = run("drift-v1", "--repo", repo.dir, "--ref", ref, "--head", head);
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.stdout), {
    interface: "drift-v1",
    affected: [{ id: "alpha", files: ["app/alpha.ts"], updated: false }],
    drift: [{ id: "alpha", files: ["app/alpha.ts"] }],
  });
  r = run("drift-v1", "--repo", repo.dir, "--ref", ref, "--head", ref);
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), { interface: "drift-v1", affected: [], drift: [] });
  r = run("newer-v1", "--repo", repo.dir, "--base", ref, "--ref", ref, "--head", head);
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), { interface: "newer-v1", newer: [] });
  r = run("drift-v1", "--repo", repo.dir, "--ref", "nope", "--head", head);
  assert.equal(r.status, 2);
  assert.equal(JSON.parse(r.stdout).interface, "drift-v1");
  assert.ok(JSON.parse(r.stdout).error);
  assert.equal(run("drift-v1", "--repo", repo.dir).status, 2);
  // --repo defaults to the current directory; other --name value pairs are ignored.
  r = spawnSync(process.execPath, [VALIDATOR, "drift-v1", "--ref", ref, "--head", head, "--later-option", "x"],
    { cwd: repo.dir, env: GIT_ENV, encoding: "utf8" });
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).drift, [{ id: "alpha", files: ["app/alpha.ts"] }]);
  // An argument that isn't a --name value pair: usage on stderr, nothing on stdout.
  r = run("newer-v1", "--repo", repo.dir, "--base", ref, "--ref", ref, "--head", head, "stray");
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /usage: feature-map-check\.mjs/);
});

scenario("the drift decision comes from the merge-base copy, newer entries from the base-tip copy", (make) => {
  const lenientDrift = VALIDATOR_SOURCE.replace("drift: affected.filter((a) => !a.updated)", "drift: affected.filter(() => false)");
  assert.notEqual(lenientDrift, VALIDATOR_SOURCE, "fixture must change drift-v1");
  const repo = make({ validator: lenientDrift });
  repo.write("scripts/ci/feature-map-check.mjs", VALIDATOR_SOURCE);
  repo.write("app/alpha.ts", "export const alpha = 2;\n").commit();
  passes(repo.gate()); // the merged copy's drift-v1 decides, not the PR's

  const lenientNewer = VALIDATOR_SOURCE.replace("if (files.length) newer.push({ id, files });", "void files;");
  assert.notEqual(lenientNewer, VALIDATOR_SOURCE, "fixture must change newer-v1");
  const other = make();
  other.checkout("main");
  other.write("app/gamma.ts", "x\n").write("scripts/ci/feature-map-check.mjs", lenientNewer);
  other.editMap((m) => { m.features.push({ id: "gamma", name: "Gamma", paths: ["app/gamma.ts"], switches: "none", surfaces: unknown(), checked: DAY }); })
    .commit("main maps gamma");
  other.checkout("feature");
  other.write("app/gamma.ts", "y\n").commit();
  passes(other.gate()); // the base-tip copy's newer-v1 decides
});

scenario("histories without a merge-base fail closed", (make) => {
  const repo = make();
  repo.git("checkout", "-q", "--orphan", "unrelated");
  repo.commit("unrelated");
  fails(repo.gate({ head: "unrelated" }), /No merge-base between the base branch and this branch/);
});

scenario("an unexpected error in the gate fails with an annotation and a summary", (make) => {
  const crashing = VALIDATOR_SOURCE.replace("export function gate(opts) {", "export function gate(opts) {\n  throw new Error(\"boom\");");
  assert.notEqual(crashing, VALIDATOR_SOURCE, "fixture must inject the crash");
  const repo = make();
  const crashFile = path.join(repo.dir, "..", `${path.basename(repo.dir)}-crash.mjs`);
  writeFileSync(crashFile, crashing);
  try {
    const res = repo.gate({ validator: crashFile });
    assert.equal(res.code, 1, res.out);
    assert.match(res.out, /::error title=Feature map::The check couldn't decide/);
    assert.match(res.summary, /the check couldn't decide \(unexpected error: Error: boom/);
    assert.match(res.summary, /Feature map: FAILED/);
  } finally { rmSync(crashFile); }
});

// ---------------------------------------------------------------- workflow step

/** The "Find the feature-map check" step's shell script, as written in pr-check.yml. */
function findCheckScript() {
  const lines = readFileSync(WORKFLOW, "utf8").split("\n");
  const start = lines.findIndex((l) => l.trim() === "- name: Find the feature-map check");
  assert.ok(start >= 0, "step not found in pr-check.yml");
  const run = lines.findIndex((l, k) => k > start && l.trim() === "run: |");
  const body = [];
  const indent = lines[run + 1].match(/^ */)[0].length;
  for (let k = run + 1; k < lines.length; k++) {
    const l = lines[k];
    if (l.trim() !== "" && l.match(/^ */)[0].length < indent) break;
    body.push(l.slice(indent));
  }
  return body.join("\n");
}

function runFindCheck(repo) {
  repo.git("update-ref", "refs/remotes/origin/main", "main");
  const output = path.join(repo.dir, "..", `${path.basename(repo.dir)}-output`);
  writeFileSync(output, "");
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", findCheckScript()],
    { cwd: repo.dir, env: { ...GIT_ENV, BASE_REF: "main", GITHUB_OUTPUT: output }, encoding: "utf8" });
  const out = readFileSync(output, "utf8");
  rmSync(output);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, output: out };
}

scenario("workflow step: branches without the check get a clear message instead of a crash", (make) => {
  let r = runFindCheck(make());
  assert.equal(r.code, 0, r.out);
  assert.match(r.output, /present=true/);

  const old = make({ withMap: false });
  old.rm("scripts/ci/feature-map-check.mjs").commit("old branch");
  old.checkout("main");
  old.map(baseMap()).commit("map lands on main");
  old.checkout("feature");
  r = runFindCheck(old);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /This branch predates the feature-map check\. Merge or rebase on the base branch/);

  const missing = make();
  missing.rm("scripts/ci/feature-map-check.mjs").commit();
  r = runFindCheck(missing);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /feature-map-check\.mjs is missing on this branch/);

  const deleted = make();
  deleted.rm("scripts/ci/feature-map-check.mjs").rm("docs/feature-map.json").commit();
  r = runFindCheck(deleted);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /were deleted on this branch/);

  const baseDeleted = make();
  baseDeleted.rm("scripts/ci/feature-map-check.mjs").rm("docs/feature-map.json").commit("branch drops the map");
  baseDeleted.checkout("main");
  baseDeleted.rm("scripts/ci/feature-map-check.mjs").rm("docs/feature-map.json").commit("main drops the map too");
  baseDeleted.checkout("feature");
  r = runFindCheck(baseDeleted);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /were deleted on this branch/);

  const none = make({ withMap: false });
  none.rm("scripts/ci/feature-map-check.mjs").commit();
  r = runFindCheck(none);
  assert.equal(r.code, 0, r.out);
  assert.match(r.output, /present=false/);
  assert.match(r.out, /No feature map on this base/);
});

// ---------------------------------------------------------------- helpers

test("glob matcher: * stays within a segment, ** spans segments", () => {
  assert.ok(globToRegExp("app/*.ts").test("app/a.ts"));
  assert.ok(!globToRegExp("app/*.ts").test("app/x/a.ts"));
  assert.ok(globToRegExp("app/**").test("app/x/y/a.ts"));
  assert.ok(!globToRegExp("app/**").test("app"));
  assert.ok(globToRegExp("**/*.test.ts").test("a.test.ts"));
  assert.ok(globToRegExp("**/*.test.ts").test("x/y/a.test.ts"));
  assert.ok(globToRegExp("a/**/b.ts").test("a/b.ts"));
  assert.ok(globToRegExp("a/**/b.ts").test("a/x/y/b.ts"));
  assert.ok(!globToRegExp("app/a.ts").test("app/a_ts"));
  assert.equal(globProblem("app/**"), null);
  assert.match(globProblem("app/x**"), /whole path segment/);
  assert.match(globProblem("**.ts"), /whole path segment/);
});

test("duplicate keys are found at any depth; key order is ignored by canonical()", () => {
  assert.deepEqual(findDuplicateKeys('{"a":1,"b":{"c":1,"c":2},"d":[{"e":1,"e":1}]}'), ["$.b.c", "$.d[0].e"]);
  assert.deepEqual(findDuplicateKeys('{"a":"x\\"y","b":[1,2.5e3,true,null]}'), []);
  assert.equal(canonical({ b: 1, a: [1, { d: 1, c: 2 }] }), canonical({ a: [1, { c: 2, d: 1 }], b: 1 }));
  assert.notEqual(canonical([1, 2]), canonical([2, 1]));
});

test("REMOTE_FLAG_KEYS parsing and the UTC+14 date bound", () => {
  assert.deepEqual(parseRemoteFlagKeys(REMOTE_FLAGS(["guest_mode", "guest_cleanup"])), ["guest_mode", "guest_cleanup"]);
  assert.deepEqual(parseRemoteFlagKeys('export const REMOTE_FLAG_KEYS = [\n  "a", // note\n  /* b */ "c",\n] as const;'), ["a", "c"]);
  assert.equal(parseRemoteFlagKeys("export const REMOTE_FLAG_KEYS = [X] as const;"), null);
  assert.equal(parseRemoteFlagKeys("nothing here"), null);
  assert.equal(latestAllowedDate(Date.parse("2026-12-31T09:59:59Z")), "2026-12-31");
  assert.equal(latestAllowedDate(Date.parse("2026-12-31T10:00:00Z")), "2027-01-01");
});
