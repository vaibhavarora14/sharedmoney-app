#!/usr/bin/env node
// Run node:test files, skipping (mode=stable) or selecting only (mode=quarantine)
// the exact test names listed in scripts/ci/quarantined-tests.txt.
// Usage: node scripts/ci/run-node-tests.mjs <stable|quarantine> <cwd> <files...>
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const [mode, cwd, ...files] = process.argv.slice(2);
if (!["stable", "quarantine"].includes(mode) || !cwd || files.length === 0) {
  console.error("usage: run-node-tests.mjs <stable|quarantine> <cwd> <files...>");
  process.exit(2);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const names = readFileSync(path.join(here, "quarantined-tests.txt"), "utf8")
  .split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const flag = mode === "stable" ? "--test-skip-pattern" : "--test-name-pattern";
const args = ["--test", ...names.flatMap((n) => [`${flag}=^${esc(n)}$`]), ...files];
if (mode === "quarantine" && names.length === 0) {
  console.log("No quarantined tests.");
  process.exit(0);
}
const r = spawnSync(process.execPath, args, { cwd, stdio: "inherit" });
process.exit(r.status ?? 1);
